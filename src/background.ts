import {
  GENERAL, HOSTS, ReplyError, configFor, hostPattern, isDefaultHost, isHostName, platformFor, requireValue, uid,
  type Field, type Library, type Platform, type SiteContext, type Target,
} from './model.ts'
import { applyMutation, logOperation, recordUsage, updateHost } from './library.ts'
import { cleanTemporaryData, getDraft, protections, readLibrary, removePlan, savePlan, setDraft, transaction, writeLibrary } from './db.ts'
import { applyPlan, makePlan, type Planned } from './plans.ts'
import { createBackup, mergeBackup, readBackup, replaceBackup } from './backup.ts'
import { lookupShortcut } from './search.ts'
import { recommendedVariant, renderTemplate, variantPreference } from './template.ts'
import type { Trigger, WriteResult } from './content/targets.ts'
import type {
  BoundAction, ClientRequest, HostCommand, LibraryView, PanelSession, PreviewRef, Protection,
  Scope, ShortcutInvocation,
} from './protocol.ts'

interface BrowserDocument { tab: number; host: string; id?: string }
interface Session extends PanelSession {
  issued: number
  hostDocument?: string
  frame?: number
  document?: string
  expansion?: { target: string; trigger: Trigger; item: string }
}
interface CopyTicket { at: number; generation: string; item: string; variant: string; platform: Platform }
type Sender = chrome.runtime.MessageSender
const extension = 'chrome-extension://' + chrome.runtime.id
const sessionDuration = 20 * 60_000
const inFlight = new Map<string, Promise<WriteResult>>()

function tabHost(url?: string) {
  try {
    const parsed = new URL(url ?? '')
    return parsed.protocol === 'https:' ? parsed.hostname : ''
  } catch { return '' }
}

function admitted(library: Library, host: string) {
  return isHostName(host) && (isDefaultHost(host) || library.preferences.optionalHosts.includes(host))
}

async function actuallyAllowed(host: string) {
  return isHostName(host) && await chrome.permissions.contains({ origins: [hostPattern(host)] })
}

async function sessionValue<T>(key: string): Promise<T | undefined> {
  return (await chrome.storage.session.get(key))[key] as T | undefined
}

async function hostSend<T>(tab: number, message: HostCommand, documentId?: string): Promise<T | undefined> {
  try {
    return await chrome.tabs.sendMessage(tab, message, documentId ? { documentId } : { frameId: 0 }) as T
  } catch { return undefined }
}

async function activeTab() { return (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0] }

async function currentSite(library: Library, expectedTab?: number): Promise<SiteContext> {
  const current = await activeTab()
  if (expectedTab !== undefined) requireValue(current?.id === expectedTab, 'TARGET_STALE')
  const host = tabHost(current?.url)
  const preference = configFor(library.preferences, host)
  const allowed = admitted(library, host) && await actuallyAllowed(host)
  const tab = current?.id
  const enabled = preference.enabled && admitted(library, host)
  const target = allowed && enabled && tab !== undefined ? await hostSend<Target | null>(tab, { hostCommand: 'probe' }) ?? null : null
  return { tab, host, platform: platformFor(host), allowed, enabled, target, preference }
}

function broadcast(revision: number, changed: string[] = [], quiet = false) {
  if (!quiet) void chrome.runtime.sendMessage({ kind: 'libraryChanged', revision, changed }).catch(() => {})
}

function hostSettings(library: Library, host: string, allowed: boolean): Scope {
  const prefs = library.preferences
  return {
    host, allowed, prefix: prefs.prefix, uiLanguage: prefs.uiLanguage, trigger: prefs.trigger,
    instructions: prefs.instructions && configFor(prefs, host).instructions,
  }
}

let queue = Promise.resolve()
function scheduleSync() {
  queue = queue.then(syncSiteScripts, syncSiteScripts).catch(() => { /* browser permissions can change mid-registration */ })
  return queue
}

