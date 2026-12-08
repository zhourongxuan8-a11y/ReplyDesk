import assert from 'node:assert/strict'
import * as XLSX from 'xlsx'
import { cpus } from 'node:os'
import { emptyLibrary, emptyFilters, newItem, textBlock, type Rule } from '../src/model.ts'
import { LibraryIndex } from '../src/search.ts'
import { renderTemplate } from '../src/template.ts'
import { defaultMapping, mappedRows, sourcesFromFile } from '../src/sheets.ts'
import { applyPlan, makePlan } from '../src/plans.ts'

const duration = (action: () => void) => { const start = performance.now(); action(); return performance.now() - start }
const percentile = (samples: number[]) => +samples.slice().sort((a, b) => a - b)[Math.ceil(samples.length * .95) - 1].toFixed(2)
const library = emptyLibrary()
const values = Array.from({ length: 2000 }, (_, index) => ['达人 合作 ' + index, 'Hello creator ' + index + ', we offer 14% commission.'])
for (const [reference, body] of values) {
  const item = newItem('general', null, 'en-US')
  item.title = reference
  item.reference = reference + ' 寄样'
  item.variants[0].fields.body = [textBlock(body)]
  item.rev = item.variants[0].rev = 1
  library.items.push(item)
}
const index = new LibraryIndex(library)
const search = Array.from({ length: 30 }, (_, i) => duration(() => {
  const query = i % 2 ? '寄样 ' + i * 27 : 'commision ' + i * 39
  assert.ok(index.search({ query, workspace: 'general', across: false, filters: emptyFilters(), limit: 80 }).length)
}))
const template = newItem('general', null, 'en-US', 'template')
template.title = 'Conditions'
template.variables = [{ id: 'amount', key: 'amount', label: 'Amount', kind: 'number', required: true }]
const group: Rule = { logic: 'all', rules: Array.from({ length: 80 }, (_, i) => ({ varId: 'amount', op: 'gte', value: i })) }
template.variants[0].fields.body = [{ type: 'branch', branches: [{ when: group, blocks: [textBlock('Amount {amount}')] }], otherwise: [textBlock('A sample')] }]
const render = Array.from({ length: 30 }, (_, i) => duration(() => {
  assert.equal(renderTemplate(template, template.variants[0], { amount: i * 10 }, []).outputReady, true)
}))
const workbook = XLSX.utils.book_new()
XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['中文翻译', '英文原话'], ...values]), 'Data')
const bytes = XLSX.write(workbook, { bookType: 'xlsx', type: 'array', compression: true }) as ArrayBuffer
const importing = Array.from({ length: 6 }, () => duration(() => {
  const sources = sourcesFromFile('anonymous.xlsx', bytes)
  const mapping = defaultMapping(sources.sheets[0].rows[0], sources.kind)
  const rows = mappedRows(sources, mapping, ['Data'], true)
  const plan = makePlan(emptyLibrary(), { kind: 'import', rows, settings: { workspace: 'general', folder: null, language: 'en-US', platform: 'general', tone: 'Friendly' } })
  assert.equal(plan.preview.rows.length, 2000)
}))
const targets = library.items.slice(0, 500).map(item => ({ id: item.id, rev: item.rev }))
const batch = duration(() => {
  const plan = makePlan(library, { kind: 'batch', targets, action: { kind: 'replace', find: '14%', replacement: '15%', caseSensitive: true } })
  assert.equal(plan.kind, 'batch')
  const changes = applyPlan(library, plan, { id: plan.id, selected: targets.map(target => target.id) }, 'benchmark')
  assert.equal(changes.length, 500)
  assert.equal(library.items.filter(item => item.variants[0].fields.body[0].type === 'text' && item.variants[0].fields.body[0].text.includes('15%')).length, 500)
})
console.log(JSON.stringify({
  node: process.version, cpu: cpus()[0]?.model, samples: { search: search.length, render: render.length, import: importing.length },
  searchP95Ms: percentile(search), renderP95Ms: percentile(render), importPreviewP95Ms: percentile(importing),
  batchPreviewAndApplyMs: +batch.toFixed(2),
}, null, 2))
