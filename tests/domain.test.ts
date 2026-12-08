import test from 'node:test'
import assert from 'node:assert/strict'
import * as XLSX from 'xlsx'
import { emptyFilters, emptyLibrary, newItem, textBlock, uid, type Item, type ReplyModule, type Rule, type Variable } from '../src/model.ts'
import { applyMutation, logOperation, recordUsage } from '../src/library.ts'
import { LibraryIndex, assertShortcut, highlight, lookupShortcut } from '../src/search.ts'
import { evaluate, recommendedVariant, renderTemplate, validateItem } from '../src/template.ts'
import { createStarter, starters } from '../src/starters.ts'
import { createBackup, mergeBackup, readBackup, replaceBackup } from '../src/backup.ts'
import { applyPlan, makePlan } from '../src/plans.ts'
import { csvRows, csvString, defaultMapping, mappedRows, sourcesFromFile, textSources } from '../src/sheets.ts'

function plain(title: string, body: string, workspace = 'general', reference = '') {
  const item = newItem(workspace, null, 'en-US')
  item.title = title
  item.reference = reference
  item.variants[0].fields.body = [textBlock(body)]
  return item
}
const save = (state: ReturnType<typeof emptyLibrary>, item: Item) => applyMutation(state, { kind: 'item', record: item }, uid())
const rule = (varId: string, value: string | number | boolean): Rule => ({ varId, op: 'eq', value })

test('a typo narrows to the matching language, while a shared reference keeps all matching variants', () => {
  const library = emptyLibrary()
  const item = plain('Negotiation', 'Please send your commission rate.', 'general', '达人报价')
  item.variants.unshift({ ...item.variants[0], id: uid(), language: 'es', fields: { body: [textBlock('¿Cuál es tu tarifa?')], signature: [], subject: [] } })
  library.items.push(item)
  const index = new LibraryIndex(library)
  const rows = (query: string) => index.search({ workspace: 'general', across: false, query, filters: emptyFilters() })
  assert.deepEqual(rows('commision')[0].matchedVariants, [item.variants[1].id])
  assert.deepEqual(rows('达人报价')[0].matchedVariants, item.variants.map(value => value.id))
})

test('compatible recent tone breaks ties only in the right item, language and platform', () => {
  const library = emptyLibrary()
  const item = plain('Rates', 'Rate details')
  const entry = item.variants[0]
  entry.platform = 'instagram'
  entry.tone = 'Professional'
  const firm = { ...entry, id: uid(), tone: 'Firm' as const }
  item.variants.push(firm)
  library.items.push(item)
  recordUsage(library, uid(), item.id, firm.id, 'gmail', 'copy')
  const choose = () => recommendedVariant(item, 'instagram', 'en-US', 'Friendly', true, library.recent)
  assert.equal(choose(), undefined)
  recordUsage(library, uid(), item.id, firm.id, 'instagram', 'insert')
  assert.equal(choose()?.id, firm.id)
  assert.equal(recommendedVariant(item, 'instagram', 'es', 'Firm', true, library.recent), undefined)
  assert.equal(recommendedVariant(item, 'instagram', 'en-US', 'Professional', true, library.recent)?.id, entry.id)
})

test('every business starter renders six independent versions and requires its own recipient details', () => {
  for (const starter of starters) {
    const item = createStarter(starter, 'brand', 'folder', 'es', false)
    validateItem(item, [])
    assert.equal(item.variants.length, 6)
    assert.equal(item.variants[0].language, 'es')
    assert.equal(item.workspace, 'brand')
    assert.equal(item.folder, 'folder')
    const values = Object.fromEntries(item.variables.map(variable => [variable.id, variable.key.toUpperCase()]))
    for (const variant of item.variants) {
      assert.equal(renderTemplate(item, variant, {}, []).outputReady, false)
      const output = renderTemplate(item, variant, values, [])
      assert.equal(output.outputReady, true)
      assert.ok(output.fields.body.includes('NAME'))
      assert.equal(output.fields.body.includes('{'), false)
      assert.equal(!!output.fields.subject, variant.platform === 'gmail')
      assert.equal(recommendedVariant(item, variant.platform, variant.language, 'Friendly')?.id, variant.id)
    }
  }
})

