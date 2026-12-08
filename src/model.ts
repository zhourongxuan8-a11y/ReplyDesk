export const LANGUAGES = ['en-US', 'es', 'zh-CN'] as const
export const TONES = ['Friendly', 'Professional', 'Casual', 'Firm'] as const
export const PLATFORMS = ['general', 'instagram', 'whatsapp', 'gmail', 'tiktok'] as const
export const FIELDS = ['body', 'subject', 'signature'] as const
export const KINDS = ['text', 'multiline', 'single', 'multiple', 'number', 'date', 'boolean', 'email', 'phone', 'url'] as const
export const ACTIONS = ['copy', 'insert', 'replace', 'expand'] as const
export const HOME_SECTIONS = ['quick', 'pinned', 'recent', 'stats'] as const
export const HOSTS = {
  'www.instagram.com': 'instagram',
  'web.whatsapp.com': 'whatsapp',
  'mail.google.com': 'gmail',
  'www.tiktok.com': 'tiktok',
} as const
export type Language = typeof LANGUAGES[number]
export type Tone = typeof TONES[number]
export type Platform = typeof PLATFORMS[number]
export type Field = typeof FIELDS[number]
export type VariableKind = typeof KINDS[number]
export type Action = typeof ACTIONS[number]
export type HomeSection = typeof HOME_SECTIONS[number]
export type Density = 'auto' | 'compact' | 'card'
export type Operation = 'insert' | 'replace' | 'expand'
export type VariableValue = string | number | boolean | string[]
export type Values = Record<string, VariableValue>
export type Labels = Partial<Record<Language, string>>
export type Comparator = 'filled' | 'empty' | 'eq' | 'neq' | 'contains' | 'gt' | 'gte' | 'lt' | 'lte' | 'anyOf' | 'allOf' | 'noneOf'

export interface TestRule { varId: string; op: Comparator; value?: VariableValue }
export interface RuleGroup { logic: 'all' | 'any' | 'and' | 'or'; rules: Rule[] }
export type Rule = TestRule | RuleGroup
export interface Variable {
  id: string
  key: string
  label: string
  labels?: Labels
  kind: VariableKind
  required: boolean
  defaultValue?: VariableValue
  min?: number
  max?: number
  decimals?: number
  options?: { id: string; label: string; labels?: Labels }[]
  visibleWhen?: Rule
}

export type Block =
  | { type: 'text'; text: string }
  | { type: 'module'; moduleId: string; moduleRev: number; bindings: Record<string, string> }
  | { type: 'branch'; branches: { when: Rule; blocks: Block[] }[]; otherwise: Block[] }
export type TemplateFields = Record<Field, Block[]>
export interface Snapshot {
  id: string
  savedAt: number
  note: string
  fields: TemplateFields
  variables: Variable[]
}
export interface Variant {
  id: string
  rev: number
  language: Language
  platform: Platform
  tone: Tone
  fields: TemplateFields
  history: Snapshot[]
}
export interface Workspace { id: string; rev: number; name: string; language: Language }
export interface Folder { id: string; rev: number; workspace: string; parent: string | null; name: string; order: number }
export interface Item {
  id: string
  rev: number
  workspace: string
  folder: string | null
  kind: 'ordinary' | 'template'
  title: string
  reference: string
  tags: string[]
  favorite: boolean
  pin: number | null
  variables: Variable[]
  variants: Variant[]
  updatedAt: number
}
export interface ModuleVersion { rev: number; keys: string[]; blocks: Block[]; savedAt: number }
export interface ReplyModule { id: string; rev: number; workspace: string; title: string; versions: ModuleVersion[] }
export interface Shortcut { id: string; rev: number; workspace: string; item: string; name: string; aliases: string[]; enabled: boolean; order: number }
export interface SitePreference {
  enabled: boolean
  instructions: boolean
  recommend: boolean
  workspace?: string
  language?: Language
  tone?: Tone
  enter: 'smart' | 'copy' | 'preview'
}
export interface ViewState {
  section: string
  folder: string | null
  query: string
  across: boolean
  filters: SearchFilters
  scroll: number
  width: number
  rootOnly?: boolean
  editor?: EditorState | null
}
export interface EditorState { key: string; workspace: string; folder: string | null; item?: string; kind: Item['kind']; advanced: boolean }
export interface Preferences {
  uiLanguage: 'zh-CN' | 'en'
  theme: 'system' | 'light' | 'dark'
  glass: boolean
  motion: boolean
  density: Density
  workspace: string
  views: Record<string, ViewState>
  sites: Record<string, SitePreference>
  optionalHosts: string[]
  prefix: string
  instructions: boolean
  trigger: 'candidate' | 'space'
  statsEnabled: boolean
  home: { kind: HomeSection; enabled: boolean; limit: number }[]
  backupDays: number
  lastBackup: number | null
  searchHistory: string[]
  searchHistoryEnabled: boolean
}
export interface UsageEvent {
  id: string; at: number; item: string; variant: string; workspace: string; platform: Platform
  language: Language; tone: Tone; action: Action
}
export interface UsageBucket { day: string; item: string; workspace: string; platform: Platform; count: number }
export type Entity = Workspace | Folder | Item | ReplyModule | Shortcut
export type Collection = 'workspaces' | 'folders' | 'items' | 'modules' | 'shortcuts'
export interface Change { table: Collection; id: string; before: Entity | null; after: Entity | null }
export interface OperationRecord {
  id: string; at: number; label: string; changes: Change[]; undone?: boolean
  undoExpected?: (number | null)[]
}
export interface TrashRecord { id: string; at: number; label: string; changes: Change[] }
export interface Library {
  schemaVersion: 1
  generation: string
  revision: number
  workspaces: Workspace[]
  folders: Folder[]
  items: Item[]
  modules: ReplyModule[]
  shortcuts: Shortcut[]
  preferences: Preferences
  recent: UsageEvent[]
  usage: UsageBucket[]
  trash: TrashRecord[]
  operations: OperationRecord[]
}
export interface SearchFilters { languages: Language[]; platforms: Platform[]; tones: Tone[]; tags: string[]; kind: '' | Item['kind'] }
export interface DraftRecord { key: string; value: unknown; updatedAt: number; generation: string }
export interface Target {
  id: string
  platform: Platform
  insert: boolean
  replace: boolean
  capture: boolean
  requiresChoice?: boolean
}
export interface SiteContext {
  tab?: number
  host?: string
  platform: Platform
  allowed: boolean
  enabled: boolean
  target: Target | null
  preference: SitePreference
}