async function syncSiteScripts() {
  const library = await readLibrary()
  const known = [...new Set([...Object.keys(HOSTS), ...library.preferences.optionalHosts])].filter(isHostName)
  const states = await Promise.all(known.map(async host => ({
    host, id: 'rd-' + host.replace(/[^a-z0-9-]/g, '_'),
    on: configFor(library.preferences, host).enabled && await actuallyAllowed(host),
  })))
  const existing = await chrome.scripting.getRegisteredContentScripts()
  const enabled = new Set(states.filter(state => state.on).map(state => state.id))
  const remove = existing.filter(entry => entry.id.startsWith('rd-') && !enabled.has(entry.id)).map(entry => entry.id)
  if (remove.length) await chrome.scripting.unregisterContentScripts({ ids: remove })
  const registered = new Set(existing.map(entry => entry.id))
  const add = states.filter(state => state.on && !registered.has(state.id))
  for (const state of add) {
    await chrome.scripting.registerContentScripts([{
      id: state.id, matches: [hostPattern(state.host)], js: ['content.js'],
      allFrames: false, world: 'ISOLATED', runAt: 'document_idle', persistAcrossSessions: true,
    }]).catch(() => {})
  }
  const knownDocuments = await chrome.storage.session.get(null)
  const allTabs = await chrome.tabs.query({})
  await Promise.all(allTabs.map(async tab => {
    if (tab.id === undefined) return
    const document = knownDocuments['host:' + tab.id] as BrowserDocument | undefined
    const host = tabHost(tab.url) || document?.host
    const state = states.find(entry => entry.host === host)
    if (state?.on && tabHost(tab.url) === host) {
      if (!await hostSend(tab.id, { hostCommand: 'reload' })) {
        await chrome.scripting.executeScript({ files: ['content.js'], target: { tabId: tab.id }, world: 'ISOLATED' }).catch(() => {})
      }
    } else if (document) {
      await hostSend(tab.id, { hostCommand: 'stop' }, document.id)
      await chrome.storage.session.remove(['host:' + tab.id, 'palette:' + tab.id])
    }
  }))
  const expired = Object.entries(knownDocuments).filter(([key, value]) => {
    const time = value as { at?: number; issued?: number }
    return ((key.startsWith('copy:') || key.startsWith('write:')) && Date.now() - Number(time?.at) > sessionDuration) ||
      (key.startsWith('palette:') && Date.now() - Number(time?.issued) > sessionDuration)
  }).map(([key]) => key)
  if (expired.length) await chrome.storage.session.remove(expired)
}

chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {})
  void cleanTemporaryData().catch(() => {})
  void scheduleSync()
})
chrome.runtime.onStartup.addListener(() => { void scheduleSync(); void cleanTemporaryData().catch(() => {}) })
chrome.permissions.onAdded.addListener(() => { void scheduleSync() })
chrome.permissions.onRemoved.addListener(() => { void scheduleSync(); broadcast(0) })
chrome.tabs.onRemoved.addListener(tab => { void chrome.storage.session.remove(['host:' + tab, 'palette:' + tab]) })

async function openPalette(tab: number, host: string, invocation?: ShortcutInvocation, expansion?: Session['expansion']) {
  const hostDocument = await sessionValue<BrowserDocument>('host:' + tab)
  if (!hostDocument || hostDocument.host !== host || !await actuallyAllowed(host)) return false
  await hostSend(tab, { hostCommand: 'closePalette' }, hostDocument.id)
  const key = 'palette:' + tab
  const session: Session = { tab, host, nonce: uid(), issued: Date.now(), hostDocument: hostDocument.id, invocation, expansion }
  await chrome.storage.session.set({ [key]: session })
  if (await hostSend<boolean>(tab, { hostCommand: 'showPalette', nonce: session.nonce }, hostDocument.id)) return true
  await chrome.storage.session.remove(key)
  return false
}

