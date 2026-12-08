import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createBackup } from '../src/backup.ts'
import { applyMutation } from '../src/library.ts'
import { emptyLibrary, newItem, textBlock, uid } from '../src/model.ts'

const sdk = process.env.REPLYDESK_PLAYWRIGHT ? pathToFileURL(process.env.REPLYDESK_PLAYWRIGHT).href : 'playwright'
const { chromium } = await import(sdk)
const local = emptyLibrary()
const workspace = { id: uid(), rev: 0, name: 'Fixture brand', language: 'en-US' as const }
applyMutation(local, { kind: 'workspace', record: workspace }, uid())
applyMutation(local, { kind: 'module', record: {
  id: 'terms', rev: 0, workspace: workspace.id, title: 'Terms', versions: [{ rev: 0, keys: [], blocks: [textBlock('15% commission')], savedAt: 1 }],
} }, uid())
const template = newItem(workspace.id, null, 'en-US', 'template')
template.title = 'Saved fixture'
template.variables = [{ id: 'paid', label: 'Paid', key: 'paid', kind: 'boolean', required: true }]
template.variants[0].fields.body = [{ type: 'branch', branches: [{
  when: { logic: 'all', rules: [{ varId: 'paid', op: 'eq', value: true }] },
  blocks: [{ type: 'module', moduleId: 'terms', moduleRev: 1, bindings: {} }],
}], otherwise: [textBlock('A sample')] }]
applyMutation(local, { kind: 'item', record: template }, uid())
const entry = local.items[0]
applyMutation(local, { kind: 'item', record: entry, snapshotVariant: entry.variants[0].id, note: 'Review copy' }, uid())
applyMutation(local, { kind: 'settings', patch: { theme: 'dark', density: 'compact' } }, uid())
local.preferences.optionalHosts = ['fixture.replydesk.test']
const backup = await createBackup(local)

const app = resolve(process.argv[2] ?? 'dist')
const scratch = await mkdtemp(resolve('recovery-check-'))
const profile = join(scratch, 'profile')
async function launch() {
  return chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true, executablePath: process.env.REPLYDESK_CHROMIUM,
    args: ['--disable-extensions-except=' + app, '--load-extension=' + app],
  })
}
let context = await launch()
try {
  await context.route(/^https?:\/\//, (route: any) => route.abort())
  async function open() {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
    const page = context.pages()[0] ?? await context.newPage()
    const url = await worker.evaluate(() => chrome.runtime.getURL('sidepanel.html'))
    await page.goto(url)
    await page.getByLabel('品牌工作区').waitFor()
    return page
  }
  let page = await open()
  async function call<T>(message: object): Promise<T> {
    const response = await page.evaluate((value: object) => chrome.runtime.sendMessage(value), message)
    assert.equal(response?.ok, true, JSON.stringify(response).slice(0, 300))
    return response.payload
  }
  const initial = await call<{ library: typeof local }>({ kind: 'library' })
  assert.equal(initial.library.items.length, 0)
  const plan = await call<{ id: string }>({ kind: 'plan', input: { kind: 'restore', mode: 'replace', backup } })
  const commit = { kind: 'commit', id: uid(), generation: initial.library.generation, selection: { id: plan.id, selected: [] } }
  await call(commit)
  await context.close()
  context = await launch()
  await context.route(/^https?:\/\//, (route: any) => route.abort())
  page = await open()
  await call(commit)
  const restored = (await call<{ library: typeof local }>({ kind: 'library' })).library
  assert.equal(restored.preferences.theme, 'dark')
  assert.equal(restored.preferences.density, 'compact')
  assert.equal(restored.items[0].variants[0].history.at(-1)?.note, 'Review copy')
  assert.equal(restored.modules[0].id, 'terms')
  assert.equal(restored.preferences.optionalHosts.length, 0)
  assert.equal(await page.evaluate(() => chrome.permissions.contains({ origins: ['https://fixture.replydesk.test/*'] })), false)
  const item = restored.items[0]
  const rendered = await call<{ text: string }>({ kind: 'copyData', field: 'body', preview: {
    item: item.id, itemRev: item.rev, variant: item.variants[0].id, variantRev: item.variants[0].rev, values: { paid: true },
  } })
  assert.equal(rendered.text, '15% commission')
  console.log('Clean profile restored condition, shared module, snapshot, settings. Browser restart retained the receipt. No optional web access was restored.')
} finally { await context.close() }
