import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as imported from 'xlsx'

const { chromium } = await import(process.env.REPLYDESK_PLAYWRIGHT
  ? pathToFileURL(process.env.REPLYDESK_PLAYWRIGHT).href : 'playwright')
const xlsx = imported.default ?? imported
const app = resolve(process.argv[2] ?? 'dist')
const scratch = await mkdtemp(resolve('browser-check-'))
const scenarios = []

const sites = {
  'www.instagram.com': 'https://www.instagram.com/direct/t/replydesk-test/',
  'web.whatsapp.com': 'https://web.whatsapp.com/',
  'mail.google.com': 'https://mail.google.com/mail/u/0/#inbox',
  'www.tiktok.com': 'https://www.tiktok.com/messages',
}
function fixture(url) {
  let body
  if (url.hostname === 'www.instagram.com') body = url.pathname.startsWith('/direct/')
    ? '<main><div id="editor" role="textbox" contenteditable="true" aria-label="Message"></div></main>'
    : '<main><article><textarea id="editor" aria-label="Comment"></textarea></article></main>'
  if (url.hostname === 'web.whatsapp.com') body = '<input id="search" type="search" aria-label="Search"><div id="main"><header><span>Demo chat</span></header><footer><div id="editor" contenteditable="true" role="textbox" aria-label="Type a message"></div></footer></div>'
  if (url.hostname === 'mail.google.com') body = '<input id="subject" value="Keep subject"><div role="dialog"><div id="editor" role="textbox" aria-label="Message Body" contenteditable="true" g_editable="true"><span id="writehere">Draft</span><div class="gmail_signature">Original signature</div><div class="gmail_quote">Original quote</div></div></div><div role="dialog"><div id="other" role="textbox" contenteditable="true" g_editable="true">Other window</div></div>'
  if (url.hostname === 'www.tiktok.com') body = url.pathname === '/messages'
    ? '<main><textarea id="editor" aria-label="Message" maxlength="5000"></textarea></main>' : '<main>Direct messages unavailable</main>'
  if (url.hostname === 'fixture.replydesk.test') body = '<main><textarea id="editor" aria-label="Unapproved editor"></textarea></main>'
  if (!body) return ''
  return '<!doctype html><html lang="en"><style>[contenteditable],textarea{display:block;min-height:54px;width:70%;border:1px solid #aaa;white-space:pre-wrap}</style>' +
    body + '<script>document.documentElement.dataset.sends = "0"; document.addEventListener("submit", e=>{e.preventDefault();document.documentElement.dataset.sends = "1"});</script></html>'
}