test('T01 deep workspace folders reject cycles and retain separate pins and favorites', () => {
  const state = emptyLibrary()
  for (const id of ['studio', 'agency', 'shop']) applyMutation(state, { kind: 'workspace', record: { id, name: id, language: 'en-US', rev: 0 } }, uid())
  for (let i = 0; i < 100; i++) {
    applyMutation(state, { kind: 'folder', record: { id: 'folder-' + i, workspace: 'studio', parent: i ? 'folder-' + (i - 1) : null, name: 'Folder ' + i, order: i, rev: 0 } }, uid())
  }
  assert.throws(() => applyMutation(state, { kind: 'folderMove', id: 'folder-0', rev: 1, parent: 'folder-99' }, uid()), /FOLDER_CYCLE/)
  const item = plain('Studio', 'Hello', 'studio')
  item.folder = 'folder-99'
  save(state, item)
  applyMutation(state, { kind: 'flag', id: item.id, rev: 1, flag: 'pin', value: true }, uid())
  assert.equal(state.items[0].favorite, false)
  assert.equal(state.items[0].pin, 0)
  applyMutation(state, { kind: 'flag', id: item.id, rev: 2, flag: 'favorite', value: true }, uid())
  assert.equal(state.items[0].pin, 0)
})

test('T02 bilingual search, variants, typo matching, filters and workspace isolation', () => {
  const state = emptyLibrary()
  const row = plain('达人 报价', 'Our flat commission is 15%.', 'general', '寄样与合作报价')
  const other = plain('Outside', 'Creator commission', 'other', '达人 报价')
  row.variants[0].platform = 'instagram'
  row.variants.push({ ...row.variants[0], id: uid(), language: 'es', platform: 'whatsapp', fields: { ...row.variants[0].fields, body: [textBlock('Hola comisión')] } })
  state.workspaces.push({ id: 'other', rev: 1, name: 'Other', language: 'en-US' })
  state.items = [row, other]
  const index = new LibraryIndex(state)
  const search = (query: string, across = false) => index.search({ workspace: 'general', across, query, filters: emptyFilters() })
  assert.deepEqual(search('达人 报价').map(value => value.item.id), [row.id])
  assert.equal(search('达人 报价', true).length, 2)
  assert.equal(search('commision')[0].item.id, row.id)
  assert.equal(search('comisión')[0].variant.language, 'es')
  assert.equal(index.search({ query: '达人', workspace: 'general', across: false, filters: { ...emptyFilters(), languages: ['es'], platforms: ['instagram'] } }).length, 0)
  assert.equal(highlight('Our commission rate', 'commision').find(value => value.match)?.text, 'commission')
})

test('T05 instructions resolve the current brand followed by General and reject conflicting aliases', () => {
  const records = [
    { id: 'g', rev: 1, workspace: 'general', name: 'quote', aliases: ['pricing'], enabled: true, item: 'g1', order: 0 },
    { id: 'c', rev: 1, workspace: 'own', name: 'quote', aliases: ['fast'], enabled: true, item: 'c1', order: 0 },
    { id: 'b', rev: 1, workspace: 'elsewhere', name: 'hidden', aliases: ['private'], enabled: true, item: 'b1', order: 0 },
  ]
  assert.equal(lookupShortcut(records, 'own', 'QUOTE')?.id, 'c')
  assert.equal(lookupShortcut(records, 'own', 'PRICING')?.id, 'g')
  assert.equal(lookupShortcut(records, 'own', 'private'), undefined)
  assert.throws(() => assertShortcut({ ...records[1], id: 'new', name: 'fast', aliases: [] }, records), /SHORTCUT_CONFLICT/)
})

