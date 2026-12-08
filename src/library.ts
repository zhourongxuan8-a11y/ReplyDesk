import {
  ACTIONS, GENERAL, LANGUAGES, DAY, FIELDS, defaultPreferences, defaultView, isDefaultHost, isHostName, nf, requireValue, safeKey, uid,
  type Action, type Change, type Collection, type Entity, type Folder, type Item, type Library,
  type OperationRecord, type Platform, type Preferences, type ReplyModule, type Shortcut, type Variant,
  type ViewState, type Workspace,
} from './model.ts'
import { appendSnapshot, mapBlocks, validateItem, validateModule } from './template.ts'
import { assertShortcut, validPrefix } from './search.ts'

export type LibraryMutation =
  | { kind: 'workspace'; record: Workspace }
  | { kind: 'folder'; record: Folder }
  | { kind: 'folderMove'; id: string; rev: number; parent: string | null; before?: string }
  | { kind: 'item'; record: Item; note?: string; snapshotVariant?: string; quickShortcut?: string }
  | { kind: 'flag'; id: string; rev: number; flag: 'favorite' | 'pin'; value: boolean }
  | { kind: 'pinMove'; id: string; rev: number; before?: string }
  | { kind: 'shortcut'; record: Shortcut }
  | { kind: 'shortcutMove'; id: string; rev: number; direction: -1 | 1 }
  | { kind: 'shortcutToggle'; ids: string[]; enabled: boolean }
  | { kind: 'module'; record: ReplyModule }
  | { kind: 'history'; item: string; rev: number; variant: string; snapshot: string }
  | { kind: 'delete'; table: Collection; id: string; rev: number; children?: 'lift' | 'trash' }
  | { kind: 'restoreTrash'; ids: string[]; folder?: string | null }
  | { kind: 'purge'; ids: string[] }
  | { kind: 'undo' | 'redo'; id: string }
  | { kind: 'settings'; patch: Partial<Preferences> }
  | { kind: 'view'; workspace: string; patch: Partial<ViewState> }
  | { kind: 'searchHistory'; query?: string }
  | { kind: 'clearUsage'; recentOnly: boolean }

type Revisioned = Entity | null | undefined
const contentTables: Collection[] = ['workspaces', 'folders', 'modules', 'items', 'shortcuts']
function collection(state: Library, table: Collection) { return state[table] as Entity[] }
export function entity(state: Library, table: Collection, id: string) { return collection(state, table).find(entry => entry.id === id) }
const revisionOf = (entry: Revisioned) => entry?.rev ?? null
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

export function expect(state: Library, table: Collection, id: string, revision: number) {
  requireValue((entity(state, table, id)?.rev ?? 0) === revision, 'CONFLICT')
}

export function setEntity(state: Library, changes: Change[], table: Collection, id: string, proposed: Entity | null) {
  const records = collection(state, table)
  const index = records.findIndex(record => record.id === id)
  const before = index >= 0 ? records[index] : null
  if (!before && !proposed) return
  const after = proposed ? { ...proposed, id, rev: Math.max(before?.rev ?? 0, proposed.rev) + 1 } : null
  if (after && index < 0) records.push(after)
  if (after && index >= 0) records[index] = after
  if (!after && index >= 0) records.splice(index, 1)
  const existing = changes.find(change => change.table === table && change.id === id)
  if (existing) existing.after = after
  else changes.push({ table, id, before, after })
}

export function logOperation(state: Library, changes: Change[], id: string, label: string) {
  if (!changes.length) return
  state.revision++
  state.operations.push({ id, label, at: Date.now(), changes })
}

export function ensureWorkspace(state: Library, workspace: string) {
  requireValue(state.workspaces.some(entry => entry.id === workspace), 'WORKSPACE_MISSING')
}