chrome.commands.onCommand.addListener((command, tab) => {
  if (command !== 'open-replydesk') return
  if (tab?.id === undefined) return
  const id = tab.id
  const host = tabHost(tab.url)
  const maybeKnown = !!host
  const fallback = () => chrome.sidePanel.open({ tabId: id }).then(() => chrome.action.setBadgeText({ tabId: id, text: '' })).catch(() => {
    void chrome.action.setTitle({ tabId: id, title: 'ReplyDesk · Click to open the side panel' })
    void chrome.action.setBadgeText({ tabId: id, text: '•' })
  })
  if (!maybeKnown) { void fallback(); return }
  void readLibrary().then(async library => {
    if (admitted(library, host) && configFor(library.preferences, host).enabled && await openPalette(id, host)) return
    await fallback()
  }).catch(fallback)
})

function trustedPage(sender: Sender) {
  return sender.id === chrome.runtime.id && (sender.url === extension + '/sidepanel.html' || sender.url === extension + '/manage.html') && !sender.frameId
}
function palettePage(sender: Sender) {
  return sender.id === chrome.runtime.id && sender.url === extension + '/palette.html' && typeof sender.frameId === 'number' && sender.frameId > 0 && sender.tab?.id !== undefined
}

async function verifyPalette(sender: Sender, nonce?: string) {
  requireValue(palettePage(sender), 'PALETTE_DENIED')
  const tab = sender.tab!.id!
  const session = await sessionValue<Session>('palette:' + tab)
  requireValue(session && Date.now() - session.issued < sessionDuration && session.host === tabHost(sender.tab!.url), 'PALETTE_DENIED')
  const document = await sessionValue<BrowserDocument>('host:' + tab)
  requireValue(document?.id === session.hostDocument && await actuallyAllowed(session.host), 'PALETTE_DENIED')
  if (nonce) {
    requireValue(nonce === session.nonce && session.frame === undefined, 'PALETTE_DENIED')
    session.frame = sender.frameId
    session.document = sender.documentId
    await chrome.storage.session.set({ ['palette:' + tab]: session })
  } else requireValue(session.frame === sender.frameId && session.document === sender.documentId, 'PALETTE_DENIED')
  return session
}

function previewOutput(library: Library, preview: PreviewRef, field: Field) {
  const item = library.items.find(value => value.id === preview.item)
  const variant = item?.variants.find(value => value.id === preview.variant)
  requireValue(item && variant && item.rev === preview.itemRev && variant.rev === preview.variantRev, 'VERSION_CHANGED')
  const result = renderTemplate(item, variant, preview.values, library.modules)
  requireValue(result.outputReady && result.fields[field]?.trim(), 'TEMPLATE_NOT_READY')
  return { text: result.fields[field], item, variant }
}

function writeOnce(id: string, apply: () => Promise<WriteResult>) {
  const existing = inFlight.get(id)
  if (existing) return existing
  const promise = (async () => {
    const key = 'write:' + id
    const old = await sessionValue<{ at: number; result?: WriteResult }>(key)
    if (old) return old.result ?? { status: 'unknown', code: 'WRITE_UNKNOWN' }
    await chrome.storage.session.set({ [key]: { at: Date.now() } })
    const result = await apply()
    await chrome.storage.session.set({ [key]: { at: Date.now(), result } })
    return result
  })()
  inFlight.set(id, promise)
  void promise.finally(() => { inFlight.delete(id) }).catch(() => {})
  return promise
}

