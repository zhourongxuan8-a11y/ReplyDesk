import {
  FIELDS, MAX_ROWS, nf, newItem, requireValue, textBlock, textLines, uid,
  type Change, type Item, type Language, type Library, type Platform, type ReplyModule, type Tone, type Variant,
} from './model.ts'
import { remapItem, remapModule, workspaceConflicts, type Backup, type MergeChoice } from './backup.ts'
import { containsModule, ensureFolder, ensureWorkspace, saveItem, setEntity, softDeleteItems, updateModuleReferences } from './library.ts'
import { assertShortcut } from './search.ts'
import { blockText, mapBlocks, validateItem, validateModule } from './template.ts'
import type { SourceRow } from './sheets.ts'

export type ImportChoice = 'skip' | 'new' | 'reference' | 'merge'
export interface ImportSettings { workspace: string; folder: string | null; language: Language; platform: Platform; tone: Tone }
type Similarity = 'exact' | 'translation' | 'title' | 'near'
export interface BatchTarget { id: string; rev: number; variants?: string[] }
export type BatchAction =
  | { kind: 'replace'; find: string; replacement: string; caseSensitive: boolean }
  | { kind: 'move'; folder: string | null }
  | { kind: 'copy'; workspace: string; folder: string | null; modules: 'copy' | 'match'; shortcuts: 'skip' | 'disabled' | 'enabled' }
  | { kind: 'tags'; add: string[]; remove: string[] }
  | { kind: 'favorite' | 'pin' | 'shortcut'; value: boolean }
  | { kind: 'properties'; language?: Language; platform?: Platform; tone?: Tone }
  | { kind: 'delete' }
export interface PreviewRow {
  key: string; title: string; detail?: string; before?: string; after?: string; error?: string; hits?: number
  duplicate?: Similarity; suggested?: ImportChoice; source?: SourceRow
}
export interface Preview {
  id: string; kind: Planned['kind']; rows: PreviewRow[]; count: number
  restore?: { mode: 'merge' | 'replace'; counts: Backup['counts']; conflicts: ReturnType<typeof workspaceConflicts> }
}
interface CommonPlan { id: string; generation: string; revision: number; createdAt: number; preview: Preview }
interface ImportData { row: SourceRow; matchItem?: string; matchRow?: string; eligible: boolean }
type Planned = CommonPlan & (
  | { kind: 'import'; settings: ImportSettings; rows: ImportData[] }
  | { kind: 'batch'; targets: BatchTarget[]; action: BatchAction }
  | { kind: 'module'; module: string; targets: { item: string; variant: string; key: string }[] }
  | { kind: 'restore'; mode: 'merge' | 'replace'; backup: Backup }
)
export type { Planned }
export type PlanInput =
  | { kind: 'import'; rows: SourceRow[]; settings: ImportSettings }
  | { kind: 'batch'; targets: BatchTarget[]; action: BatchAction }
  | { kind: 'module'; id: string }
  | { kind: 'restore'; mode: 'merge' | 'replace'; backup: Backup }
export interface CommitSelection {
  id: string
  selected: string[]
  decisions?: Record<string, ImportChoice>
  merge?: Record<string, MergeChoice>
}

function canonical(value: string) { return nf(value).trim().replace(/\s+/g, ' ') }
function own<T>(object: Record<string, T> | undefined, key: string): T | undefined {
  return object && Object.hasOwn(object, key) ? object[key] : undefined
}
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