export function ensureFolder(state: Library, workspace: string, folder: string | null, child?: string) {
  if (folder === null) return
  const byId = new Map(state.folders.map(entry => [entry.id, entry]))
  const seen = new Set<string>()
  let current: string | null = folder
  while (current) {
    requireValue(current !== child && !seen.has(current), 'FOLDER_CYCLE')
    seen.add(current)
    const node: Folder | undefined = byId.get(current)
    requireValue(node && node.workspace === workspace, 'FOLDER_MISSING')
    current = node.parent
  }
}

export function saveItem(state: Library, changes: Change[], proposed: Item, note?: string, snapshotVariant?: string, restoreVariant?: string) {
  expect(state, 'items', proposed.id, proposed.rev)
  ensureWorkspace(state, proposed.workspace)
  ensureFolder(state, proposed.workspace, proposed.folder)
  const previous = state.items.find(item => item.id === proposed.id)
  const item: Item = {
    ...proposed,
    title: proposed.title.trim(),
    tags: [...new Set(proposed.tags.map(tag => tag.trim()).filter(Boolean))].slice(0, 100),
    updatedAt: Date.now(),
    variants: proposed.variants.map(variant => {
      const prior = previous?.variants.find(entry => entry.id === variant.id)
      if (!prior) return { ...variant, rev: 1, history: [] }
      const modified = !same(variant.fields, prior.fields) || !same(proposed.variables, previous!.variables) ||
        variant.language !== prior.language || variant.platform !== prior.platform || variant.tone !== prior.tone
      const history = [...prior.history]
      if (modified || restoreVariant === variant.id) history.push(appendSnapshot(prior, previous!.variables, note ?? 'Auto'))
      if (snapshotVariant === variant.id) history.push(appendSnapshot(variant, proposed.variables, note || 'Snapshot'))
      return { ...variant, rev: prior.rev + Number(modified || snapshotVariant === variant.id || restoreVariant === variant.id), history }
    }),
  }
  validateItem(item, state.modules)
  setEntity(state, changes, 'items', item.id, item)
  for (const shortcut of [...state.shortcuts]) {
    if (shortcut.item === item.id && shortcut.workspace !== item.workspace) {
      const moved = { ...shortcut, workspace: item.workspace }
      assertShortcut(moved, state.shortcuts)
      setEntity(state, changes, 'shortcuts', shortcut.id, moved)
    }
  }
}

function saveModule(state: Library, changes: Change[], proposed: ReplyModule) {
  expect(state, 'modules', proposed.id, proposed.rev)
  ensureWorkspace(state, proposed.workspace)
  const previous = state.modules.find(entry => entry.id === proposed.id)
  requireValue(!previous || previous.workspace === proposed.workspace, 'MODULE_BRAND')
  const next = proposed.versions.at(-1)
  requireValue(next, 'MODULE_REQUIRED')
  const module: ReplyModule = {
    ...proposed, title: proposed.title.trim(),
    versions: [...(previous?.versions ?? []), { ...next, rev: (previous?.versions.at(-1)?.rev ?? 0) + 1, savedAt: Date.now() }],
  }
  validateModule(module, state.modules)
  setEntity(state, changes, 'modules', module.id, module)
}

function saveShortcut(state: Library, changes: Change[], shortcut: Shortcut) {
  expect(state, 'shortcuts', shortcut.id, shortcut.rev)
  requireValue(state.items.some(item => item.id === shortcut.item && item.workspace === shortcut.workspace), 'ITEM_MISSING')
  const normalized = { ...shortcut, name: shortcut.name.trim(), aliases: shortcut.aliases.map(alias => alias.trim()).filter(Boolean) }
  assertShortcut(normalized, state.shortcuts)
  setEntity(state, changes, 'shortcuts', shortcut.id, normalized)
}

export function containsModule(blocks: Variant['fields']['body'], moduleId: string): boolean {
  return blocks.some(block => block.type === 'module' ? block.moduleId === moduleId :
    block.type === 'branch' && (block.branches.some(branch => containsModule(branch.blocks, moduleId)) || containsModule(block.otherwise, moduleId)))
}