export const GENERAL = 'general'
export const MAX_OUTPUT = 64 * 1024
export const MAX_ROWS = 10_000
export const MAX_FILE = 20 * 1024 * 1024
export const MAX_BACKUP = 80 * 1024 * 1024
export const DAY = 86_400_000
export const emptyFields = (): TemplateFields => ({ body: [], subject: [], signature: [] })
export const emptyFilters = (): SearchFilters => ({ languages: [], platforms: [], tones: [], tags: [], kind: '' })
export const defaultView = (): ViewState => ({ section: 'home', folder: null, query: '', across: false, filters: emptyFilters(), scroll: 0, width: 0 })
export const defaultSite = (): SitePreference => ({ enabled: true, instructions: true, recommend: true, enter: 'smart' })
export const uid = () => crypto.randomUUID()
export const nf = (value: string) => value.normalize('NFKC').toLocaleLowerCase('en-US')
export const textLines = (value: string) => value.replace(/\r\n?/g, '\n')
export const safeKey = (key: string) => /^[a-z_][a-z_0-9]{0,63}$/i.test(key) && !['constructor', 'prototype', '__proto__'].includes(key)
export const newVariant = (language: Language = 'en-US'): Variant => ({
  id: uid(), rev: 0, language, platform: 'general', tone: 'Friendly', fields: emptyFields(), history: [],
})
export const newItem = (workspace: string, folder: string | null, language: Language, kind: Item['kind'] = 'ordinary'): Item => ({
  id: uid(), rev: 0, workspace, folder, kind, title: '', reference: '', tags: [], favorite: false, pin: null,
  variables: [], variants: [newVariant(language)], updatedAt: Date.now(),
})
export const defaultPreferences = (): Preferences => ({
  uiLanguage: 'zh-CN', theme: 'system', glass: true, motion: true, density: 'auto', workspace: GENERAL, views: {},
  sites: {}, optionalHosts: [], prefix: ';', instructions: true, trigger: 'candidate', statsEnabled: true,
  home: HOME_SECTIONS.map(kind => ({ kind, enabled: true, limit: kind === 'stats' ? 5 : 6 })), backupDays: 7,
  lastBackup: null, searchHistory: [], searchHistoryEnabled: true,
})
export const emptyLibrary = (): Library => ({
  schemaVersion: 1, generation: uid(), revision: 0, workspaces: [{ id: GENERAL, rev: 1, name: 'General', language: 'en-US' }],
  folders: [], items: [], modules: [], shortcuts: [], preferences: defaultPreferences(), recent: [], usage: [],
  trash: [], operations: [],
})
export const variantKey = (variant: Variant) => [variant.language, variant.platform, variant.tone].join('/')
export const textBlock = (text: string): Block => ({ type: 'text', text: textLines(text) })
export const isHostName = (host: string) => /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(host)
export const isDefaultHost = (host: string) => Object.hasOwn(HOSTS, host)
export const platformFor = (host = ''): Platform => HOSTS[host as keyof typeof HOSTS] ?? 'general'
export const hostPattern = (host: string) => `https://${host}/*`
export const configFor = (prefs: Preferences, host = ''): SitePreference => ({ ...defaultSite(), ...prefs.sites[host] })

export class ReplyError extends Error {
  readonly code: string
  readonly detail?: string
  constructor(code: string, detail?: string) {
    super(detail ? code + ' · ' + detail : code)
    this.name = 'ReplyError'
    this.code = code
    this.detail = detail
  }
}

export function requireValue(condition: unknown, code: string, detail?: string): asserts condition {
  if (!condition) throw new ReplyError(code, detail)
}

export function folderPath(state: Pick<Library, 'folders'>, folder: string | null): string {
  if (!folder) return ''
  const byId = new Map(state.folders.map(value => [value.id, value]))
  const seen = new Set<string>()
  const parts: string[] = []
  for (let id: string | null = folder; id && !seen.has(id);) {
    const node: Folder | undefined = byId.get(id)
    if (!node) break
    seen.add(id)
    parts.push(node.name)
    id = node.parent
  }
  return parts.reverse().join(' / ')
}
