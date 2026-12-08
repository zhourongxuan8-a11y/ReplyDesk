import * as XLSX from 'xlsx'
import { MAX_FILE, MAX_ROWS, nf, requireValue, textLines } from './model.ts'

export interface SourceSheet { name: string; rows: string[][] }
export interface ParsedSources { sheets: SourceSheet[]; header: boolean; kind: 'workbook' | 'csv' | 'text' }
export interface Mapping { title: number; reference: number; body: number }
export interface SheetLayout { mapping: Mapping; header: boolean }
export interface SourceRow { id: string; sheet: string; line: number; title: string; reference: string; body: string }

const unpackLimit = 100 * 1024 * 1024
const maxColumns = 160
const maxCells = 750_000
const delimiterCandidates = [',', '\t', ';']
const escapeRe = /[=+\-@\t\r\n＝＋－＠]/

function checkZip(buffer: ArrayBuffer) {
  const view = new DataView(buffer)
  let end = view.byteLength - 22
  while (end >= Math.max(0, view.byteLength - 65_557) && view.getUint32(end, true) !== 0x06054b50) end--
  requireValue(end >= Math.max(0, view.byteLength - 65_557) && end >= 0 && view.getUint32(end, true) === 0x06054b50, 'FILE_INVALID')
  const entries = view.getUint16(end + 10, true)
  const size = view.getUint32(end + 12, true)
  let offset = view.getUint32(end + 16, true)
  const centralEnd = offset + size
  requireValue(entries > 0 && entries <= 2000 && centralEnd <= end, 'FILE_LIMIT')
  let expanded = 0
  for (let index = 0; index < entries; index++) {
    requireValue(offset + 46 <= centralEnd && view.getUint32(offset, true) === 0x02014b50, 'FILE_INVALID')
    expanded += view.getUint32(offset + 24, true)
    requireValue(expanded <= unpackLimit && !(view.getUint16(offset + 8, true) & 1), 'FILE_LIMIT')
    offset += 46 + view.getUint16(offset + 28, true) + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true)
  }
  requireValue(offset <= centralEnd, 'FILE_INVALID')
}

function toCell(value: unknown) {
  return value === null || value === undefined ? '' : textLines(String(value))
}

function workbook(buffer: ArrayBuffer): ParsedSources {
  const signature = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 8))
  if (signature[0] === 0x50 && signature[1] === 0x4b) checkZip(buffer)
  const book = XLSX.read(buffer, {
    type: 'array', cellFormula: false, cellHTML: false, cellStyles: false,
    bookVBA: false, bookFiles: false, sheetRows: MAX_ROWS + 2, dense: true,
  })
  requireValue(book.SheetNames.length > 0 && book.SheetNames.length <= 40, 'SHEET_LIMIT')
  let totalRows = 0
  let totalCells = 0
  const sheets = book.SheetNames.map(name => {
    const sheet = book.Sheets[name]
    const reference = sheet['!ref']
    if (!reference) return { name, rows: [] }
    const range = XLSX.utils.decode_range(reference)
    requireValue(range.e.c < maxColumns, 'COLUMN_LIMIT', name)
    totalRows += range.e.r + 1
    totalCells += (range.e.r + 1) * (range.e.c + 1)
    requireValue(totalRows <= MAX_ROWS + book.SheetNames.length && totalCells <= maxCells, 'ROW_LIMIT')
    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, range: { s: { r: 0, c: 0 }, e: range.e }, raw: false, defval: '', blankrows: true })
    return { name, rows: rows.map(row => row.map(toCell)) }
  })
  return { sheets, header: true, kind: 'workbook' }
}

function detectDelimiter(text: string) {
  const counts = [0, 0, 0]
  let quoted = false
  for (const char of text.slice(0, 4096)) {
    if (char === '"') quoted = !quoted
    if (quoted) continue
    if (char === '\n') break
    const index = delimiterCandidates.indexOf(char)
    if (index >= 0) counts[index]++
  }
  return delimiterCandidates[counts.indexOf(Math.max(...counts))]
}

export function csvRows(raw: string, delimiter = detectDelimiter(raw)): string[][] {
  const input = raw.replace(/^\uFEFF/, '')
  const rows: string[][] = []
  let columns: string[] = []
  let value = ''
  let quoted = false
  for (let index = 0; index < input.length; index++) {
    const char = input[index]
    if (quoted) {
      if (char === '"' && input[index + 1] === '"') { value += '"'; index++ }
      else if (char === '"') quoted = false
      else value += char
    } else if (char === '"' && !value) quoted = true
    else if (char === delimiter) {
      columns.push(textLines(value))
      value = ''
      requireValue(columns.length < maxColumns, 'COLUMN_LIMIT')
    } else if (char === '\r' || char === '\n') {
      if (char === '\r' && input[index + 1] === '\n') index++
      rows.push([...columns, textLines(value)])
      requireValue(rows.length <= MAX_ROWS + 1, 'ROW_LIMIT')
      columns = []
      value = ''
    } else value += char
  }
  requireValue(!quoted, 'CSV_QUOTE')
  if (columns.length || value) rows.push([...columns, textLines(value)])
  requireValue(rows.length <= MAX_ROWS + 1, 'ROW_LIMIT')
  return rows
}