function moduleReferences(state: Library, id: string) {
  return state.items.some(item => item.variants.some(variant =>
    FIELDS.some(field => containsModule(variant.fields[field], id) || variant.history.some(version => containsModule(version.fields[field], id))))) ||
    state.modules.some(module => module.id !== id && module.versions.some(version => containsModule(version.blocks, id)))
}

function removeItem(state: Library, changes: Change[], id: string) {
  for (const shortcut of [...state.shortcuts]) if (shortcut.item === id) setEntity(state, changes, 'shortcuts', shortcut.id, null)
  setEntity(state, changes, 'items', id, null)
}

export function softDeleteItems(state: Library, changes: Change[], ids: string[], requestId: string, label: string) {
  const begin = changes.length
  for (const id of ids) removeItem(state, changes, id)
  if (changes.length > begin) state.trash.push({ id: requestId, at: Date.now(), label, changes: changes.slice(begin).filter(change => !change.after) })
}

function deleteEntity(state: Library, changes: Change[], operation: Extract<LibraryMutation, { kind: 'delete' }>, requestId: string) {
  const { table, id, rev, children } = operation
  expect(state, table, id, rev)
  const entry = entity(state, table, id)
  requireValue(entry, 'ITEM_MISSING')
  if (table === 'items') {
    softDeleteItems(state, changes, [id], requestId, (entry as Item).title)
    return
  }
  if (table === 'folders') {
    const folder = entry as Folder
    requireValue(children === 'lift' || children === 'trash', 'FOLDER_DISPOSITION')
    if (children === 'lift') {
      for (const other of [...state.folders]) if (other.parent === id) setEntity(state, changes, 'folders', other.id, { ...other, parent: folder.parent })
      for (const item of [...state.items]) if (item.folder === id) setEntity(state, changes, 'items', item.id, { ...item, folder: folder.parent })
    } else {
      const descendants = new Set([id])
      const queue = [id]
      const byParent = new Map<string, Folder[]>()
      for (const child of state.folders) {
        if (child.parent) byParent.set(child.parent, [...(byParent.get(child.parent) ?? []), child])
      }
      for (let cursor = 0; cursor < queue.length; cursor++) {
        for (const child of byParent.get(queue[cursor]) ?? []) {
          if (!descendants.has(child.id)) { descendants.add(child.id); queue.push(child.id) }
        }
      }
      for (const item of [...state.items]) if (item.folder && descendants.has(item.folder)) removeItem(state, changes, item.id)
      for (const child of descendants) if (child !== id) setEntity(state, changes, 'folders', child, null)
    }
  }
  if (table === 'workspaces') {
    requireValue(id !== GENERAL && children === 'trash', 'WORKSPACE_PROTECTED')
    for (const item of [...state.items]) if (item.workspace === id) removeItem(state, changes, item.id)
    for (const folder of [...state.folders]) if (folder.workspace === id) setEntity(state, changes, 'folders', folder.id, null)
    for (const module of [...state.modules]) if (module.workspace === id) setEntity(state, changes, 'modules', module.id, null)
    if (state.preferences.workspace === id) state.preferences.workspace = GENERAL
  }
  if (table === 'modules') requireValue(!moduleReferences(state, id), 'MODULE_REFERENCED')
  setEntity(state, changes, table, id, null)
  state.trash.push({ id: requestId, at: Date.now(), label: 'title' in entry ? entry.title : entry.name, changes: changes.filter(change => !change.after) })
}