test('E01 and E02 condition trees, preferred branch, zero commission and visibility', () => {
  const item = newItem('general', null, 'en-US', 'template')
  item.title = 'Collaboration terms'
  const whenPaid: Rule = { logic: 'and', rules: [{ logic: 'all', rules: [rule('deal', 'fee'), rule('budget', true)] },
    { logic: 'any', rules: [rule('channel', 'instagram'), rule('channel', 'tiktok')] }] }
  const whenCommission: Rule = { logic: 'or', rules: [rule('deal', 'commission'), { logic: 'all', rules: [rule('deal', 'mixed'), rule('budget', false)] }] }
  item.variables = [
    { id: 'deal', key: 'deal', label: 'Deal', kind: 'text', required: true },
    { id: 'budget', key: 'budget', label: 'Budget', kind: 'boolean', required: false },
    { id: 'channel', key: 'channel', label: 'Channel', kind: 'text', required: false },
    { id: 'amount', key: 'amount', label: 'Fee', kind: 'number', required: true, visibleWhen: whenPaid },
    { id: 'rate', key: 'rate', label: 'Rate', kind: 'number', required: true, visibleWhen: whenCommission },
  ]
  item.variants[0].fields.body = [{ type: 'branch', branches: [
    { when: whenPaid, blocks: [textBlock('Fee {amount}.')] },
    { when: whenCommission, blocks: [textBlock('Commission {rate}%.')] },
  ], otherwise: [textBlock('Free sample.')] }]
  const variant = item.variants[0]
  validateItem(item, [])
  assert.equal(renderTemplate(item, variant, { deal: 'fee', budget: true, channel: 'instagram' }, []).outputReady, false)
  assert.equal(renderTemplate(item, variant, { deal: 'fee', budget: true, channel: 'instagram', amount: 250 }, []).fields.body, 'Fee 250.')
  assert.equal(renderTemplate(item, variant, { deal: 'fee', budget: true, channel: 'whatsapp', amount: 250 }, []).fields.body, 'Free sample.')
  const commission = renderTemplate(item, variant, { deal: 'mixed', budget: false, amount: 250, rate: 0 }, [])
  assert.equal(commission.fields.body, 'Commission 0%.')
  assert.equal(commission.visibleFields.some(field => field.id === 'amount'), false)
  assert.equal(evaluate({ varId: 'unset', op: 'neq', value: 'x' }, {}), false)
  item.variables[0].visibleWhen = rule('amount', 1)
  assert.throws(() => validateItem(item, []), /VISIBLE_CYCLE/)
})

test('E03 ten typed fields preserve false, emoji, literal braces and line breaks', () => {
  const item = newItem('general', null, 'en-US', 'template')
  item.title = 'Fields'
  item.variables = [
    { id: 'name', key: 'name', label: 'Name', kind: 'text', required: true },
    { id: 'note', key: 'note', label: 'Note', kind: 'multiline', required: true },
    { id: 'tier', key: 'tier', label: 'Tier', kind: 'single', options: [{ id: 'a', label: 'A', labels: { es: 'Nivel A' } }], required: true },
    { id: 'products', key: 'products', label: 'Products', kind: 'multiple', options: [{ id: 'first', label: 'One' }, { id: 'second', label: 'Two' }], required: true },
    { id: 'units', key: 'units', label: 'Units', kind: 'number', min: 0, decimals: 0, required: true },
    { id: 'date', key: 'date', label: 'Date', kind: 'date', required: true },
    { id: 'paid', key: 'paid', label: 'Paid', kind: 'boolean', required: true },
    { id: 'email', key: 'email', label: 'Email', kind: 'email', required: true },
    { id: 'phone', key: 'phone', label: 'Phone', kind: 'phone', required: true },
    { id: 'url', key: 'url', label: 'URL', kind: 'url', required: true },
  ] satisfies Variable[]
  item.variants[0].platform = 'gmail'
  item.variants[0].language = 'es'
  item.variants[0].fields = { subject: [textBlock('Hi {name}')], body: [textBlock('{{raw}} {note} {tier} {products} {units} {date} {paid} {email} {phone}')], signature: [textBlock('{url}')] }
  const values = { name: 'A {units}', note: '💌\r\nLine', tier: 'a', products: ['second', 'first'], units: 0, date: '2024-02-29', paid: false,
    email: 'demo@example.test', phone: '+1 555 123 4567', url: 'https://example.test' }
  const result = renderTemplate(item, item.variants[0], values, [])
  assert.equal(result.outputReady, true)
  assert.equal(result.fields.subject, 'Hi A {units}')
  assert.match(result.fields.body, /\{raw\} 💌\nLine Nivel A One, Two 0 2024-02-29 No/)
  assert.equal(result.fields.signature, 'https://example.test')
  assert.equal(renderTemplate(item, item.variants[0], { ...values, date: '2025-02-29' }, []).fieldErrors.date, 'INVALID_VALUE')
})