const ctx = await chromium.launchPersistentContext(join(scratch, 'profile'), {
  channel: 'chromium', headless: true, executablePath: process.env.REPLYDESK_CHROMIUM,
  viewport: { width: 410, height: 890 },
  args: ['--disable-extensions-except=' + app, '--load-extension=' + app],
})
const errors = []
try {
  await ctx.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.protocol === 'chrome-extension:') return route.continue()
    const body = fixture(url)
    if (body) return route.fulfill({ contentType: 'text/html; charset=utf-8', body })
    return route.abort()
  })
  const worker = ctx.serviceWorkers().find(worker => worker.url().endsWith('/background.js')) ?? await ctx.waitForEvent('serviceworker')
  const extension = await worker.evaluate(() => chrome.runtime.getURL(''))
  const windows = await worker.evaluate(async () => ({ sidePanel: await chrome.sidePanel.getPanelBehavior(), version: navigator.userAgent }))
  assert.equal(windows.sidePanel.openPanelOnActionClick, true)
  const extensionPage = ctx.pages()[0] ?? await ctx.newPage()
  extensionPage.setDefaultTimeout(5500)
  extensionPage.on('pageerror', error => errors.push(error.message))
  extensionPage.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text().slice(0, 250)) })
  await extensionPage.goto(extension + 'sidepanel.html')
  await extensionPage.getByRole('heading', { name: 'General 通用' }).waitFor()
  async function call(message, errorCode) {
    const response = await extensionPage.evaluate(value => chrome.runtime.sendMessage(value), message)
    if (errorCode) { assert.equal(response?.code, errorCode, JSON.stringify(response)); return response }
    assert.equal(response?.ok, true, JSON.stringify(response).slice(0, 400))
    return response.payload
  }
  const library = async () => (await call({ kind: 'library' })).library
  async function mutate(mutation, id = crypto.randomUUID()) {
    return call({ kind: 'mutate', id, generation: (await library()).generation, mutation })
  }
  function version(body, platform = 'general') {
    return { id: crypto.randomUUID(), rev: 0, language: 'en-US', platform, tone: 'Friendly',
      fields: { subject: [], body: [{ type: 'text', text: body }], signature: [] }, history: [] }
  }
  function plain(title, body) {
    return { id: crypto.randomUUID(), rev: 0, workspace: 'general', folder: null, kind: 'ordinary', title,
      reference: '达人联系', favorite: false, pin: null, tags: [], variables: [], variants: [version(body)], updatedAt: Date.now() }
  }

  await extensionPage.getByRole('button', { name: '新增话术' }).click()
  await extensionPage.getByLabel('标题', { exact: true }).fill('测试话术')
  await extensionPage.getByLabel('中文参考', { exact: true }).fill('寄样 联系')
  await extensionPage.getByLabel('英文正文', { exact: true }).fill('Here is a sample. 💌\nThank you.')
  await extensionPage.waitForTimeout(200)
  await extensionPage.reload()
  await extensionPage.getByRole('dialog').waitFor()
  assert.equal(await extensionPage.getByLabel('英文正文', { exact: true }).inputValue(), 'Here is a sample. 💌\nThank you.')
  await extensionPage.getByRole('button', { name: '保存话术', exact: true }).click()
  await extensionPage.getByRole('dialog').waitFor({ state: 'hidden' })
  const search = extensionPage.getByRole('searchbox', { name: '搜索话术' })
  await search.fill('寄样 联系')
  let row = extensionPage.getByRole('article', { name: '测试话术' })
  await row.waitFor()
  await row.getByRole('button', { name: '复制', exact: true }).click()
  const outcome = await Promise.race([
    extensionPage.getByRole('button', { name: '已复制', exact: true }).waitFor().then(() => 'clipboard'),
    extensionPage.getByRole('dialog', { name: '手动复制' }).waitFor().then(() => 'manual'),
  ])
  scenarios.push('T03 draft returned after reload; T02 search returned internal Chinese reference; real clipboard path ' + outcome)
  if (outcome === 'manual') await extensionPage.getByRole('button', { name: '关闭', exact: true }).click()

  await extensionPage.getByRole('button', { name: '首页', exact: true }).click()
  await extensionPage.getByRole('button', { name: '导入旧表', exact: true }).click()
  const book = xlsx.utils.book_new()
  xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet([['中文翻译', '英文原话'], ['达人 报价', 'A commission quote.']]), 'Test')
  xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet([['英文原话', '中文翻译', '内部备注'], ['Did your sample arrive?', '样品签收', 'Internal only']]), 'Samples')
  await extensionPage.locator('input[type=file]').setInputFiles({
    name: 'anonymous.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: xlsx.write(book, { type: 'buffer', bookType: 'xlsx' }),
  })
  await extensionPage.getByRole('button', { name: '读取文件' }).click()
  await extensionPage.getByLabel('核对工作表').selectOption('Samples')
  assert.equal(await extensionPage.getByLabel('英文原话（正文）').inputValue(), '0')
  assert.equal(await extensionPage.getByLabel('中文翻译（内部参考）').inputValue(), '1')
  await extensionPage.getByText('以下列未导入：内部备注').waitFor()
  await extensionPage.getByRole('button', { name: /预览导入/ }).click()
  await extensionPage.getByRole('button', { name: '确认提交', exact: true }).click()
  await extensionPage.getByRole('dialog').waitFor({ state: 'hidden' })
  await search.fill('commision')
  await extensionPage.getByRole('article', { name: '达人 报价' }).waitFor()
  const importedItems = (await library()).items
  assert.equal(importedItems.length, 3)
  assert.equal(importedItems.find(item => item.reference === '样品签收').variants[0].fields.body[0].text, 'Did your sample arrive?')
  scenarios.push('T08 real extension imported XLSX, mapped the English field and found it with an English typo')

  const fixedId = crypto.randomUUID()
  const replayed = plain('One operation', '14%')
  await mutate({ kind: 'item', record: replayed }, fixedId)
  await mutate({ kind: 'item', record: replayed }, fixedId)
  let state = await library()
  assert.equal(state.items.filter(item => item.id === replayed.id).length, 1)
  const beforeAbort = state.items.length
  const rollback = await call({ kind: 'plan', input: { kind: 'import',
    settings: { workspace: 'general', folder: null, language: 'en-US', platform: 'general', tone: 'Friendly' },
    rows: [{ id: 'r1', sheet: 'A', line: 2, title: 'valid row', reference: '', body: 'New row' },
      { id: 'r2', sheet: 'A', line: 3, title: 'fails after first row', reference: '', body: 'No matching row for merge' }],
  } })
  await call({ kind: 'commit', id: crypto.randomUUID(), generation: state.generation, selection: {
    id: rollback.id, selected: ['r1', 'r2'], decisions: { r1: 'new', r2: 'merge' },
  } }, 'IMPORT_TARGET')
  assert.equal((await library()).items.length, beforeAbort)
  const targetBatch = state.items.find(item => item.id === replayed.id)
  const batch = await call({ kind: 'plan', input: { kind: 'batch', targets: [{ id: targetBatch.id, rev: targetBatch.rev }], action: { kind: 'replace', find: '14%', replacement: '15%', caseSensitive: true } } })
  const batchId = crypto.randomUUID()
  await call({ kind: 'commit', id: batchId, generation: state.generation, selection: { id: batch.id, selected: [replayed.id] } })
  assert.equal((await library()).items.find(item => item.id === replayed.id).variants[0].fields.body[0].text, '15%')
  await mutate({ kind: 'undo', id: batchId })
  assert.equal((await library()).items.find(item => item.id === replayed.id).variants[0].fields.body[0].text, '14%')
  scenarios.push('T07 batch preview, write, undo, request replay, and IndexedDB rollback after a late import error')

  const backup = await call({ kind: 'backup', includeUsage: true })
  const extra = plain('Restoration fence', 'Keep in recovery copy')
  await mutate({ kind: 'item', record: extra })
  state = await library()
  const restore = await call({ kind: 'plan', input: { kind: 'restore', mode: 'replace', backup } })
  const restoreId = crypto.randomUUID()
  const restoreRequest = { kind: 'commit', id: restoreId, generation: state.generation, selection: { id: restore.id, selected: [] } }
  await call(restoreRequest)
  await call(restoreRequest)
  assert.notEqual((await library()).generation, state.generation)
  assert.equal((await library()).items.some(item => item.id === extra.id), false)
  assert.equal((await call({ kind: 'protections' })).at(-1).backup.payload.items.some(item => item.id === extra.id), true)
  await writeFile(join(scratch, 'anonymous-backup.json'), JSON.stringify(backup))
  scenarios.push('T08 checksum, complete replace, old request replay, and recovery backup in actual IndexedDB')

  const chosen = (await library()).items.find(item => item.title === '测试话术')
  const ref = { item: chosen.id, itemRev: chosen.rev, variant: chosen.variants[0].id, variantRev: chosen.variants[0].rev, values: {} }
  assert.equal((await call({ kind: 'copyData', preview: ref, field: 'body' })).text, 'Here is a sample. 💌\nThank you.')
  const sitePage = await ctx.newPage()
  sitePage.setDefaultTimeout(5500)
  async function go(url) {
    await sitePage.goto(url)
    await sitePage.bringToFront()
    await sitePage.waitForTimeout(160)
  }
  async function focus(id = '#editor', begin = null, end = begin) {
    const element = sitePage.locator(id)
    await element.focus()
    if (begin !== null) await element.evaluate((target, bounds) => {
      if ('setSelectionRange' in target) return target.setSelectionRange(...bounds)
      const node = target.querySelector('#writehere')?.firstChild ?? target.firstChild ?? target
      const range = document.createRange()
      range.setStart(node, bounds[0]); range.setEnd(node, bounds[1])
      const selection = document.getSelection()
      selection.removeAllRanges(); selection.addRange(range)
    }, [begin, end])
  }
  async function siteTarget() {
    let site
    for (let index = 0; index < 25; index++) {
      site = await call({ kind: 'site' })
      if (site.target?.insert) return site
      await sitePage.waitForTimeout(65)
    }
    assert.fail('No target: ' + JSON.stringify(site))
  }
  async function deliver(site, mode = 'insert', preview = ref, id = crypto.randomUUID()) {
    return call({ kind: 'deliver', id, action: { ...preview, tab: site.tab, target: site.target.id, mode } })
  }
  await go(sites['www.instagram.com'])
  await sitePage.locator('#editor').evaluate(editor => {
    const search = editor.cloneNode(false)
    search.id = 'message-search'
    search.setAttribute('aria-label', 'Search messages')
    editor.before(search)
  })
  await focus('#message-search')
  assert.equal((await call({ kind: 'site' })).target, null)
  await sitePage.locator('#editor').fill('ABCD')
  await focus('#editor', 1, 3)
  let bound = await siteTarget()
  assert.equal(bound.target.replace, true)
  assert.equal(await call({ kind: 'capture', tab: bound.tab, target: bound.target.id }), 'BC')
  const actionId = crypto.randomUUID()
  assert.equal((await deliver(bound, 'insert', ref, actionId)).status, 'written')
  assert.match(await sitePage.locator('#editor').innerText(), /^ABCHere is a sample\. 💌\nThank you\.D$/)
  await sitePage.locator('#editor').fill('ABCD')
  await focus('#editor', 1, 3)
  bound = await siteTarget()
  assert.equal((await deliver(bound, 'replace')).status, 'written')
  assert.match(await sitePage.locator('#editor').innerText(), /^AHere is a sample\. 💌\nThank you\.D$/)
  await go('https://www.instagram.com/p/replydesk-test/')
  await focus()
  assert.equal((await call({ kind: 'site' })).target, null)
  scenarios.push('P01 Instagram fixtures: emoji/newlines, selection-only capture and Replace, Insert preserves selected text, comment exclusion')

  await go(sites['web.whatsapp.com'])
  await sitePage.locator('#editor').fill('Existing draft')
  await focus('#editor', 0, 8)
  bound = await siteTarget()
  assert.equal(await call({ kind: 'capture', tab: bound.tab, target: bound.target.id }), 'Existing')
  await sitePage.locator('#main header span').evaluate(node => { node.textContent = 'Another demo chat' })
  await sitePage.waitForTimeout(100)
  await call({ kind: 'deliver', id: crypto.randomUUID(), action: { ...ref, tab: bound.tab, target: bound.target.id, mode: 'replace' } }, 'TARGET_STALE')
  await focus('#search')
  assert.equal((await call({ kind: 'site' })).target, null)
  scenarios.push('P02 WhatsApp fixture: selected text only, refused old target after switching conversation, search excluded')

  const mail = plain('Email default', 'Draft update\nNext step')
  mail.variants[0].platform = 'gmail'
  mail.variants[0].fields.subject = [{ type: 'text', text: 'My Subject' }]
  mail.variants[0].fields.signature = [{ type: 'text', text: 'My Signature' }]
  await mutate({ kind: 'item', record: mail })
  const publishedMail = (await library()).items.find(item => item.id === mail.id)
  const mailRef = { item: mail.id, itemRev: publishedMail.rev, variant: publishedMail.variants[0].id, variantRev: publishedMail.variants[0].rev, values: {} }
  assert.equal((await call({ kind: 'copyData', preview: mailRef, field: 'subject' })).text, 'My Subject')
  assert.equal((await call({ kind: 'copyData', preview: mailRef, field: 'signature' })).text, 'My Signature')
  await go(sites['mail.google.com'])
  await focus('#editor', 0, 5)
  bound = await siteTarget()
  await sitePage.locator('.gmail_quote').evaluate(node => { node.textContent = 'Updated quote' })
  assert.equal((await deliver(bound, 'replace', mailRef)).status, 'written')
  assert.match(await sitePage.locator('#editor').innerText(), /^Draft update\nNext step/)
  assert.equal(await sitePage.locator('#editor .gmail_signature').innerText(), 'Original signature')
  assert.equal(await sitePage.locator('#editor .gmail_quote').innerText(), 'Updated quote')
  assert.equal(await sitePage.locator('#subject').inputValue(), 'Keep subject')
  assert.equal(await sitePage.locator('#other').innerText(), 'Other window')
  scenarios.push('P03 Gmail fixture: independent fields, only current Body changed; subject, signature, quote and second draft preserved')

  await go(sites['www.tiktok.com'])
  await focus()
  bound = await siteTarget()
  assert.equal((await deliver(bound)).status, 'written')
  assert.equal(await sitePage.locator('#editor').inputValue(), 'Here is a sample. 💌\nThank you.')
  await go('https://www.tiktok.com/demo-no-dm')
  assert.equal((await call({ kind: 'site' })).target, null)
  await go('https://fixture.replydesk.test/')
  await focus()
  assert.equal((await call({ kind: 'site' })).allowed, false)
  assert.equal((await call({ kind: 'site' })).target, null)
  scenarios.push('P04/P05 TikTok fixture and copy-only fallback; exact optional host blocked before authorization')

  const cmd = plain('Shortcut offer', 'Expansion approved')
  await mutate({ kind: 'item', record: cmd })
  await mutate({ kind: 'shortcut', record: { id: crypto.randomUUID(), rev: 0, workspace: 'general', item: cmd.id, name: 'offer', aliases: ['deal'], enabled: true, order: 0 } })
  await go(sites['www.instagram.com'])
  await focus()
  await siteTarget()
  await sitePage.locator('#editor').pressSequentially(';offer')
  await sitePage.locator('[data-replydesk-surface="suggestion"]').waitFor()
  await sitePage.keyboard.press('Tab')
  await sitePage.waitForFunction(() => document.querySelector('#editor').innerText === 'Expansion approved')
  assert.equal(await sitePage.locator('html').getAttribute('data-sends'), '0')
  const dynamic = { ...plain('Personal offer', 'Hi {name}!'), kind: 'template', variables: [{ id: 'name', key: 'name', label: 'Name', kind: 'text', required: true }] }
  await mutate({ kind: 'item', record: dynamic })
  await mutate({ kind: 'shortcut', record: { id: crypto.randomUUID(), rev: 0, workspace: 'general', item: dynamic.id, name: 'personal', aliases: [], enabled: true, order: 1 } })
  await sitePage.locator('#editor').fill('')
  await focus()
  await sitePage.locator('#editor').pressSequentially(';personal')
  await sitePage.locator('[data-replydesk-surface="suggestion"]').waitFor()
  await sitePage.keyboard.press('Tab')
  await sitePage.locator('[data-replydesk-surface="panel"]').waitFor()
  let frame
  for (let attempt = 0; attempt < 40; attempt++) {
    frame = sitePage.frames().find(value => value.url() === extension + 'palette.html')
    if (frame) break
    await sitePage.waitForTimeout(75)
  }
  assert.ok(frame, 'extension-origin palette frame')
  const panelBounds = await (await frame.frameElement()).boundingBox()
  assert.ok(panelBounds)
  const viewport = sitePage.viewportSize()
  assert.ok(Math.abs(panelBounds.x * 2 + panelBounds.width - viewport.width) < 3)
  assert.ok(Math.abs(panelBounds.y * 2 + panelBounds.height - viewport.height) < 3)
  await frame.getByLabel('Name *').fill('Lina')
  await frame.getByRole('article', { name: 'Personal offer' }).getByRole('button', { name: '插入', exact: true }).click()
  await sitePage.waitForFunction(() => document.querySelector('#editor').innerText === 'Hi Lina!')
  assert.equal(await sitePage.locator('html').getAttribute('data-sends'), '0')
  scenarios.push('T04/T05 actual isolated frame: shortcut candidate, Tab, dynamic form and expansion without send')

  await mutate({ kind: 'settings', patch: { trigger: 'space' } })
  await go('https://www.instagram.com/direct/t/replydesk-space/')
  await focus()
  await siteTarget()
  await sitePage.locator('#editor').pressSequentially(';deal')
  await sitePage.keyboard.press('Space')
  await sitePage.waitForFunction(() => document.querySelector('#editor').innerText === 'Expansion approved')
  const undoHost = sitePage.locator('[data-replydesk-surface="suggestion"]')
  const undoPosition = await undoHost.boundingBox()
  assert.ok(undoPosition)
  await sitePage.mouse.click(undoPosition.x + 20, undoPosition.y + 12)
  await sitePage.waitForFunction(() => document.querySelector('#editor').innerText.trimEnd() === ';deal')
  await sitePage.locator('#editor').fill('')
  await focus()
  await sitePage.locator('#editor').pressSequentially(';personal')
  await sitePage.keyboard.press('Space')
  await sitePage.locator('[data-replydesk-surface="panel"]').waitFor()
  const activeFrame = sitePage.frames().find(value => value.url() === extension + 'palette.html')
  assert.ok(activeFrame)
  await activeFrame.getByLabel('Name *').fill('Keep source')
  await activeFrame.getByText('已保存本次填写', { exact: true }).waitFor()
  await activeFrame.getByLabel('Name *').press('Escape')
  await sitePage.locator('[data-replydesk-surface="panel"]').waitFor({ state: 'detached' })
  assert.equal((await sitePage.locator('#editor').innerText()).trimEnd(), ';personal')
  await go('https://www.instagram.com/direct/t/a-different-creator/')
  await focus()
  await siteTarget()
  await sitePage.locator('#editor').pressSequentially(';personal')
  await sitePage.keyboard.press('Space')
  await sitePage.locator('[data-replydesk-surface="panel"]').waitFor()
  // The host uses a closed shadow root, so address the extension frame directly.
  const nextFrame = sitePage.frames().find(f => f.url() === extension + 'palette.html') ??
    await sitePage.waitForEvent('framenavigated', { predicate: f => f.url() === extension + 'palette.html' })
  assert.ok(nextFrame)
  await nextFrame.getByLabel('Name *').waitFor()
  assert.equal(await nextFrame.getByLabel('Name *').inputValue(), '')
  assert.equal(await nextFrame.getByRole('button', { name: '插入', exact: true }).isEnabled(), false)
  await nextFrame.getByLabel('Name *').press('Escape')
  scenarios.push('A fresh chat on the same host never restores the previous recipient from a cancelled form')
  await mutate({ kind: 'settings', patch: { trigger: 'candidate', sites: { 'www.instagram.com': { enabled: false, instructions: true, recommend: true, enter: 'smart' } } } })
  await sitePage.waitForTimeout(200)
  assert.equal((await call({ kind: 'site' })).target, null)
  assert.equal(await sitePage.locator('html').getAttribute('data-sends'), '0')
  scenarios.push('T05/T09 optional Space mode and alias, shortcut undo, form cancellation preserved typed text, site disable removed editing')

  await extensionPage.bringToFront()
  await extensionPage.getByRole('button', { name: '首页', exact: true }).click()
  await extensionPage.getByRole('button', { name: '从商务模板起草' }).click()
  const studio = extensionPage.getByRole('dialog')
  await studio.getByLabel('从商务场景起草').selectOption({ label: '询问达人报价' })
  assert.equal(await studio.getByLabel('标题', { exact: true }).inputValue(), '询问达人报价')
  assert.equal((await library()).items.some(item => item.title === '询问达人报价'), false)
  await studio.getByRole('button', { name: '保存话术' }).click()
  await studio.waitFor({ state: 'hidden' })
  assert.equal((await library()).items.find(item => item.title === '询问达人报价').variants.length, 6)
  const bilingual = plain('考核用议价话术', 'Please quote your rate.')
  bilingual.variants.push({ ...version('¿Cuál es tu presupuesto?'), language: 'es' })
  await mutate({ kind: 'item', record: bilingual })
  await search.fill('presupesto')
  const matched = extensionPage.getByRole('article', { name: bilingual.title })
  await matched.getByText('¿Cuál es tu presupuesto?', { exact: false }).first().waitFor()
  assert.match(await matched.locator('.outgoing-snippet').innerText(), /presupuesto/)
  await matched.getByRole('button', { name: '复制', exact: true }).click()
  await matched.getByRole('button', { name: '已复制', exact: true }).waitFor()
  await extensionPage.getByRole('button', { name: '最近', exact: true }).click()
  await extensionPage.getByRole('button', { name: bilingual.title, exact: true }).first().click()
  assert.equal(await matched.getByLabel('话术版本').inputValue(), bilingual.variants[1].id)
  assert.match(await matched.locator('.reply-text').innerText(), /presupuesto/)
  scenarios.push('Studio starter stayed a draft until saved; typo result, clipboard action and Recent all used the same Spanish version')
  await extensionPage.getByRole('button', { name: '首页', exact: true }).click()
  await extensionPage.setViewportSize({ width: 320, height: 860 })
  assert.equal(await extensionPage.evaluate(() => document.body.scrollWidth <= innerWidth), true)
  await extensionPage.screenshot({ path: join(scratch, 'sidepanel-320.png') })
  await extensionPage.getByRole('button', { name: '设置', exact: true }).click()
  await extensionPage.getByLabel('界面语言').selectOption('en')
  await extensionPage.getByRole('heading', { name: 'Settings', exact: true }).waitFor()
  assert.equal(await extensionPage.locator('html').getAttribute('lang'), 'en')
  await extensionPage.getByLabel('Theme', { exact: true }).selectOption('dark')
  await extensionPage.waitForFunction(() => document.documentElement.dataset.theme === 'dark')
  const glassToggle = extensionPage.getByRole('checkbox', { name: 'Glass effect' })
  await glassToggle.click()
  await extensionPage.waitForFunction(() => document.documentElement.dataset.glass === 'false')
  for (const selector of ['.topbar', '.settings-group']) {
    const background = await extensionPage.locator(selector).first().evaluate(element => {
      const style = getComputedStyle(element)
      return { blur: style.backdropFilter, color: style.backgroundColor }
    })
    assert.equal(background.blur, 'none')
    assert.match(background.color, /^rgb\(/, 'the dark surface should be opaque with glass disabled')
  }
  await glassToggle.click()
  await extensionPage.waitForFunction(() => document.documentElement.dataset.glass === 'true')
  await extensionPage.getByRole('button', { name: 'Home', exact: true }).click()
  await extensionPage.screenshot({ path: join(scratch, 'sidepanel-dark-320.png') })
  scenarios.push('T10 320 px layout without horizontal overflow, English UI and dark theme')
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ scenarios, chrome: windows.version, scratch, errors }, null, 2))
} catch (error) {
  const pages = []
  for (const page of ctx.pages()) {
    try {
      pages.push({ url: page.url(), visible: (await page.locator('body').innerText({ timeout: 1500 })).slice(0, 1300) })
      if (page.url().startsWith('chrome-extension:')) await page.screenshot({ path: join(scratch, 'failure.png'), timeout: 1500 })
    } catch { /* preserve original error */ }
  }
  console.log(JSON.stringify({ scenarios, scratch, pages, errors }, null, 2))
  throw error
} finally {
  await ctx.close()
}
