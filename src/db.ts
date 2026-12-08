import { emptyLibrary, requireValue, type DraftRecord, type Library } from './model.ts'
import { expiredDraft } from './library.ts'

const ACTIVE = 'active'
type Store = 'library' | 'receipts' | 'drafts' | 'plans' | 'protections'
interface Receipt<T> { label: string; value: T }
let opening: Promise<IDBDatabase> | undefined

function request<T>(value: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    value.onsuccess = () => resolve(value.result)
    value.onerror = () => reject(value.error)
  })
}

function database() {
  if (opening) return opening
  const pending = indexedDB.open('replydesk', 1)
  pending.onupgradeneeded = () => {
    const db = pending.result
    db.createObjectStore('library').put(emptyLibrary(), ACTIVE)
    for (const name of ['receipts', 'drafts', 'plans', 'protections'] satisfies Store[]) db.createObjectStore(name)
  }
  opening = request(pending).then(db => {
    db.onversionchange = () => { db.close(); opening = undefined }
    return db
  }).catch(error => { opening = undefined; throw error })
  return opening
}

export async function transaction<T>(stores: Store[], mode: IDBTransactionMode, fn: (store: (name: Store) => IDBObjectStore) => Promise<T>): Promise<T> {
  const db = await database()
  const tx = db.transaction(stores, mode)
  const complete = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'))
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB error'))
  })
  complete.catch(() => {})
  try {
    const value = await fn(name => tx.objectStore(name))
    await complete
    return value
  } catch (error) {
    try { tx.abort() } catch { /* already closed */ }
    await complete.catch(() => {})
    throw error
  }
}

export async function readLibrary(): Promise<Library> {
  return transaction(['library'], 'readonly', async store => {
    const library = await request(store('library').get(ACTIVE)) as Library
    requireValue(library?.schemaVersion === 1, 'DATA_SCHEMA')
    return library
  })
}

export interface MutationIO {
  plan<T>(id: string): Promise<T | undefined>
  removePlan(id: string): IDBRequest<undefined>
  protect(id: string, backup: unknown): IDBRequest<IDBValidKey>
  clearDrafts(): IDBRequest<undefined>
}

export interface MutationResult<T> { value: T; generation: string; revision: number }

export async function writeLibrary<T>(
  id: string, generation: string | undefined, label: string,
  apply: (library: Library, io: MutationIO) => T | Promise<T>,
): Promise<MutationResult<T>> {
  return transaction(['library', 'receipts', 'plans', 'drafts', 'protections'], 'readwrite', async store => {
    const active = await request(store('library').get(ACTIVE)) as Library
    requireValue(active?.schemaVersion === 1, 'DATA_SCHEMA')
    const key = [generation ?? active.generation, id]
    const stored = await request(store('receipts').get(key)) as Receipt<MutationResult<T>> | undefined
    if (stored) {
      requireValue(stored.label === label, 'REQUEST_REUSED')
      return stored.value
    }
    requireValue(generation === undefined || generation === active.generation, 'LIBRARY_CHANGED')
    const io: MutationIO = {
      plan: planId => request(store('plans').get(planId)),
      removePlan: planId => store('plans').delete(planId),
      protect: (backupId, backup) => store('protections').put(backup, backupId),
      clearDrafts: () => store('drafts').clear(),
    }
    const value = await apply(active, io)
    const result = { value, generation: active.generation, revision: active.revision }
    store('library').put(active, ACTIVE)
    store('receipts').put({ label, value: result }, key)
    return result
  })
}

export async function savePlan(id: string, plan: unknown) {
  return transaction(['plans'], 'readwrite', async store => request(store('plans').put(plan, id)))
}

export async function removePlan(id: string) {
  return transaction(['plans'], 'readwrite', async store => request(store('plans').delete(id)))
}

export async function protections<T>(): Promise<T[]> {
  return transaction(['protections'], 'readonly', async store => request(store('protections').getAll()))
}

export async function getDraft(key: string, generation: string) {
  return transaction(['drafts'], 'readonly', async store => {
    const draft = await request(store('drafts').get(key)) as DraftRecord | undefined
    return draft?.generation === generation && !expiredDraft(draft.updatedAt) ? draft.value : undefined
  })
}

export async function setDraft(key: string, generation: string, value: unknown, updatedAt: number) {
  return transaction(['library', 'drafts'], 'readwrite', async store => {
    const active = await request(store('library').get(ACTIVE)) as Library
    requireValue(active.generation === generation, 'LIBRARY_CHANGED')
    const drafts = store('drafts')
    const previous = await request(drafts.get(key)) as DraftRecord | undefined
    if (previous?.generation === generation && previous.updatedAt > updatedAt) return
    const saved: DraftRecord = { key, generation, updatedAt, value }
    // A tombstone prevents a late edit from reviving a cleared draft.
    drafts.put(saved, key)
  })
}

export async function cleanTemporaryData() {
  return transaction(['drafts', 'plans'], 'readwrite', async store => {
    await Promise.all((['drafts', 'plans'] as const).map(async name => {
      const entries = store(name)
      const keys = await request(entries.getAllKeys())
      const records = await request(entries.getAll()) as { updatedAt?: number; createdAt?: number }[]
      records.forEach((record, index) => {
        const timestamp = record.updatedAt ?? record.createdAt
        if (timestamp !== undefined && Date.now() - timestamp > (name === 'plans' ? 60 * 60 * 1000 : 30 * 86_400_000)) {
          entries.delete(keys[index])
        }
      })
    }))
  })
}
