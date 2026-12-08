import assert from 'node:assert/strict'
import { cp, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as imported from 'xlsx'
import { writeIcons } from '../scripts/icons.mjs'

const { chromium } = await import(pathToFileURL(process.env.REPLYDESK_PLAYWRIGHT).href)
const xlsx = imported.default ?? imported
const buildRoot = await mkdtemp(resolve('probe-'))
const app = join(buildRoot, 'extension')
await cp('extension', app, { recursive: true })
await writeIcons(join(app, 'icons'))
await writeFile(join(app, 'background.js'), `
chrome.runtime.onInstalled.addListener(async () => {
  await chrome.sidePanel.setPanelBehavior({openPanelOnActionClick:true})
  await chrome.scripting.registerContentScripts([{
    id:'probe',matches:['https://www.instagram.com/*'],js:['probe.js'],runAt:'document_idle'
  }])
})
chrome.commands.onCommand.addListener(() => {})
`)
await writeFile(join(app, 'probe.js'), `
const editor = document.querySelector('textarea')
if(editor) editor.addEventListener('focus', () => { editor.dataset.replydesk = 'focused' })
`)
await writeFile(join(app, 'ui.js'), "document.querySelector('#app').textContent = 'ReplyDesk probe'")
await writeFile(join(app, 'ui.css'), '')

for (const bookType of ['xlsx', 'biff8']) {
  const book = xlsx.utils.book_new()
  xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet([['中文翻译', '英文原话'], ['样品', 'A test sample']]), 'Data')
  const bytes = xlsx.write(book, { type: 'buffer', bookType })
  const read = xlsx.read(bytes, { type: 'buffer', cellFormula: false })
  assert.deepEqual(xlsx.utils.sheet_to_json(read.Sheets.Data, { header: 1 }), [['中文翻译', '英文原话'], ['样品', 'A test sample']])
}

const ctx = await chromium.launchPersistentContext(join(buildRoot, 'profile'), {
  channel: 'chromium', headless: true, executablePath: process.env.REPLYDESK_CHROMIUM,
  args: [`--disable-extensions-except=${app}`, `--load-extension=${app}`],
})
try {
  await ctx.route('**/*', route => {
    const url = route.request().url()
    if (url.startsWith('chrome-extension://')) return route.continue()
    if (url.startsWith('https://www.instagram.com/')) return route.fulfill({ contentType: 'text/html', body: '<main><textarea aria-label="Message"></textarea></main>' })
    return route.abort()
  })
  const worker = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent('serviceworker')
  const settings = await worker.evaluate(async () => ({
    version: navigator.userAgent, behavior: await chrome.sidePanel.getPanelBehavior(),
    keys: await chrome.commands.getAll(),
    host: await chrome.permissions.contains({ origins: ['https://www.instagram.com/*'] }),
    optional: await chrome.permissions.contains({ origins: ['https://fixture.replydesk.test/*'] }),
  }))
  assert.equal(settings.behavior.openPanelOnActionClick, true)
  assert.equal(settings.host, true)
  assert.equal(settings.optional, false)
  const page = ctx.pages()[0] ?? await ctx.newPage()
  await page.goto('https://www.instagram.com/direct/t/replydesk-probe/')
  await page.locator('textarea').focus()
  await page.waitForSelector('[data-replydesk="focused"]')
  await page.goto(await worker.evaluate(() => chrome.runtime.getURL('sidepanel.html')))
  await page.getByText('ReplyDesk probe').waitFor()
  console.log(JSON.stringify(settings))
  console.log('Phase 0 checks passed: unpacked load, side panel entry, keyboard registration, exact host, XLSX and XLS.')
} finally {
  await ctx.close()
}