async function deliver(library: Library, site: SiteContext, id: string, action: BoundAction, session?: Session): Promise<WriteResult> {
  const expansion = session?.expansion
  const mode = expansion ? 'expand' : action.mode
  requireValue(mode === 'insert' || mode === 'replace' || (mode === 'expand' && expansion), 'INVALID_ACTION')
  requireValue(site.allowed && site.enabled && site.tab !== undefined, 'PERMISSION_REQUIRED')
  requireValue(site.target?.id === action.target && site.target.insert && (mode !== 'replace' || site.target.replace), 'TARGET_STALE')
  if (expansion) requireValue(expansion.target === action.target && expansion.item === action.item, 'TARGET_STALE')
  const { text, item, variant } = previewOutput(library, action, 'body')
  const tab = site.tab
  const document = await sessionValue<BrowserDocument>('host:' + tab)
  return writeOnce(id, async () => {
    const result = await hostSend<WriteResult>(tab, { hostCommand: 'write', id, target: action.target, mode, output: text, trigger: expansion?.trigger }, document?.id)
    if (result?.status === 'written') {
      const saved = await writeLibrary(id, library.generation, 'usage', state => recordUsage(state, id, item.id, variant.id, site.platform, mode)).catch(() => undefined)
      if (saved) broadcast(saved.revision)
    }
    return result ?? { status: 'unknown', code: 'WRITE_UNKNOWN' }
  })
}

async function fromHost(message: ClientRequest, sender: Sender) {
  requireValue(sender.id === chrome.runtime.id && sender.frameId === 0 && sender.tab?.id !== undefined, 'HOST_DENIED')
  const tab = sender.tab.id
  const host = tabHost(sender.url)
  const library = await readLibrary()
  const preference = configFor(library.preferences, host)
  const allowed = admitted(library, host) && preference.enabled && await actuallyAllowed(host)
  if (message.kind === 'hostHello') {
    if (allowed) await chrome.storage.session.set({ ['host:' + tab]: { tab, host, id: sender.documentId } satisfies BrowserDocument })
    return hostSettings(library, host, allowed)
  }
  const document = await sessionValue<BrowserDocument>('host:' + tab)
  requireValue(allowed && document?.id === sender.documentId && document?.host === host, 'HOST_DENIED')
  if (message.kind === 'hostClosed') {
    const session = await sessionValue<Session>('palette:' + tab)
    if (session?.nonce === message.nonce) await chrome.storage.session.remove('palette:' + tab)
    return true
  }
  const scope = hostSettings(library, host, allowed)
  requireValue(scope.instructions, 'SHORTCUT_DISABLED')
  const workspace = library.workspaces.find(value => value.id === preference.workspace)?.id ?? library.preferences.workspace
  if (message.kind === 'hostLookup') {
    const shortcut = lookupShortcut(library.shortcuts, workspace, message.name)
    const item = library.items.find(value => value.id === shortcut?.item)
    if (!shortcut || !item) return null
    return { id: shortcut.id, name: shortcut.name, title: item.title, brand: library.workspaces.find(value => value.id === item.workspace)?.name ?? 'General' }
  }
  requireValue(message.kind === 'hostTrigger', 'HOST_DENIED')
  const trigger = message.trigger
  const token = scope.prefix + trigger?.name
  requireValue(typeof trigger?.text === 'string' && (message.space
    ? trigger.text.slice(0, -1) === token && /[ \u00a0]/u.test(trigger.text.at(-1) ?? '')
    : trigger.text === token) &&
    (!message.space || scope.trigger === 'space'), 'TARGET_STALE')
  const shortcut = lookupShortcut(library.shortcuts, workspace, trigger.name)
  const item = library.items.find(value => value.id === shortcut?.item)
  requireValue(shortcut?.id === message.shortcut && item, 'SHORTCUT_CHANGED')
  const site = await currentSite(library, tab)
  requireValue(site.target?.id === message.target && site.target.insert, 'TARGET_STALE')
  const settings = variantPreference(library, item, preference)
  const variant = recommendedVariant(item, site.platform, settings.language, settings.tone, preference.recommend, library.recent)
  if (item.kind === 'template' || !variant) {
    const opened = await openPalette(tab, host, { item: item.id, variant: variant?.id }, { item: item.id, target: message.target, trigger })
    requireValue(opened, 'PALETTE_DENIED')
    return { status: 'form' }
  }
  return deliver(library, site, message.id, {
    item: item.id, itemRev: item.rev, variant: variant.id, variantRev: variant.rev, values: {}, target: message.target, mode: 'expand', tab,
  }, { tab, host, nonce: '', issued: 0, expansion: { item: item.id, target: message.target, trigger } })
}