function validateReferences(state: Library, changes: Change[]) {
  for (const change of changes) {
    const entry = change.after
    if (!entry) continue
    if ('workspace' in entry) ensureWorkspace(state, entry.workspace)
    switch (change.table) {
      case 'folders': {
        const folder = entry as Folder
        ensureFolder(state, folder.workspace, folder.parent, folder.id)
        break
      }
      case 'items': {
        const item = entry as Item
        ensureFolder(state, item.workspace, item.folder)
        validateItem(item, state.modules)
        break
      }
      case 'modules': validateModule(entry as ReplyModule, state.modules); break
      case 'shortcuts': {
        const shortcut = entry as Shortcut
        requireValue(state.items.some(item => item.id === shortcut.item && item.workspace === shortcut.workspace), 'ITEM_MISSING')
        assertShortcut(shortcut, state.shortcuts)
        break
      }
      case 'workspaces':
        requireValue(!state.workspaces.some(workspace => workspace.id !== entry.id && nf(workspace.name) === nf((entry as Workspace).name)), 'WORKSPACE_EXISTS')
        break
    }
  }
  for (const change of changes) {
    if (change.after || !change.before) continue
    if (change.table === 'folders') requireValue(!state.folders.some(folder => folder.parent === change.id) && !state.items.some(item => item.folder === change.id), 'UNDO_CONFLICT')
    if (change.table === 'modules') requireValue(!moduleReferences(state, change.id), 'MODULE_REFERENCED')
    if (change.table === 'items') requireValue(!state.shortcuts.some(shortcut => shortcut.item === change.id), 'UNDO_CONFLICT')
    if (change.table === 'workspaces') requireValue(![...state.items, ...state.folders, ...state.modules, ...state.shortcuts].some(entry => entry.workspace === change.id), 'UNDO_CONFLICT')
  }
}

function restoreTrash(state: Library, changes: Change[], ids: string[], fallback: string | null = null) {
  const records = state.trash.filter(record => ids.includes(record.id))
  requireValue(records.length && records.length === new Set(ids).size, 'ITEM_MISSING')
  const entries = records.flatMap(record => record.changes).filter(change => change.before)
  const restoredFolders = new Set(entries.filter(change => change.table === 'folders').map(change => change.id))
  for (const table of contentTables) {
    for (const change of entries.filter(entry => entry.table === table)) {
      requireValue(!entity(state, table, change.id), 'CONFLICT')
      let entry = change.before!
      if (table === 'folders') {
        const folder = entry as Folder
        if (folder.parent && !restoredFolders.has(folder.parent) && !state.folders.some(other => other.id === folder.parent)) entry = { ...folder, parent: fallback }
      }
      if (table === 'items') {
        const item = entry as Item
        if (item.folder && !restoredFolders.has(item.folder) && !state.folders.some(other => other.id === item.folder)) entry = { ...item, folder: fallback }
      }
      setEntity(state, changes, table, change.id, entry)
    }
  }
  validateReferences(state, changes)
  state.trash = state.trash.filter(record => !ids.includes(record.id))
}

function replayOperation(state: Library, operation: OperationRecord, redo: boolean) {
  requireValue(redo ? operation.undone : !operation.undone, 'UNDO_CONFLICT')
  for (const [index, change] of operation.changes.entries()) {
    const expected = redo ? operation.undoExpected?.[index] : revisionOf(change.after)
    requireValue(revisionOf(entity(state, change.table, change.id)) === expected, 'UNDO_CONFLICT')
  }
  const updates: Change[] = []
  for (const change of operation.changes) setEntity(state, updates, change.table, change.id, redo ? change.after : change.before)
  validateReferences(state, updates)
  if (redo) {
    operation.changes.forEach(change => { change.after = entity(state, change.table, change.id) ?? null })
    const removed = operation.changes.filter(change => !change.after)
    if (removed.length) state.trash.push({ id: operation.id, at: Date.now(), label: operation.label, changes: removed })
  } else {
    operation.undoExpected = operation.changes.map(change => revisionOf(entity(state, change.table, change.id)))
    state.trash = state.trash.filter(record => record.id !== operation.id)
  }
  operation.undone = !redo
  state.revision++
}