test('E04 shared modules propagate to selected independent versions and preserve history', () => {
  const state = emptyLibrary()
  const module: ReplyModule = { id: 'policy', workspace: 'general', rev: 0, title: 'Policy', versions: [{ rev: 0, keys: [], blocks: [textBlock('14%')], savedAt: 1 }] }
  applyMutation(state, { kind: 'module', record: module }, uid())
  const item = newItem('general', null, 'en-US', 'template')
  item.title = 'Terms'
  item.variants[0].platform = 'instagram'
  item.variants[0].fields.body = [{ type: 'module', moduleId: 'policy', moduleRev: 1, bindings: {} }]
  item.variants.push({ ...structuredClone(item.variants[0]), id: uid(), platform: 'whatsapp', tone: 'Casual' })
  save(state, item)
  applyMutation(state, { kind: 'module', record: { ...state.modules[0], versions: [{ rev: 0, keys: [], blocks: [textBlock('15%')], savedAt: 2 }] } }, uid())
  const plan = makePlan(state, { kind: 'module', id: 'policy' })
  assert.equal(plan.kind, 'module')
  assert.equal(plan.preview.rows.length, 2)
  const changes = applyPlan(state, plan, { id: plan.id, selected: [plan.preview.rows[0].key] }, 'x')
  assert.equal(changes.length, 1)
  const fresh = state.items[0]
  assert.equal(renderTemplate(fresh, fresh.variants[0], {}, state.modules).fields.body, '15%')
  assert.equal(renderTemplate(fresh, fresh.variants[1], {}, state.modules).fields.body, '14%')
  assert.equal(fresh.variants[0].history.length, 1)
  assert.equal(fresh.variants[1].history.length, 0)
  assert.throws(() => applyMutation(state, { kind: 'delete', table: 'modules', id: 'policy', rev: state.modules[0].rev }, uid()), /MODULE_REFERENCED/)
})

test('T07 selected versions, exclusion, undo/redo and stale plans', () => {
  const state = emptyLibrary()
  for (const name of ['One', 'Two', 'Outside']) save(state, plain(name, 'Commission 14%.'))
  const items = state.items.slice()
  const plan = makePlan(state, { kind: 'batch', targets: items.slice(0, 2).map(item => ({ id: item.id, rev: item.rev })),
    action: { kind: 'replace', find: '14%', replacement: '15%', caseSensitive: true } })
  assert.equal(plan.kind, 'batch')
  assert.equal(plan.preview.rows[0].hits, 1)
  const id = uid()
  logOperation(state, applyPlan(state, plan, { id: plan.id, selected: [items[0].id] }, id), id, 'Batch')
  const bodies = () => state.items.map(item => renderTemplate(item, item.variants[0], {}, []).fields.body)
  assert.deepEqual(bodies(), ['Commission 15%.', 'Commission 14%.', 'Commission 14%.'])
  assert.throws(() => applyPlan(state, plan, { id: plan.id, selected: [items[0].id] }, 'stale'), /PLAN_STALE/)
  applyMutation(state, { kind: 'undo', id }, uid())
  assert.deepEqual(bodies(), ['Commission 14%.', 'Commission 14%.', 'Commission 14%.'])
  applyMutation(state, { kind: 'redo', id }, uid())
  assert.equal(bodies()[0], 'Commission 15%.')
})