const permittedPalette = new Set([
  'library', 'site', 'draftGet', 'draftSet', 'copyData', 'copied', 'deliver', 'paletteClose',
])

async function fromClient(message: ClientRequest, sender: Sender) {
  if (message.kind === 'paletteAttach') {
    const session = await verifyPalette(sender, message.nonce)
    return session.invocation ?? null
  }
  const admin = trustedPage(sender)
  requireValue(admin || permittedPalette.has(message.kind), 'EXTENSION_DENIED')
  const session = admin ? undefined : await verifyPalette(sender)
  const library = await readLibrary()
  if (session) requireValue(configFor(library.preferences, session.host).enabled, 'PERMISSION_REQUIRED')
  switch (message.kind) {
    case 'library': {
      const site = await currentSite(library, session?.tab)
      const view: LibraryView = {
        library: session ? { ...library, usage: [], recent: [], operations: [], trash: [] } : library,
        site,
      }
      return view
    }
    case 'site': return currentSite(library, session?.tab ?? message.tab)
    case 'mutate': {
      const result = await writeLibrary(message.id, message.generation, 'mutate:' + message.mutation.kind, state => applyMutation(state, message.mutation, message.id))
      if (message.mutation.kind === 'settings') void scheduleSync()
      broadcast(result.revision, result.value.changed, ['view', 'searchHistory'].includes(message.mutation.kind))
      return result
    }
    case 'draftGet':
    case 'draftSet': {
      requireValue(/^(?:form|edit|module):[\w:/.-]{1,320}$/u.test(message.key) && (!session || message.key.startsWith('form:')), 'DRAFT_KEY')
      if (message.kind === 'draftGet') return getDraft(message.key, message.generation)
      await setDraft(message.key, message.generation, message.value, message.updatedAt)
      return true
    }
    case 'plan': {
      const input = message.input.kind === 'restore' ? { ...message.input, backup: await readBackup(message.input.backup) } : message.input
      const plan = makePlan(library, input)
      await savePlan(plan.id, plan)
      return plan.preview
    }
    case 'discardPlan': await removePlan(message.id); return true
    case 'commit': {
      // The checksum is computed before opening the IndexedDB write transaction.
      const candidate = await createProtectionIfNeeded(library, message.selection.id)
      const result = await writeLibrary(message.id, message.generation, 'commit:' + message.selection.id, async (state, io) => {
        const plan = await io.plan<Planned>(message.selection.id)
        requireValue(plan && plan.generation === state.generation && plan.revision === state.revision && Date.now() - plan.createdAt < 3600_000, 'PLAN_STALE')
        if (plan.kind === 'restore') {
          if (plan.mode === 'replace') {
            requireValue(candidate?.revision === state.revision && candidate?.generation === state.generation, 'PLAN_STALE')
            io.protect(candidate.id, { backup: candidate.backup, id: candidate.id } satisfies Protection)
            replaceBackup(state, plan.backup)
            io.clearDrafts()
          } else mergeBackup(state, plan.backup, message.selection.merge ?? {})
          io.removePlan(plan.id)
          return { count: plan.backup.counts.items }
        }
        const changes = applyPlan(state, plan, message.selection, message.id)
        logOperation(state, changes, message.id, plan.kind === 'import' ? 'Import' : plan.kind === 'module' ? 'Module update' : 'Batch update')
        io.removePlan(plan.id)
        return { count: changes.filter(change => change.table === 'items').length }
      })
      broadcast(result.revision)
      void scheduleSync()
      return result
    }
    case 'backup': {
      const backup = await createBackup(library, message.includeUsage)
      await writeLibrary(uid(), library.generation, 'backup', state => { state.preferences.lastBackup = backup.createdAt })
      broadcast(library.revision)
      return backup
    }
    case 'protections': return protections<Protection>()
    case 'copyData': {
      const { text, item, variant } = previewOutput(library, message.preview, message.field)
      const site = await currentSite(library, session?.tab)
      const ticket = uid()
      const data: CopyTicket = { at: Date.now(), generation: library.generation, item: item.id, variant: variant.id, platform: site.platform }
      await chrome.storage.session.set({ ['copy:' + ticket]: data })
      return { text, ticket }
    }
    case 'copied': {
      const ticket = await sessionValue<CopyTicket>('copy:' + message.ticket)
      if (!ticket || Date.now() - ticket.at > sessionDuration) return false
      const result = await writeLibrary(message.id, ticket.generation, 'usage', state => recordUsage(state, message.id, ticket.item, ticket.variant, ticket.platform, 'copy'))
      void chrome.storage.session.remove('copy:' + message.ticket)
      broadcast(result.revision)
      return result.value
    }
    case 'deliver': return deliver(library, await currentSite(library, session?.tab ?? message.action.tab), message.id, message.action, session)
    case 'capture': {
      const site = await currentSite(library, message.tab)
      requireValue(site.allowed && site.enabled && site.tab !== undefined && site.target?.id === message.target && site.target.capture, 'SELECT_TEXT')
      const selected = await hostSend<string>(site.tab, { hostCommand: 'capture', target: message.target })
      requireValue(selected?.length && selected.length <= 64 * 1024, 'SELECT_TEXT')
      return selected
    }
    case 'chooseEditor': {
      const site = await currentSite(library, message.tab)
      requireValue(site.allowed && site.enabled && site.tab !== undefined && site.target?.requiresChoice, 'TARGET_STALE')
      return hostSend(site.tab, { hostCommand: 'choose' })
    }
    case 'permission': {
      requireValue(isHostName(message.host) && !isDefaultHost(message.host), 'HOST_INVALID')
      if (message.grant) requireValue(await actuallyAllowed(message.host), 'PERMISSION_REQUIRED')
      else await chrome.permissions.remove({ origins: [hostPattern(message.host)] })
      const result = await writeLibrary(uid(), library.generation, 'permission', state => updateHost(state, message.host, message.grant))
      await scheduleSync()
      broadcast(result.revision)
      return result.value
    }
    case 'paletteClose':
      requireValue(session, 'PALETTE_DENIED')
      await chrome.storage.session.remove('palette:' + session.tab)
      await hostSend(session.tab, { hostCommand: 'closePalette' }, session.hostDocument)
      return true
    default: throw new ReplyError('EXTENSION_DENIED')
  }
}