export function applyMutation(state: Library, mutation: LibraryMutation, requestId: string) {
  const changes: Change[] = []
  let label: string = mutation.kind
  switch (mutation.kind) {
    case 'workspace': {
      const record = { ...mutation.record, name: mutation.record.name.trim() }
      expect(state, 'workspaces', record.id, record.rev)
      requireValue(record.name && record.name.length <= 100 && LANGUAGES.includes(record.language), 'WORKSPACE_NAME')
      requireValue(record.id !== GENERAL || record.name === 'General', 'WORKSPACE_PROTECTED')
      requireValue(!state.workspaces.some(workspace => workspace.id !== record.id && nf(workspace.name) === nf(record.name)), 'WORKSPACE_EXISTS')
      setEntity(state, changes, 'workspaces', record.id, record)
      label = record.name
      break
    }
    case 'folder': {
      const record = { ...mutation.record, name: mutation.record.name.trim() }
      expect(state, 'folders', record.id, record.rev)
      ensureWorkspace(state, record.workspace)
      ensureFolder(state, record.workspace, record.parent, record.id)
      requireValue(record.name && record.name.length <= 160, 'FOLDER_NAME')
      setEntity(state, changes, 'folders', record.id, record)
      label = record.name
      break
    }
    case 'folderMove': {
      const folder = state.folders.find(entry => entry.id === mutation.id)
      requireValue(folder, 'FOLDER_MISSING')
      expect(state, 'folders', folder.id, mutation.rev)
      ensureFolder(state, folder.workspace, mutation.parent, folder.id)
      const siblings = state.folders.filter(entry => entry.workspace === folder.workspace && entry.parent === mutation.parent && entry.id !== folder.id).sort((a, b) => a.order - b.order)
      const index = mutation.before ? siblings.findIndex(entry => entry.id === mutation.before) : siblings.length
      requireValue(index >= 0, 'FOLDER_MISSING')
      siblings.splice(index, 0, { ...folder, parent: mutation.parent })
      siblings.forEach((entry, rank) => {
        if (entry.id === folder.id || entry.order !== rank) setEntity(state, changes, 'folders', entry.id, { ...entry, order: rank })
      })
      label = folder.name
      break
    }
    case 'item':
      saveItem(state, changes, mutation.record, mutation.note, mutation.snapshotVariant)
      if (mutation.quickShortcut?.trim()) {
        const item = mutation.record
        const name = mutation.quickShortcut.trim()
        saveShortcut(state, changes, { id: uid(), rev: 0, workspace: item.workspace, item: item.id, name, aliases: [], enabled: true, order: Date.now() })
      }
      label = mutation.record.title
      break
    case 'history': {
      const item = state.items.find(entry => entry.id === mutation.item)
      const variant = item?.variants.find(entry => entry.id === mutation.variant)
      const snapshot = variant?.history.find(entry => entry.id === mutation.snapshot)
      requireValue(item && variant && snapshot, 'ITEM_MISSING')
      expect(state, 'items', item.id, mutation.rev)
      requireValue(same(item.variables.map(v => [v.id, v.key, v.kind]), snapshot.variables.map(v => [v.id, v.key, v.kind])), 'VARIABLE_MIGRATION')
      saveItem(state, changes, { ...item, variants: item.variants.map(entry => entry.id === variant.id ? { ...entry, fields: snapshot.fields } : entry) }, 'Before restore', undefined, variant.id)
      label = item.title
      break
    }
    case 'flag': {
      const item = state.items.find(entry => entry.id === mutation.id)
      requireValue(item, 'ITEM_MISSING')
      expect(state, 'items', item.id, mutation.rev)
      const last = Math.max(-1, ...state.items.filter(entry => entry.workspace === item.workspace).map(entry => entry.pin ?? -1))
      const patch = mutation.flag === 'pin' ? { pin: mutation.value ? last + 1 : null } : { favorite: mutation.value }
      setEntity(state, changes, 'items', item.id, { ...item, ...patch })
      label = item.title
      break
    }
    case 'pinMove': {
      const item = state.items.find(entry => entry.id === mutation.id)
      requireValue(item && item.pin !== null, 'ITEM_MISSING')
      expect(state, 'items', item.id, mutation.rev)
      const ordered = state.items.filter(entry => entry.workspace === item.workspace && entry.pin !== null && entry.id !== item.id).sort((a, b) => a.pin! - b.pin!)
      const target = mutation.before ? ordered.findIndex(entry => entry.id === mutation.before) : ordered.length
      requireValue(target >= 0, 'ITEM_MISSING')
      ordered.splice(target, 0, item)
      ordered.forEach((entry, index) => {
        if (entry.pin !== index) setEntity(state, changes, 'items', entry.id, { ...entry, pin: index })
      })
      break
    }
    case 'shortcut':
      saveShortcut(state, changes, mutation.record)
      label = mutation.record.name
      break
    case 'shortcutMove': {
      const shortcut = state.shortcuts.find(entry => entry.id === mutation.id)
      requireValue(shortcut, 'ITEM_MISSING')
      expect(state, 'shortcuts', shortcut.id, mutation.rev)
      const ordered = state.shortcuts.filter(entry => entry.workspace === shortcut.workspace).sort((a, b) => a.order - b.order)
      const index = ordered.findIndex(entry => entry.id === shortcut.id)
      const adjacent = index + mutation.direction
      if (adjacent < 0 || adjacent >= ordered.length) break
      ;[ordered[index], ordered[adjacent]] = [ordered[adjacent], ordered[index]]
      ordered.forEach((entry, order) => {
        if (entry.order !== order) setEntity(state, changes, 'shortcuts', entry.id, { ...entry, order })
      })
      break
    }
    case 'shortcutToggle':
      for (const shortcut of [...state.shortcuts]) {
        if (mutation.ids.includes(shortcut.id) && shortcut.enabled !== mutation.enabled) {
          saveShortcut(state, changes, { ...shortcut, enabled: mutation.enabled })
        }
      }
      break
    case 'module':
      saveModule(state, changes, mutation.record)
      label = mutation.record.title
      break
    case 'delete':
      deleteEntity(state, changes, mutation, requestId)
      label = changes.find(change => change.id === mutation.id)?.before && 'title' in changes.find(change => change.id === mutation.id)!.before!
        ? (changes.find(change => change.id === mutation.id)!.before as Item).title : 'Trash'
      break
    case 'restoreTrash':
      restoreTrash(state, changes, mutation.ids, mutation.folder)
      label = 'Restore trash'
      break
    case 'purge': {
      const entries = state.trash.filter(record => mutation.ids.includes(record.id))
      const ids = new Set(entries.flatMap(record => record.changes.map(change => change.id)))
      state.trash = state.trash.filter(record => !mutation.ids.includes(record.id))
      state.operations = state.operations.filter(operation => !operation.changes.some(change => ids.has(change.id)))
      state.revision++
      break
    }
    case 'undo': case 'redo': {
      const operation = state.operations.find(entry => entry.id === mutation.id)
      requireValue(operation, 'ITEM_MISSING')
      replayOperation(state, operation, mutation.kind === 'redo')
      break
    }
    case 'settings': {
      const patch = { ...mutation.patch }
      delete patch.optionalHosts
      if (patch.prefix !== undefined) requireValue(validPrefix(patch.prefix), 'SHORTCUT_PREFIX')
      if (patch.workspace !== undefined) ensureWorkspace(state, patch.workspace)
      if (patch.backupDays !== undefined) requireValue(Number.isInteger(patch.backupDays) && patch.backupDays >= 1 && patch.backupDays <= 365, 'INVALID_VALUE')
      state.preferences = { ...state.preferences, ...patch }
      break
    }
    case 'view':
      ensureWorkspace(state, mutation.workspace)
      state.preferences.views[mutation.workspace] = { ...defaultView(), ...state.preferences.views[mutation.workspace], ...mutation.patch }
      break
    case 'searchHistory': {
      if (mutation.query === undefined) { state.preferences.searchHistory = []; break }
      const query = mutation.query.trim().slice(0, 200)
      if (query && state.preferences.searchHistoryEnabled) {
        state.preferences.searchHistory = [query, ...state.preferences.searchHistory.filter(value => value !== query)].slice(0, 20)
      }
      break
    }
    case 'clearUsage':
      if (mutation.recentOnly) state.recent = []
      else state.usage = []
      break
  }
  logOperation(state, changes, requestId, label)
  if (!state.workspaces.some(workspace => workspace.id === state.preferences.workspace)) state.preferences.workspace = GENERAL
  return { changed: changes.map(change => change.id), revision: state.revision }
}

