import {
  FIELDS, GENERAL, folderPath, nf, requireValue,
  type Item, type Library, type SearchFilters, type Shortcut, type Variant,
} from './model.ts'
import { blockText } from './template.ts'

const words = /[\p{L}\p{N}_-]+/gu
const han = /\p{Script=Han}/u
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })

export function terms(value: string): string[] {
  const result = new Set<string>()
  for (const match of nf(value).matchAll(words)) {
    result.add(match[0])
    if (!han.test(match[0])) continue
    for (const segment of segmenter.segment(match[0])) if (segment.isWordLike) result.add(segment.segment)
    const glyphs = Array.from(match[0])
    for (let index = 1; index < glyphs.length; index++) result.add(glyphs[index - 1] + glyphs[index])
  }
  return [...result]
}

export function spellingDistance(left: string, right: string): number {
  const limit = left.length >= 8 ? 2 : 1
  if (Math.abs(left.length - right.length) > limit) return limit + 1
  let older: number[] = []
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index)
  for (let i = 1; i <= left.length; i++) {
    const current = [i]
    for (let j = 1; j <= right.length; j++) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1
      current[j] = Math.min(current[j - 1] + 1, previous[j] + 1, previous[j - 1] + cost)
      if (i > 1 && j > 1 && left[i - 1] === right[j - 2] && left[i - 2] === right[j - 1]) current[j] = Math.min(current[j], older[j - 2] + 1)
    }
    older = previous
    previous = current
  }
  return previous[right.length]
}

interface FieldIndex { exact: string; tokens: string[]; weight: number }
interface RowIndex { item: Item; variant: Variant; fields: FieldIndex[]; path: string; brand: string; names: string[] }
export interface SearchResult { item: Item; variant: Variant; path: string; brand: string; score: number; names: string[]; matchedVariants: string[] }
export interface SearchOptions {
  query: string; workspace: string; across: boolean; folder?: string | null
  filters: SearchFilters; limit?: number; recent?: string[]
}

function fieldIndex(value: string, weight: number): FieldIndex {
  return { exact: nf(value), tokens: terms(value), weight }
}

export function variantEligible(variant: Variant, filters: SearchFilters) {
  return (!filters.languages.length || filters.languages.includes(variant.language)) &&
    (!filters.platforms.length || filters.platforms.includes(variant.platform)) &&
    (!filters.tones.length || filters.tones.includes(variant.tone))
}

function queryTerms(value: string) {
  return nf(value).match(words) ?? []
}

export function excerpt(text: string, query: string) {
  const trimmed = text.replace(/\s+/g, ' ').trim()
  if (trimmed.length <= 160) return trimmed
  const indexes = queryTerms(query).map(part => nf(trimmed).indexOf(part)).filter(index => index !== -1)
  const start = indexes.length ? Math.max(0, Math.min(...indexes) - 30) : 0
  return (start ? '…' : '') + trimmed.slice(start, start + 150) + (trimmed.length > start + 150 ? '…' : '')
}

export class LibraryIndex {
  private rows: RowIndex[]
  private wordsByWorkspace = new Map<string, Set<string>>()

  constructor(library: Pick<Library, 'items' | 'workspaces' | 'folders' | 'shortcuts'>) {
    const brandNames = new Map(library.workspaces.map(value => [value.id, value.name]))
    const paths = new Map(library.folders.map(value => [value.id, folderPath(library, value.id)]))
    const names = new Map<string, string[]>()
    for (const shortcut of library.shortcuts) {
      names.set(shortcut.item, [...(names.get(shortcut.item) ?? []), shortcut.name, ...shortcut.aliases])
    }
    this.rows = library.items.flatMap(item => {
      const aliases = names.get(item.id) ?? []
      const shared = [fieldIndex(item.title, 40), fieldIndex(aliases.join(' '), 48), fieldIndex(item.reference, 28), fieldIndex(item.tags.join(' '), 24)]
      const vocabulary = this.wordsByWorkspace.get(item.workspace) ?? new Set<string>()
      for (const field of shared) for (const token of field.tokens) vocabulary.add(token)
      this.wordsByWorkspace.set(item.workspace, vocabulary)
      return item.variants.map(variant => {
        const body = fieldIndex(FIELDS.map(field => blockText(variant.fields[field])).join(' '), 15)
        for (const token of body.tokens) {
          if (vocabulary.size >= 25_000) break
          vocabulary.add(token)
        }
        return { item, variant, names: aliases, brand: brandNames.get(item.workspace) ?? '', path: paths.get(item.folder ?? '') ?? '', fields: [...shared, body] }
      })
    })
  }