async function createProtectionIfNeeded(library: Library, planId: string) {
  // A plan's kind is inspected outside the write transaction so routine batch commits need no checksum.
  const plan = await readStoredPlan(planId)
  if (plan?.kind !== 'restore' || plan.mode !== 'replace') return undefined
  const backup = await readBackup(await createBackup(library, true))
  return { backup, id: uid(), generation: library.generation, revision: library.revision }
}

function readStoredPlan(id: string): Promise<Planned | undefined> {
  return transaction(['plans'], 'readonly', async store => new Promise((resolve, reject) => {
    const lookup = store('plans').get(id)
    lookup.onsuccess = () => resolve(lookup.result)
    lookup.onerror = () => reject(lookup.error)
  }))
}

chrome.runtime.onMessage.addListener((message: ClientRequest, sender, reply) => {
  if (!message || typeof message.kind !== 'string' || sender.id !== chrome.runtime.id) return
  const operation = message.kind.startsWith('host') ? fromHost(message, sender) : fromClient(message, sender)
  void operation.then(payload => reply({ ok: true, payload }), error => {
    const known = error instanceof ReplyError
    reply({ ok: false, code: known ? error.code : 'OPERATION_FAILED', detail: known && trustedPage(sender) ? error.detail : undefined })
  })
  return true
})