export function recordUsage(state: Library, id: string, itemId: string, variantId: string, platform: Platform, action: Action) {
  requireValue(ACTIONS.includes(action), 'INVALID_ACTION')
  const item = state.items.find(entry => entry.id === itemId)
  const variant = item?.variants.find(entry => entry.id === variantId)
  if (!item || !variant) return false
  const at = Date.now()
  state.recent = [{ id, at, item: item.id, variant: variant.id, workspace: item.workspace, platform, language: variant.language, tone: variant.tone, action }, ...state.recent].slice(0, 100)
  if (!state.preferences.statsEnabled) return true
  const day = new Date(at).toISOString().slice(0, 10)
  const current = state.usage.find(entry => entry.day === day && entry.item === item.id && entry.workspace === item.workspace && entry.platform === platform)
  if (current) current.count++
  else state.usage.push({ day, item: item.id, workspace: item.workspace, platform, count: 1 })
  return true
}

export function updateHost(state: Library, host: string, grant: boolean) {
  requireValue(isHostName(host) && !isDefaultHost(host), 'HOST_INVALID')
  const hosts = new Set(state.preferences.optionalHosts)
  if (grant) hosts.add(host)
  else hosts.delete(host)
  state.preferences.optionalHosts = [...hosts]
  return state.preferences.optionalHosts
}

