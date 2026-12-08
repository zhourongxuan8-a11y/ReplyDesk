import {
  ReplyError, type Field, type Library, type Operation, type SiteContext, type Target, type Values,
} from './model.ts'
import type { LibraryMutation } from './library.ts'
import type { Backup } from './backup.ts'
import type { CommitSelection, PlanInput } from './plans.ts'
import type { Trigger } from './content/targets.ts'

export interface PreviewRef { item: string; itemRev: number; variant: string; variantRev: number; values: Values }
export interface BoundAction extends PreviewRef { target: string; tab?: number; mode: Operation }
export interface Scope { host: string; allowed: boolean; prefix: string; instructions: boolean; trigger: 'candidate' | 'space'; uiLanguage: 'zh-CN' | 'en' }
export interface ShortcutCandidate { id: string; name: string; title: string; brand: string }
export interface ShortcutInvocation { item: string; variant?: string }
export interface PanelSession { nonce: string; tab: number; host: string; invocation?: ShortcutInvocation }

export type ClientRequest =
  | { kind: 'library'; workspace?: string }
  | { kind: 'site'; tab?: number }
  | { kind: 'mutate'; id: string; generation: string; mutation: LibraryMutation }
  | { kind: 'draftGet'; generation: string; key: string }
  | { kind: 'draftSet'; generation: string; key: string; value: unknown; updatedAt: number }
  | { kind: 'plan'; input: PlanInput }
  | { kind: 'commit'; id: string; generation: string; selection: CommitSelection }
  | { kind: 'discardPlan'; id: string }
  | { kind: 'backup'; includeUsage: boolean }
  | { kind: 'protections' }
  | { kind: 'copyData'; preview: PreviewRef; field: Field }
  | { kind: 'copied'; id: string; ticket: string }
  | { kind: 'deliver'; id: string; action: BoundAction }
  | { kind: 'capture'; target: string; tab?: number }
  | { kind: 'chooseEditor'; tab?: number }
  | { kind: 'permission'; host: string; grant: boolean }
  | { kind: 'paletteAttach'; nonce: string }
  | { kind: 'paletteClose' }
  | { kind: 'hostHello' }
  | { kind: 'hostLookup'; name: string }
  | { kind: 'hostTrigger'; id: string; target: string; trigger: Trigger; shortcut: string; space: boolean }
  | { kind: 'hostClosed'; nonce: string }

export type HostCommand =
  | { hostCommand: 'probe' | 'choose' | 'stop' | 'reload' | 'closePalette' }
  | { hostCommand: 'showPalette'; nonce: string }
  | { hostCommand: 'capture'; target: string }
  | { hostCommand: 'write'; id: string; target: string; mode: Operation; output: string; trigger?: Trigger }

export interface LibraryView { library: Library; site: SiteContext }
export interface Protection { backup: Backup; id: string }
export interface HostEvidence { target: Target | null; route: string }
export type Reply<T> = { ok: true; payload: T } | { ok: false; code: string; detail?: string }

export async function rpc<T>(message: ClientRequest): Promise<T> {
  let result: Reply<T>
  try { result = await chrome.runtime.sendMessage(message) as Reply<T> } catch { throw new ReplyError('EXTENSION_UNAVAILABLE') }
  if (!result?.ok) throw new ReplyError(result?.code ?? 'EXTENSION_UNAVAILABLE', result?.detail)
  return result.payload
}