test('T08 arrays from XLSX/XLS and import mapping use the English reply and retain Chinese reference', () => {
  const state = emptyLibrary()
  for (const bookType of ['xlsx', 'biff8'] as const) {
    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['中文翻译', '英文原话'], ['合作报价', 'A quote'], ['合作报价', 'A quote'], ['另译', 'A quote']]), 'Costs')
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['中文翻译', '英文原话'], ['寄样', 'A sample'], ['空行', '']]), 'Samples')
    const sp = sourcesFromFile(bookType === 'biff8' ? 'quotes.xls' : 'quotes.xlsx', XLSX.write(book, { type: 'array', bookType }) as ArrayBuffer)
    assert.equal(sp.sheets.length, 2)
    const rows = mappedRows(sp, defaultMapping(sp.sheets[0].rows[0], sp.kind), ['Costs', 'Samples'], true)
    const plan = makePlan(state, { kind: 'import', rows, settings: { workspace: 'general', folder: null, language: 'en-US', platform: 'general', tone: 'Friendly' } })
    assert.equal(plan.kind, 'import')
    assert.equal(plan.preview.rows[1].duplicate, 'exact')
    assert.equal(plan.preview.rows[2].duplicate, state.items.length ? 'exact' : 'translation')
    assert.equal(plan.preview.rows.at(-1)?.error, 'ROW_INVALID')
    if (state.items.length) continue
    applyPlan(state, plan, { id: plan.id, selected: [rows[0].id, rows[2].id, rows[3].id], decisions: { [rows[2].id]: 'reference' } }, uid())
    assert.equal(state.items[0].reference, '另译')
    assert.equal(renderTemplate(state.items[0], state.items[0].variants[0], {}, []).fields.body, 'A quote')
  }
  assert.deepEqual(csvRows('\uFEFFa,b\r\n"x,y","Line\nTwo"'), [['a', 'b'], ['x,y', 'Line\nTwo']])
  assert.match(csvString([['=SUM(A1)', 'text']]), /'=SUM/)
  assert.equal(textSources('Title\nA paragraph.\n\nSecond reply.').sheets[0].rows.length, 2)
})

test('T08 restore checks checksum and preserves the library in both merge and replace modes', async () => {
  const source = emptyLibrary()
  save(source, plain('Saved', 'Hello'))
  source.preferences.optionalHosts = ['example.test']
  const backup = await createBackup(source)
  const parsed = await readBackup(JSON.parse(JSON.stringify(backup)))
  assert.equal(parsed.payload.preferences.optionalHosts.length, 0)
  const modified = structuredClone(backup)
  modified.payload.items[0].title = 'Tampered'
  await assert.rejects(readBackup(modified), /BACKUP_CHECKSUM/)
  const next = emptyLibrary()
  const generation = next.generation
  replaceBackup(next, parsed)
  assert.notEqual(next.generation, generation)
  assert.equal(next.items[0].title, 'Saved')
  mergeBackup(next, backup, { general: 'copy' })
  assert.equal(next.items.length, 2)
  assert.notEqual(next.items[0].workspace, next.items[1].workspace)
  assert.notEqual(next.items[0].id, next.items[1].id)
})

test('T10 retains 100 recent actions and separates usage collection from favorite metadata', () => {
  const state = emptyLibrary()
  save(state, plain('Note', 'Hello'))
  for (let i = 1; i <= 101; i++) recordUsage(state, 'event-' + i, state.items[0].id, state.items[0].variants[0].id, 'instagram', 'copy')
  assert.equal(state.recent.length, 100)
  assert.equal(state.recent.at(-1)?.id, 'event-2')
  assert.equal(state.usage[0].count, 101)
  state.preferences.statsEnabled = false
  recordUsage(state, 'off', state.items[0].id, state.items[0].variants[0].id, 'instagram', 'insert')
  assert.equal(state.recent[0].id, 'off')
  assert.equal(state.usage[0].count, 101)
  applyMutation(state, { kind: 'clearUsage', recentOnly: false }, uid())
  assert.equal(state.items.length, 1)
  assert.equal(state.usage.length, 0)
})