export function prunePreferences(value: Partial<Preferences> = {}) {
  const defaults = defaultPreferences()
  const prefs = { ...defaults, ...value, optionalHosts: [] }
  const safeRecord = <T>(input: Record<string, T>) => Object.fromEntries(Object.entries(input ?? {}).filter(([key]) => !['__proto__', 'prototype', 'constructor'].includes(key)))
  prefs.views = safeRecord(prefs.views)
  prefs.sites = safeRecord(prefs.sites)
  return prefs
}

export const expiredDraft = (when: number) => Date.now() - when > 30 * DAY
export const validFieldKey = (key: string) => safeKey(key)

export function updateModuleReferences(state: Library, changes: Change[], id: string, picked: { item: string; variant: string }[]) {
  const module = state.modules.find(value => value.id === id)
  const latest = module?.versions.at(-1)
  requireValue(module && latest, 'MODULE_MISSING')
  const items = new Set(picked.map(entry => entry.item))
  for (const item of state.items.filter(entry => items.has(entry.id))) {
    requireValue(item.workspace === module.workspace, 'MODULE_BRAND')
    const variants = item.variants.map(variant => {
      if (!picked.some(entry => entry.item === item.id && entry.variant === variant.id)) return variant
      const fields = { ...variant.fields }
      for (const field of FIELDS) fields[field] = mapBlocks(fields[field], block =>
        block.type === 'module' && block.moduleId === id ? [{ ...block, moduleRev: latest.rev }] : [block])
      return { ...variant, fields }
    })
    saveItem(state, changes, { ...item, variants }, 'Before module update')
  }
}