export function textSources(input: string, separated = false, customDelimiter = ''): ParsedSources {
  requireValue(input.length <= MAX_FILE, 'FILE_LIMIT')
  if (separated || /\t/.test(input.split(/\r?\n/, 1)[0])) {
    return { sheets: [{ name: 'Text', rows: csvRows(input, customDelimiter || undefined) }], header: true, kind: 'csv' }
  }
  const text = textLines(input).replace(/^\uFEFF/, '')
  const blocks = customDelimiter ? text.split(customDelimiter) : text.split(/\n\s*(?:---+|===+)\s*\n|\n\s*\n/u)
  const rows = blocks.map(part => {
    const trimmed = part.trim()
    const newline = trimmed.indexOf('\n')
    const firstLine = newline > 0 ? trimmed.slice(0, newline).trim() : ''
    const hasTitle = !!firstLine && firstLine.length < 70 && !/[。！？.!?]$/.test(firstLine)
    return [hasTitle ? firstLine.replace(/^#{1,4}\s+/, '') : '', '', hasTitle ? trimmed.slice(newline + 1).trim() : trimmed]
  })
  requireValue(rows.length <= MAX_ROWS, 'ROW_LIMIT')
  return { sheets: [{ name: 'Text', rows }], header: false, kind: 'text' }
}

export function sourcesFromFile(name: string, buffer: ArrayBuffer, encoding = 'utf-8', delimiter = ''): ParsedSources {
  requireValue(buffer.byteLength > 0 && buffer.byteLength <= MAX_FILE, 'FILE_LIMIT')
  const extension = name.split('.').at(-1)?.toLowerCase()
  if (extension === 'xlsx' || extension === 'xls') return workbook(buffer)
  requireValue(extension === 'txt' || extension === 'csv' || extension === 'tsv', 'FILE_TYPE')
  const text = new TextDecoder(encoding, { fatal: true }).decode(buffer)
  return textSources(text, extension === 'csv' || extension === 'tsv', extension === 'tsv' ? '\t' : delimiter)
}

export function defaultMapping(header: string[], kind: ParsedSources['kind']): Mapping {
  if (kind === 'text') return { title: 0, reference: 1, body: 2 }
  const values = header.map(value => nf(value).replace(/[\s_\/-]+/g, ''))
  return {
    title: values.findIndex(value => ['标题', 'title', 'name', '话术名称'].includes(value)),
    reference: values.findIndex(value => ['中文翻译', '中文参考', '中文', 'internalreference', 'reference', 'chinese'].includes(value)),
    body: values.findIndex(value => ['英文原话', '英文正文', '英文', '正文', 'body', 'english', 'enus', 'text'].includes(value)),
  }
}

export function sheetLayouts(source: ParsedSources): Map<string, SheetLayout> {
  return new Map(source.sheets.map(sheet => [sheet.name, { mapping: defaultMapping(sheet.rows[0] ?? [], source.kind), header: source.header }]))
}

export function mappedRows(source: ParsedSources, layouts: Mapping | Map<string, SheetLayout>, selected: string[], firstRowHeader = true) {
  const records: SourceRow[] = []
  source.sheets.forEach((sheet, s) => {
    if (!selected.includes(sheet.name)) return
    const layout = layouts instanceof Map ? layouts.get(sheet.name) : { mapping: layouts, header: firstRowHeader }
    if (!layout) return
    const { mapping, header } = layout
    sheet.rows.forEach((row, r) => {
      if (header && r === 0) return
      const body = row[mapping.body] ?? ''
      const reference = row[mapping.reference] ?? ''
      const title = (row[mapping.title] || reference || body).trim().split(/\r?\n/)[0].slice(0, 160)
      records.push({ id: s + ':' + r, sheet: sheet.name, line: r + 1, title, reference, body })
    })
  })
  return records
}

export function sheetBytes(rows: string[][]) {
  const book = XLSX.utils.book_new()
  const sheet = XLSX.utils.aoa_to_sheet(rows)
  XLSX.utils.book_append_sheet(book, sheet, 'ReplyDesk')
  return XLSX.write(book, { type: 'array', bookType: 'xlsx', compression: true }) as ArrayBuffer
}

export function csvString(rows: string[][]) {
  return '\uFEFF' + rows.map(row => row.map(raw => {
    const value = escapeRe.test(raw.trimStart()[0] ?? '') || /^[\t\r\n]/.test(raw) ? "'" + raw : raw
    return '"' + value.replaceAll('"', '""') + '"'
  }).join(',')).join('\r\n')
}
