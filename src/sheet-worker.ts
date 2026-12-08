import { sourcesFromFile, sheetBytes } from './sheets.ts'
import { ReplyError } from './model.ts'

self.addEventListener('message', (event: MessageEvent) => {
  const data = event.data
  try {
    if (data.type === 'export') {
      const payload = sheetBytes(data.rows)
      self.postMessage({ ok: true, payload }, { transfer: [payload] })
    } else {
      const payload = sourcesFromFile(data.name, data.bytes, data.encoding, data.delimiter)
      self.postMessage({ ok: true, payload })
    }
  } catch (error) {
    const code = error instanceof ReplyError ? error.code : 'FILE_INVALID'
    const detail = error instanceof ReplyError ? error.detail : undefined
    self.postMessage({ ok: false, code, detail })
  }
})