function planImport(state: Library, settings: ImportSettings, source: SourceRow[]) {
  ensureWorkspace(state, settings.workspace)
  ensureFolder(state, settings.workspace, settings.folder)
  requireValue(source.length > 0 && source.length <= MAX_ROWS, 'ROW_LIMIT')
  type Candidate = { title: string; reference: string; body: string; matchItem?: string; matchRow?: string }
  const byBody = new Map<string, Candidate>()
  const byExact = new Map<string, Candidate>()
  const byTitle = new Map<string, Candidate>()
  const similar = new Map<string, Candidate[]>()
  function add(candidate: Candidate) {
    const body = canonical(candidate.body)
    if (!byBody.has(body)) byBody.set(body, candidate)
    const exact = JSON.stringify([body, canonical(candidate.reference)])
    if (!byExact.has(exact)) byExact.set(exact, candidate)
    const title = canonical(candidate.title)
    if (!byTitle.has(title)) byTitle.set(title, candidate)
    const prefix = body.split(' ').slice(0, 3).join(' ')
    const comparable = similar.get(prefix) ?? []
    if (body.length >= 18 && comparable.length < 35) similar.set(prefix, [...comparable, candidate])
  }
  for (const item of state.items.filter(entry => entry.workspace === settings.workspace && entry.kind === 'ordinary')) {
    for (const variant of item.variants.filter(entry => entry.language === settings.language)) {
      add({ title: item.title, reference: item.reference, body: blockText(variant.fields.body), matchItem: item.id })
    }
  }
  const rows: ImportData[] = []
  const previews: PreviewRow[] = []
  const ids = new Set<string>()
  for (const row of source) {
    requireValue(!ids.has(row.id), 'PLAN_INVALID')
    ids.add(row.id)
    const eligible = !!row.title?.trim() && !!row.body?.trim() && new TextEncoder().encode(row.body).length <= 64 * 1024
    const body = canonical(row.body)
    const exact = byExact.get(JSON.stringify([body, canonical(row.reference)]))
    const translated = byBody.get(body)
    const titled = byTitle.get(canonical(row.title))
    const words = new Set(body.split(' '))
    const near = similar.get(body.split(' ').slice(0, 3).join(' '))?.find(candidate => {
      const tokens = new Set(canonical(candidate.body).split(' '))
      const shared = [...tokens].filter(word => words.has(word)).length
      return shared / Math.max(tokens.size, words.size) >= .81 && Math.abs(candidate.body.length - row.body.length) < 80
    })
    const match = exact ?? translated ?? titled ?? near
    const duplicate = exact ? 'exact' : translated ? 'translation' : titled ? 'title' : near ? 'near' : undefined
    rows.push({ row, matchItem: match?.matchItem, matchRow: match?.matchRow, eligible })
    previews.push({
      key: row.id, title: row.title || row.sheet + ' #' + row.line, detail: row.sheet + ' · ' + row.line,
      suggested: duplicate === 'exact' || !eligible ? 'skip' : 'new', duplicate,
      before: match ? [match.reference, match.body].filter(Boolean).join('\n') : undefined,
      after: [row.reference, row.body].filter(Boolean).join('\n'),
      error: eligible ? undefined : 'ROW_INVALID', source: row,
    })
    if (eligible) add({ ...row, matchRow: row.id })
  }
  return { rows, previews }
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&')
function replacementPattern(action: Extract<BatchAction, { kind: 'replace' }>) {
  requireValue(typeof action.find === 'string' && action.find.length > 0 && action.find.length <= 1000 && action.replacement.length <= 64 * 1024, 'BATCH_FIND_EMPTY')
  return new RegExp(escapeRegExp(action.find), action.caseSensitive ? 'gu' : 'giu')
}

function changeVariant(variant: Variant, action: BatchAction, selected?: string[]) {
  if (selected && !selected.includes(variant.id)) return { variant, hits: 0 }
  if (action.kind === 'properties') return {
    variant: { ...variant, language: action.language ?? variant.language, platform: action.platform ?? variant.platform, tone: action.tone ?? variant.tone }, hits: 0,
  }
  if (action.kind !== 'replace') return { variant, hits: 0 }
  const expression = replacementPattern(action)
  let hits = 0
  const fields = { ...variant.fields, body: mapBlocks(variant.fields.body, block => block.type === 'text' ? [{
    ...block, text: block.text.replace(expression, () => { hits++; return textLines(action.replacement) }),
  }] : [block]) }
  return { variant: { ...variant, fields }, hits }
}

function proposedItem(state: Library, item: Item, action: BatchAction, selected?: string[]) {
  let hits = 0
  const variants = item.variants.map(variant => {
    const changed = changeVariant(variant, action, selected)
    hits += changed.hits
    return changed.variant
  })
  const proposal = { ...item, variants }
  if (action.kind === 'move') { ensureFolder(state, item.workspace, action.folder); proposal.folder = action.folder }
  if (action.kind === 'favorite') proposal.favorite = action.value
  if (action.kind === 'pin') proposal.pin = action.value ? item.pin ?? (Math.max(-1, ...state.items.filter(entry => entry.workspace === item.workspace).map(entry => entry.pin ?? -1)) + 1) : null
  if (action.kind === 'tags') proposal.tags = [...new Set([...item.tags.filter(tag => !action.remove.includes(tag)), ...action.add])]
  validateItem(proposal, state.modules)
  return { proposal, hits }
}

function copyModulesFor(state: Library, source: Item, action: Extract<BatchAction, { kind: 'copy' }>, cache: Map<string, string>, changes?: Change[]) {
  const modules = new Map<string, ReplyModule>()
  const remaps = new Map<string, string>()
  const byId = new Map(state.modules.map(module => [module.id, module]))
  const referenced = (blocks: Variant['fields']['body']) => {
    mapBlocks(blocks, block => {
      if (block.type === 'module' && !modules.has(block.moduleId)) {
        const module = byId.get(block.moduleId)
        requireValue(module && module.workspace === source.workspace, 'MODULE_MISSING')
        modules.set(module.id, module)
        for (const version of module.versions) referenced(version.blocks)
      }
      return [block]
    })
  }
  for (const variant of source.variants) for (const field of FIELDS) referenced(variant.fields[field])
  for (const module of modules.values()) {
    const cached = cache.get(module.id)
    if (cached) { remaps.set(module.id, cached); continue }
    const destination = state.modules.find(entry => entry.workspace === action.workspace && nf(entry.title) === nf(module.title) &&
      module.versions.every(version => entry.versions.some(candidate => candidate.rev === version.rev && equal(candidate.keys, version.keys) && equal(candidate.blocks, version.blocks))))
    if (action.modules === 'match') requireValue(destination, 'MODULE_REMAP', module.title)
    const id = action.modules === 'match' ? destination!.id : uid()
    remaps.set(module.id, id)
  }
  const remap = (key: string) => remaps.get(key) ?? key
  const copied = action.modules === 'copy' ? [...modules.values()].filter(module => !cache.has(module.id)).map(module => remapModule(module, remap, action.workspace)) : []
  for (const module of copied) validateModule(module, [...state.modules, ...copied])
  if (changes) for (const module of copied) setEntity(state, changes, 'modules', module.id, module)
  for (const [key, id] of remaps) cache.set(key, id)
  return { remap, modules: [...state.modules, ...copied] }
}

function planBatch(state: Library, action: BatchAction, targets: BatchTarget[]) {
  requireValue(targets.length > 0 && targets.length <= MAX_ROWS && new Set(targets.map(entry => entry.id)).size === targets.length, 'BATCH_SELECTION')
  if (action.kind === 'replace') replacementPattern(action)
  if (action.kind === 'copy') { ensureWorkspace(state, action.workspace); ensureFolder(state, action.workspace, action.folder) }
  const byId = new Map(state.items.map(item => [item.id, item]))
  return targets.map(target => {
    const item = byId.get(target.id)
    const key = target.id
    if (!item || item.rev !== target.rev) return { key, title: item?.title ?? key, error: 'CONFLICT' }
    const title = item.title
    try {
      if (action.kind === 'copy') {
        const dependencies = copyModulesFor(state, item, action, new Map())
        const copy = remapItem(item, dependencies.remap, action.workspace, action.folder, false)
        validateItem(copy, dependencies.modules)
        if (action.shortcuts === 'enabled') {
          for (const shortcut of state.shortcuts.filter(entry => entry.item === item.id)) {
            assertShortcut({ ...shortcut, id: uid(), workspace: action.workspace }, state.shortcuts)
          }
        }
        return { key, title, before: state.workspaces.find(workspace => workspace.id === item.workspace)?.name, after: state.workspaces.find(workspace => workspace.id === action.workspace)?.name }
      }
      if (action.kind === 'delete') return { key, title, before: item.title, after: 'Trash' }
      const changed = proposedItem(state, item, action, target.variants)
      if (action.kind === 'replace') {
        const activeVariants = (variant: Variant) => !target.variants || target.variants.includes(variant.id)
        return {
          key, title, hits: changed.hits,
          before: item.variants.filter(activeVariants).map(variant => blockText(variant.fields.body)).join('\n────────\n'),
          after: changed.proposal.variants.filter(activeVariants).map(variant => blockText(variant.fields.body)).join('\n────────\n'),
        }
      }
      if (action.kind === 'tags') return { key, title, before: item.tags.join(', '), after: changed.proposal.tags.join(', ') }
      if (action.kind === 'move') return { key, title, before: state.folders.find(folder => folder.id === item.folder)?.name ?? 'Root', after: state.folders.find(folder => folder.id === action.folder)?.name ?? 'Root' }
      if (action.kind === 'properties') return { key, title, before: item.variants.map(variant => [variant.language, variant.platform, variant.tone].join(' / ')).join('\n'), after: changed.proposal.variants.map(variant => [variant.language, variant.platform, variant.tone].join(' / ')).join('\n') }
      const old = action.kind === 'favorite' ? item.favorite : action.kind === 'pin' ? item.pin !== null : state.shortcuts.some(entry => entry.item === item.id && entry.enabled)
      return { key, title, before: old ? 'On' : 'Off', after: 'value' in action && action.value ? 'On' : 'Off' }
    } catch (error) {
      return { key, title, error: error instanceof Error ? error.message : 'PLAN_INVALID' }
    }
  })
}

export function makePlan(state: Library, input: PlanInput): Planned {
  const id = uid()
  const common = { id, generation: state.generation, revision: state.revision, createdAt: Date.now() }
  const preview = (rows: PreviewRow[]): Preview => ({ id, kind: input.kind, rows, count: rows.length })
  switch (input.kind) {
    case 'import': {
      const { rows, previews } = planImport(state, input.settings, input.rows)
      return { ...common, kind: 'import', settings: input.settings, rows, preview: preview(previews) }
    }
    case 'batch':
      return { ...common, ...input, preview: preview(planBatch(state, input.action, input.targets)) }
    case 'module': {
      const module = state.modules.find(value => value.id === input.id)
      const current = module?.versions.at(-1)
      requireValue(module && current, 'MODULE_MISSING')
      const targets: { item: string; variant: string; key: string }[] = []
      const rows: PreviewRow[] = []
      for (const item of state.items.filter(entry => entry.workspace === module.workspace)) {
        for (const variant of item.variants) {
          const revisions = new Set<number>()
          for (const field of FIELDS) mapBlocks(variant.fields[field], block => {
            if (block.type === 'module' && block.moduleId === module.id && block.moduleRev !== current.rev) revisions.add(block.moduleRev)
            return [block]
          })
          if (!revisions.size) continue
          const key = item.id + '/' + variant.id
          targets.push({ item: item.id, variant: variant.id, key })
          rows.push({
            key, title: item.title, detail: [variant.language, variant.platform, variant.tone].join(' / '),
            before: module.versions.filter(entry => revisions.has(entry.rev)).map(entry => 'v' + entry.rev + ' · ' + blockText(entry.blocks)).join('\n'),
            after: 'v' + current.rev + ' · ' + blockText(current.blocks),
          })
        }
      }
      return { ...common, kind: 'module', module: module.id, targets, preview: preview(rows) }
    }
    case 'restore':
      return { ...input, ...common, preview: { ...preview([]), restore: { mode: input.mode, counts: input.backup.counts, conflicts: workspaceConflicts(state, input.backup) } } }
  }
}

export function applyPlan(state: Library, plan: Exclude<Planned, { kind: 'restore' }>, selection: CommitSelection, requestId: string) {
  requireValue(plan.generation === state.generation && plan.revision === state.revision && Date.now() - plan.createdAt < 3600_000, 'PLAN_STALE')
  const selected = new Set(selection.selected)
  const valid = new Set(plan.preview.rows.filter(entry => !entry.error).map(entry => entry.key))
  requireValue([...selected].every(key => valid.has(key)), 'PLAN_INVALID')
  const changes: Change[] = []
  if (plan.kind === 'module') {
    updateModuleReferences(state, changes, plan.module, plan.targets.filter(entry => selected.has(entry.key)))
  } else if (plan.kind === 'import') {
    const createdRows = new Map<string, string>()
    const { workspace, folder, language, platform, tone } = plan.settings
    for (const [index, entry] of plan.rows.entries()) {
      const row = entry.row
      if (!selected.has(row.id) || !entry.eligible) continue
      const choice = own(selection.decisions, row.id) ?? plan.preview.rows[index].suggested
      if (choice === 'skip') continue
      if (choice === 'new') {
        const item = newItem(workspace, folder, language)
        item.title = row.title
        item.reference = row.reference
        item.variants[0] = { ...item.variants[0], platform, tone, fields: { ...item.variants[0].fields, body: [textBlock(row.body)] } }
        saveItem(state, changes, item)
        createdRows.set(row.id, item.id)
      } else {
        requireValue(choice === 'reference' || choice === 'merge', 'PLAN_INVALID')
        const match = entry.matchItem ?? createdRows.get(entry.matchRow ?? '')
        const item = state.items.find(value => value.id === match)
        requireValue(item, 'IMPORT_TARGET', row.sheet + ' #' + row.line)
        const translated = row.reference.trim()
        let reference = choice === 'reference' ? translated : [...new Set([item.reference.trim(), translated].filter(Boolean))].join('\n')
        if (!translated) reference = item.reference
        saveItem(state, changes, { ...item, reference })
      }
    }
  } else {
    const action = plan.action
    const entries = plan.targets.filter(entry => selected.has(entry.id))
    if (action.kind === 'delete') {
      softDeleteItems(state, changes, entries.map(entry => entry.id), requestId, 'Batch trash')
      return changes
    }
    const moduleCache = new Map<string, string>()
    for (const target of entries) {
      const item = state.items.find(value => value.id === target.id)
      requireValue(item && item.rev === target.rev, 'PLAN_STALE')
      if (action.kind === 'copy') {
        const dependencies = copyModulesFor(state, item, action, moduleCache, changes)
        const generated = new Map<string, string>()
        const remap = (key: string) => {
          const module = dependencies.remap(key)
          if (module !== key) return module
          if (!generated.has(key)) generated.set(key, uid())
          return generated.get(key)!
        }
        const copy = remapItem(item, remap, action.workspace, action.folder, false)
        saveItem(state, changes, { ...copy, pin: null, rev: 0 })
        if (action.shortcuts !== 'skip') {
          for (const shortcut of state.shortcuts.filter(entry => entry.item === item.id)) {
            const copied = { ...shortcut, id: uid(), rev: 0, workspace: action.workspace, item: copy.id, enabled: action.shortcuts === 'enabled' && shortcut.enabled }
            assertShortcut(copied, state.shortcuts)
            setEntity(state, changes, 'shortcuts', copied.id, copied)
          }
        }
      } else if (action.kind === 'shortcut') {
        for (const shortcut of state.shortcuts.filter(entry => entry.item === item.id)) {
          const edited = { ...shortcut, enabled: action.value }
          assertShortcut(edited, state.shortcuts)
          if (edited.enabled !== shortcut.enabled) setEntity(state, changes, 'shortcuts', edited.id, edited)
        }
      } else {
        const { proposal, hits } = proposedItem(state, item, action, target.variants)
        if ((action.kind === 'replace' && hits) || (action.kind !== 'replace' && !equal(item, proposal))) saveItem(state, changes, proposal, 'Before batch update')
      }
    }
  }
  return changes
}

export function exchangeRows(items: Item[], state: Library) {
  const folders = new Map(state.folders.map(folder => [folder.id, folder.name]))
  const names = new Map(state.workspaces.map(workspace => [workspace.id, workspace.name]))
  return [
    ['标题', '中文翻译', '英文原话', 'Brand', 'Folder', 'Kind', 'Language', 'Platform', 'Tone', 'Subject', 'Signature', 'Tags'],
    ...items.flatMap(item => item.variants.map(variant => [
      item.title, item.reference, blockText(variant.fields.body), names.get(item.workspace) ?? '', folders.get(item.folder ?? '') ?? '',
      item.kind, variant.language, variant.platform, variant.tone, blockText(variant.fields.subject), blockText(variant.fields.signature), item.tags.join(', '),
    ])),
  ]
}