  search(options: SearchOptions): SearchResult[] {
    const queries = queryTerms(options.query)
    const filter = options.filters
    const best = new Map<string, SearchResult>()
    const recent = new Map([...new Set(options.recent ?? [])].map((id, index) => [id, Math.max(0, .15 - index * .001)]))
    const cache = new Map<string, boolean>()
    function fuzzy(term: string, token: string) {
      if (term.length < 4 || han.test(term) || !/^[a-z0-9-]+$/i.test(term) || Math.abs(term.length - token.length) > 2) return false
      const key = term + ':' + token
      let valid = cache.get(key)
      if (valid === undefined) {
        valid = spellingDistance(term, token) <= (term.length >= 8 ? 2 : 1)
        cache.set(key, valid)
      }
      return valid
    }
    for (const row of this.rows) {
      const { item, variant } = row
      if ((!options.across && item.workspace !== options.workspace) ||
          (options.folder !== undefined && item.folder !== options.folder) ||
          (filter.kind && item.kind !== filter.kind) ||
          (filter.tags.length && !filter.tags.some(tag => item.tags.includes(tag))) || !variantEligible(variant, filter)) continue
      let score = 0
      let missed = false
      for (const term of queries) {
        let match = 0
        for (const field of row.fields) {
          let points = 0
          if (field.tokens.includes(term)) points = field.weight + 12
          else if (field.exact.includes(term)) points = field.weight
          else if (field.tokens.some(token => fuzzy(term, token))) points = field.weight * .32
          match = Math.max(match, points)
        }
        if (!match) { missed = true; break }
        score += match
      }
      if (missed) continue
      const previous = best.get(item.id)
      const ranked = score + (item.favorite ? .2 : 0) + (recent.get(item.id) ?? 0)
      if (previous && previous.score >= ranked) {
        if (previous.score === ranked) previous.matchedVariants.push(variant.id)
        continue
      }
      best.set(item.id, {
        item, variant, brand: row.brand, path: row.path, names: row.names,
        score: ranked, matchedVariants: [variant.id],
      })
    }
    return [...best.values()].sort((a, b) => b.score - a.score || b.item.updatedAt - a.item.updatedAt || a.item.title.localeCompare(b.item.title)).slice(0, options.limit ?? 1000)
  }

  suggest(query: string, workspace: string, across: boolean) {
    const token = queryTerms(query).at(-1)
    if (!token || token.length < 2) return []
    const vocabulary = across ? new Set([...this.wordsByWorkspace.values()].flatMap(set => [...set])) : this.wordsByWorkspace.get(workspace)
    if (!vocabulary) return []
    return [...vocabulary].filter(word => word !== token && (word.startsWith(token) || (
      !han.test(token) && token.length >= 4 && spellingDistance(token, word) <= (token.length >= 8 ? 2 : 1)
    ))).sort((a, b) => Number(b.startsWith(token)) - Number(a.startsWith(token)) || a.length - b.length || a.localeCompare(b)).slice(0, 5)
  }
}

export function highlight(text: string, query: string): { text: string; match: boolean }[] {
  const matches = queryTerms(query)
  if (!text || !matches.length) return [{ text, match: false }]
  const normalized = nf(text)
  if (normalized.length !== text.length) return [{ text, match: matches.some(term => normalized.includes(term)) }]
  const hits: { start: number; end: number }[] = []
  for (const part of matches) {
    for (let start = normalized.indexOf(part); start >= 0; start = normalized.indexOf(part, start + part.length)) {
      hits.push({ start, end: start + part.length })
    }
  }
  if (!hits.length) {
    for (const word of normalized.matchAll(words)) {
      if (matches.some(term => term.length >= 4 && !han.test(term) && spellingDistance(term, word[0]) <= (term.length >= 8 ? 2 : 1))) {
        hits.push({ start: word.index, end: word.index + word[0].length })
      }
    }
  }
  hits.sort((a, b) => a.start - b.start)
  const merged: typeof hits = []
  for (const hit of hits) {
    const last = merged.at(-1)
    if (last && last.end >= hit.start) last.end = Math.max(last.end, hit.end)
    else merged.push(hit)
  }
  let start = 0
  const result = []
  for (const hit of merged) {
    if (hit.start > start) result.push({ text: text.slice(start, hit.start), match: false })
    result.push({ text: text.slice(hit.start, hit.end), match: true })
    start = hit.end
  }
  if (start < text.length) result.push({ text: text.slice(start), match: false })
  return result
}

export const shortcutName = (value: string) => nf(value.trim())
export const validShortcut = (value: string) => /^[\p{L}\p{N}_-]{1,40}$/u.test(value)
export const validPrefix = (value: string) => /^[^\s\p{L}\p{N}]{1,4}$/u.test(value) && !/[\r\n]/.test(value)

export function shortcutNames(shortcut: Pick<Shortcut, 'name' | 'aliases'>) {
  return [shortcut.name, ...shortcut.aliases].map(shortcutName)
}

export function assertShortcut(shortcut: Shortcut, others: Shortcut[]) {
  const names = shortcutNames(shortcut)
  requireValue(names.every(validShortcut) && names.length <= 32, 'SHORTCUT_NAME')
  requireValue(new Set(names).size === names.length, 'SHORTCUT_CONFLICT', shortcut.name)
  if (!shortcut.enabled) return
  const conflict = others.find(candidate => candidate.id !== shortcut.id && candidate.enabled &&
    candidate.workspace === shortcut.workspace && shortcutNames(candidate).some(name => names.includes(name)))
  requireValue(!conflict, 'SHORTCUT_CONFLICT', conflict?.name)
}

export function lookupShortcut(shortcuts: Shortcut[], workspace: string, token: string) {
  const normalized = shortcutName(token)
  if (!validShortcut(normalized)) return undefined
  return shortcuts.find(candidate => candidate.enabled && candidate.workspace === workspace && shortcutNames(candidate).includes(normalized))
    ?? shortcuts.find(candidate => candidate.enabled && candidate.workspace === GENERAL && shortcutNames(candidate).includes(normalized))
}
