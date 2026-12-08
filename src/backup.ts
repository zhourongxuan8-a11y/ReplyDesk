import {
  ACTIONS, FIELDS, GENERAL, LANGUAGES, PLATFORMS, emptyLibrary, nf, requireValue, uid,
  type Change, type Collection, type Entity, type Folder, type Item, type Library, type ReplyModule, type Shortcut, type Workspace,
} from './model.ts'
import { ensureFolder, ensureWorkspace, prunePreferences } from './library.ts'
import { assertShortcut, validPrefix } from './search.ts'
import { mapBlocks, validateItem, validateModule } from './template.ts'

type Payload = Omit<Library, 'generation' | 'revision'>
export interface Backup {
  format: 'ReplyDesk'
  version: 1
  createdAt: number
  sha256: string
  counts: { workspaces: number; items: number; templates: number; modules: number }
  payload: Payload
}
export type MergeChoice = 'skip' | 'copy'
const tables: Collection[] = ['workspaces', 'folders', 'items', 'modules', 'shortcuts']

async function digest(value: Payload) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)))
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}

export async function createBackup(library: Library, includeUsage = false): Promise<Backup> {
  const { generation: _generation, revision: _revision, ...payload } = structuredClone(library)
  payload.preferences.optionalHosts = []
  if (!includeUsage) { payload.recent = []; payload.usage = [] }
  return {
    format: 'ReplyDesk', version: 1, createdAt: Date.now(), sha256: await digest(payload),
    counts: { workspaces: payload.workspaces.length, items: payload.items.length, templates: payload.items.filter(item => item.kind === 'template').length, modules: payload.modules.length },
    payload,
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
function entries(value: unknown, max = 100_000): asserts value is Record<string, unknown>[] {
  requireValue(Array.isArray(value) && value.length <= max && value.every(record), 'BACKUP_ENTITY')
}
function correctId(value: unknown) {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value) && !['__proto__', 'constructor', 'prototype'].includes(value)
}
function validateEntity(entry: Record<string, unknown>, table: Collection) {
  requireValue(correctId(entry.id) && Number.isInteger(entry.rev) && Number(entry.rev) >= 0, 'BACKUP_ENTITY')
  if (table === 'workspaces') requireValue(typeof entry.name === 'string' && entry.name.trim() && LANGUAGES.includes(entry.language as never), 'BACKUP_ENTITY')
  else requireValue(correctId(entry.workspace), 'BACKUP_ENTITY')
  if (table === 'folders') requireValue(typeof entry.name === 'string' && entry.name.trim() && (entry.parent === null || correctId(entry.parent)) && Number.isFinite(entry.order), 'BACKUP_ENTITY')
  if (table === 'items') {
    requireValue(typeof entry.title === 'string' && typeof entry.reference === 'string' && typeof entry.favorite === 'boolean' &&
      (entry.pin === null || Number.isFinite(entry.pin)) && (entry.folder === null || correctId(entry.folder)) &&
      Array.isArray(entry.tags) && entry.tags.every(tag => typeof tag === 'string'), 'BACKUP_ENTITY')
    entries(entry.variants, 60)
    for (const variant of entry.variants) {
      requireValue(correctId(variant.id) && Number.isInteger(variant.rev), 'BACKUP_ENTITY')
      entries(variant.history)
      for (const snapshot of variant.history) {
        requireValue(correctId(snapshot.id) && record(snapshot.fields) && Array.isArray(snapshot.variables), 'BACKUP_ENTITY')
        for (const field of FIELDS) requireValue(Array.isArray(snapshot.fields[field]), 'BACKUP_ENTITY')
      }
    }
  }
  if (table === 'modules') entries(entry.versions)
  if (table === 'shortcuts') requireValue(correctId(entry.item) && typeof entry.name === 'string' && typeof entry.enabled === 'boolean' &&
    Array.isArray(entry.aliases) && entry.aliases.every(alias => typeof alias === 'string') && Number.isFinite(entry.order), 'BACKUP_ENTITY')
}

export function validatePayload(payload: unknown): asserts payload is Payload {
  requireValue(record(payload) && payload.schemaVersion === 1 && record(payload.preferences), 'DATA_SCHEMA')
  const ids = new Set<string>()
  for (const table of tables) {
    const records = payload[table]
    entries(records)
    for (const entry of records) {
      validateEntity(entry, table)
      requireValue(!ids.has(entry.id as string), 'BACKUP_DUPLICATE')
      ids.add(entry.id as string)
    }
  }
  const lib = payload as unknown as Library
  const names = lib.workspaces.map(workspace => nf(workspace.name))
  requireValue(lib.workspaces.some(workspace => workspace.id === GENERAL && workspace.name === 'General') && new Set(names).size === names.length, 'BACKUP_ENTITY')
  for (const folder of lib.folders) {
    ensureWorkspace(lib, folder.workspace)
    ensureFolder(lib, folder.workspace, folder.parent, folder.id)
  }
  for (const module of lib.modules) { ensureWorkspace(lib, module.workspace); validateModule(module, lib.modules) }
  for (const item of lib.items) { ensureWorkspace(lib, item.workspace); ensureFolder(lib, item.workspace, item.folder); validateItem(item, lib.modules) }
  const itemBrand = new Map(lib.items.map(item => [item.id, item.workspace]))
  for (const shortcut of lib.shortcuts) {
    requireValue(itemBrand.get(shortcut.item) === shortcut.workspace, 'BACKUP_ENTITY')
    assertShortcut(shortcut, lib.shortcuts)
  }
  entries(payload.recent, 100)
  entries(payload.usage)
  for (const event of lib.recent) requireValue(correctId(event.id) && correctId(event.item) && correctId(event.variant) &&
    Number.isFinite(event.at) && ACTIONS.includes(event.action) && PLATFORMS.includes(event.platform), 'BACKUP_ENTITY')
  for (const bucket of lib.usage) requireValue(typeof bucket.day === 'string' && /^\d{4}-\d\d-\d\d$/.test(bucket.day) && correctId(bucket.item) &&
    correctId(bucket.workspace) && Number.isInteger(bucket.count) && bucket.count >= 0 && PLATFORMS.includes(bucket.platform), 'BACKUP_ENTITY')
  for (const group of [payload.operations, payload.trash]) {
    entries(group)
    for (const operation of group) {
      requireValue(correctId(operation.id) && typeof operation.label === 'string' && Number.isFinite(operation.at), 'BACKUP_ENTITY')
      entries(operation.changes)
      for (const change of operation.changes) {
        requireValue(tables.includes(change.table as Collection) && correctId(change.id), 'BACKUP_ENTITY')
        for (const entity of [change.before, change.after]) {
          if (entity === null) continue
          requireValue(record(entity) && entity.id === change.id, 'BACKUP_ENTITY')
          validateEntity(entity, change.table as Collection)
        }
      }
    }
  }
  const prefs = prunePreferences(lib.preferences)
  requireValue(['zh-CN', 'en'].includes(prefs.uiLanguage) && ['system', 'light', 'dark'].includes(prefs.theme) &&
    ['auto', 'compact', 'card'].includes(prefs.density) && ['candidate', 'space'].includes(prefs.trigger) &&
    Array.isArray(prefs.searchHistory) && Array.isArray(prefs.home) && prefs.home.every(entry =>
      record(entry) && ['quick', 'recent', 'pinned', 'stats'].includes(String(entry.kind)) && typeof entry.enabled === 'boolean' && Number.isInteger(entry.limit)) &&
    typeof prefs.prefix === 'string' && validPrefix(prefs.prefix), 'BACKUP_SETTINGS')
}

export async function readBackup(raw: unknown): Promise<Backup> {
  requireValue(record(raw) && raw.format === 'ReplyDesk' && raw.version === 1 && Number.isFinite(raw.createdAt), 'BACKUP_VERSION')
  requireValue(record(raw.payload), 'BACKUP_ENTITY')
  requireValue(await digest(raw.payload as unknown as Payload) === raw.sha256, 'BACKUP_CHECKSUM')
  validatePayload(raw.payload)
  return {
    format: 'ReplyDesk', version: 1, createdAt: raw.createdAt as number, sha256: raw.sha256 as string,
    counts: { workspaces: raw.payload.workspaces.length, items: raw.payload.items.length, templates: raw.payload.items.filter(item => item.kind === 'template').length, modules: raw.payload.modules.length },
    payload: raw.payload,
  }
}

export function workspaceConflicts(state: Library, backup: Backup) {
  const current = new Map(state.workspaces.map(workspace => [workspace.id, workspace.name]))
  const names = new Set(state.workspaces.map(workspace => nf(workspace.name)))
  return backup.payload.workspaces.filter(workspace => current.has(workspace.id) || names.has(nf(workspace.name))).map(workspace => ({
    id: workspace.id, name: workspace.name, count: backup.payload.items.filter(item => item.workspace === workspace.id).length,
  }))
}

export function replaceBackup(state: Library, backup: Backup) {
  const next = { ...emptyLibrary(), ...structuredClone(backup.payload) }
  next.preferences = prunePreferences(next.preferences)
  if (!next.workspaces.some(workspace => workspace.id === next.preferences.workspace)) next.preferences.workspace = GENERAL
  next.preferences.lastBackup = Date.now()
  Object.assign(state, next)
}

function remapBlocks(blocks: Item['variants'][number]['fields']['body'], remap: (id: string) => string) {
  return mapBlocks(blocks, block => block.type === 'module' ? [{ ...block, moduleId: remap(block.moduleId) }] : [block])
}

export function remapItem(item: Item, remap: (id: string) => string, workspace: string, folder: string | null, copyHistory: boolean): Item {
  return {
    ...item, id: remap(item.id), workspace, folder,
    variants: item.variants.map(variant => {
      const fields = { ...variant.fields }
      for (const field of FIELDS) fields[field] = remapBlocks(fields[field], remap)
      return {
        ...variant, id: remap(variant.id), fields,
        history: copyHistory ? variant.history.map(snapshot => ({
          ...snapshot, fields: { body: remapBlocks(snapshot.fields.body, remap), subject: remapBlocks(snapshot.fields.subject, remap), signature: remapBlocks(snapshot.fields.signature, remap) },
        })) : [],
      }
    }),
  }
}

export function remapModule(module: ReplyModule, remap: (id: string) => string, workspace: string): ReplyModule {
  return { ...module, id: remap(module.id), workspace, versions: module.versions.map(version => ({ ...version, blocks: remapBlocks(version.blocks, remap) })) }
}

export function mergeBackup(state: Library, backup: Backup, choices: Record<string, MergeChoice>) {
  const source = backup.payload
  const conflicts = new Set(workspaceConflicts(state, backup).map(workspace => workspace.id))
  const workspaceIds = new Map<string, string>()
  const names = new Set(state.workspaces.map(workspace => nf(workspace.name)))
  for (const workspace of source.workspaces) {
    if (conflicts.has(workspace.id)) {
      requireValue(Object.hasOwn(choices, workspace.id) && ['copy', 'skip'].includes(choices[workspace.id]), 'BACKUP_CHOICE')
      if (choices[workspace.id] === 'skip') continue
    }
    const id = uid()
    let name = workspace.name
    for (let count = 1; names.has(nf(name)); count++) name = workspace.name + ' (' + count + ')'
    workspaceIds.set(workspace.id, id)
    names.add(nf(name))
    state.workspaces.push({ ...workspace, id, name })
  }
  const ids = new Map(workspaceIds)
  function remap(id: string) {
    let value = ids.get(id)
    if (!value) { value = uid(); ids.set(id, value) }
    return value
  }
  function translate(entry: Entity, table: Collection): Entity | null {
    if (table === 'workspaces') {
      const workspace = entry as Workspace
      const id = workspaceIds.get(workspace.id)
      return state.workspaces.find(value => value.id === id) ?? null
    }
    const workspace = workspaceIds.get((entry as Item).workspace)
    if (!workspace) return null
    if (table === 'folders') {
      const folder = entry as Folder
      return { ...folder, id: remap(folder.id), workspace, parent: folder.parent ? remap(folder.parent) : null }
    }
    if (table === 'items') {
      const item = entry as Item
      return remapItem(item, remap, workspace, item.folder ? remap(item.folder) : null, true)
    }
    if (table === 'modules') return remapModule(entry as ReplyModule, remap, workspace)
    const shortcut = entry as Shortcut
    return { ...shortcut, id: remap(shortcut.id), workspace, item: remap(shortcut.item) }
  }
  function changes(values: Change[]) {
    return values.flatMap(change => {
      const before = change.before && translate(change.before, change.table)
      const after = change.after && translate(change.after, change.table)
      if (!before && !after) return []
      return [{ ...change, id: (before ?? after)!.id, before, after }]
    })
  }
  for (const table of tables.filter(value => value !== 'workspaces')) {
    for (const entity of source[table]) {
      const translated = translate(entity, table)
      if (translated) (state[table] as Entity[]).push(translated)
    }
  }
  for (const entry of source.trash) {
    const translated = changes(entry.changes)
    if (translated.length) state.trash.push({ ...entry, changes: translated, id: remap(entry.id) })
  }
  for (const entry of source.operations) {
    const translated = changes(entry.changes)
    if (translated.length && translated.length === entry.changes.length) state.operations.push({ ...entry, changes: translated, id: remap(entry.id) })
  }
  state.recent = [...state.recent, ...source.recent.filter(entry => workspaceIds.has(entry.workspace)).map(entry => ({
    ...entry, id: remap(entry.id), item: remap(entry.item), variant: remap(entry.variant), workspace: remap(entry.workspace),
  }))].sort((a, b) => b.at - a.at).slice(0, 100)
  state.usage.push(...source.usage.filter(entry => workspaceIds.has(entry.workspace)).map(entry => ({ ...entry, item: remap(entry.item), workspace: remap(entry.workspace) })))
  state.revision++
  validatePayload(state)
}
