import assert from 'node:assert/strict'
import { cp, mkdtemp, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const [previous, next] = process.argv.slice(2)
assert.ok(previous && next, 'Provide the previous and current unpacked extension directories')
const scratch = await mkdtemp(resolve('upgrade-check-'))
const app = join(scratch, 'extension')
const sdk = process.env.REPLYDESK_PLAYWRIGHT ? pathToFileURL(process.env.REPLYDESK_PLAYWRIGHT).href : 'playwright'
const { chromium } = await import(sdk)
let saved
for (const [index, directory] of [previous, next].entries()) {
  await cp(resolve(directory), app, { recursive: true })
  const context = await chromium.launchPersistentContext(join(scratch, 'profile'), {
    channel: 'chromium', headless: true, executablePath: process.env.REPLYDESK_CHROMIUM,
    args: ['--disable-extensions-except=' + app, '--load-extension=' + app],
  })
  try {
    await context.route(/^https?:\/\//, route => route.abort())
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
    const url = await worker.evaluate(() => chrome.runtime.getURL('sidepanel.html'))
    const page = context.pages()[0] ?? await context.newPage()
    await page.goto(url)
    await page.getByLabel('品牌工作区').waitFor()
    const expectedVersion = JSON.parse(await readFile(resolve(directory, 'manifest.json'), 'utf8')).version
    assert.equal(await page.evaluate(() => chrome.runtime.getManifest().version), expectedVersion)
    if (index === 0) {
      await page.getByRole('button', { name: '新增话术', exact: true }).click()
      await page.getByLabel('标题', { exact: true }).fill('升级核对')
      await page.getByLabel('中文参考', { exact: true }).fill('确认寄样')
      await page.getByLabel('英文正文', { exact: true }).fill('Did the sample reach you?')
      await page.getByRole('button', { name: '保存话术', exact: true }).click()
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
    }
    const state = await page.evaluate(async () => (await chrome.runtime.sendMessage({ kind: 'library' })).payload.library)
    if (index === 0) saved = { url, generation: state.generation, item: state.items[0] }
    else {
      assert.deepEqual({ url, generation: state.generation, item: state.items[0] }, saved)
      await page.getByRole('searchbox', { name: '搜索话术' }).fill('确认寄样')
      assert.match(await page.locator('.outgoing-snippet').innerText(), /Did the sample reach you/)
    }
  } finally { await context.close() }
}
console.log('In-place upgrade retained extension identity, database generation, item revisions, internal reference and English output.')
