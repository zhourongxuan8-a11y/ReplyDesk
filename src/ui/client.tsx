import { cloneElement, createContext, isValidElement, useContext, useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from 'react'
import {
  LANGUAGES, PLATFORMS, TONES, ReplyError, platformFor, uid,
  type Field, type Item, type Language, type Library, type SiteContext, type Values, type Variant,
} from '../model.ts'
import type { LibraryMutation } from '../library.ts'
import { rpc, type BoundAction, type LibraryView, type PreviewRef } from '../protocol.ts'
import type { WriteResult } from '../content/targets.ts'

export type T = (zh: string, en: string) => string
export type Notice = { text: string; error?: boolean }
export interface AppContext {
  library: Library; site: SiteContext; workspace: string; t: T; palette: boolean
  notice: (text: string, error?: boolean) => void
  fail: (error: unknown) => void
  refresh: () => Promise<void>
  mutate: (value: LibraryMutation) => Promise<boolean>
  edit: (item?: Item, advanced?: boolean) => void
  copy: (item: Item, variant: Variant, values?: Values, field?: Field) => Promise<boolean>
  deliver: (item: Item, variant: Variant, mode: 'insert' | 'replace', values?: Values, bound?: SiteContext) => Promise<boolean>
}

export const DataContext = createContext<AppContext | null>(null)
export function useData() {
  const context = useContext(DataContext)
  if (!context) throw new Error('ReplyDesk UI is not mounted')
  return context
}

const errors: Record<string, [string, string]> = {
  OPERATION_FAILED: ['操作未完成。请保留当前预览并重试。', 'The action did not complete. Keep your preview and try again.'],
  EXTENSION_UNAVAILABLE: ['请重新打开 ReplyDesk。', 'Open ReplyDesk again.'],
  TITLE_REQUIRED: ['请填写标题。', 'Enter a title.'],
  BODY_REQUIRED: ['请填写正文。', 'Enter the reply body.'],
  FOLDER_NAME: ['请填写文件夹名称。', 'Enter a folder name.'],
  FOLDER_CYCLE: ['请选择其它父级文件夹。', 'Choose a different parent folder.'],
  FOLDER_DISPOSITION: ['请选择如何处理文件夹的内容。', 'Choose what to do with the folder contents.'],
  FOLDER_MISSING: ['原文件夹已移动。请选择当前目录。', 'The folder has moved. Choose a current folder.'],
  WORKSPACE_NAME: ['请填写品牌名称。', 'Enter a brand name.'],
  WORKSPACE_EXISTS: ['这个品牌名已经存在。', 'This brand name is already in use.'],
  WORKSPACE_MISSING: ['请先选择有效的工作区。', 'Choose an available workspace.'],
  WORKSPACE_PROTECTED: ['General 是通用工作区。请选择其它品牌。', 'General is the shared workspace. Choose another brand.'],
  CONFLICT: ['内容已被修改。刷新后重新核对。', 'The content changed. Refresh and review it again.'],
  LIBRARY_CHANGED: ['话术库已恢复或切换。请重新打开当前操作。', 'The library changed. Reopen this action.'],
  VERSION_CHANGED: ['话术版本已修改。请重新预览。', 'The reply version changed. Preview it again.'],
  PLAN_STALE: ['话术库已变化。请重新生成预览。', 'Your library changed. Generate a new preview.'],
  PLAN_INVALID: ['请重新核对预览中的选项。', 'Review the selections in your preview.'],
  UNDO_CONFLICT: ['相关内容之后有改动。请从版本历史核对。', 'Related content has changed. Review the version history.'],
  INVALID_VALUE: ['请输入有效的值。', 'Enter a valid value.'],
  NUMBER_RANGE: ['数字超出设定范围。', 'The number is outside the allowed range.'],
  NUMBER_PRECISION: ['请检查小数位数。', 'Check the number of decimal places.'],
  FIELD_REQUIRED: ['请填写此项。', 'Fill in this field.'],
  VARIANT_CONFLICT: ['语言、平台与语气的组合已存在。', 'This language, platform and tone combination already exists.'],
  VARIANT_REQUIRED: ['请保留至少一个版本。', 'Keep at least one version.'],
  VARIABLE_SHAPE: ['请检查变量名、标签和类型。', 'Review the variable key, label, and type.'],
  VARIABLE_MIGRATION: ['共享变量已变化。请在工作室核对字段类型再恢复。', 'Shared variables changed. Review their types in Studio before restoring.'],
  MISSING_VARIABLE: ['规则或正文引用了缺失变量。', 'A rule or text block refers to a missing variable.'],
  HIDDEN_VARIABLE: ['当前输出引用了隐藏字段。请调整条件。', 'This branch references a hidden field. Adjust its condition.'],
  VISIBLE_CYCLE: ['字段显隐互相依赖。请调整规则。', 'Field visibility rules depend on one another. Adjust the rules.'],
  RULE_LIMIT: ['检查空分组、4 层逻辑与 100 条条件的上限。', 'Check for empty groups and the limits of four levels and 100 tests.'],
  RULE_COMPARATOR: ['请选择与变量类型匹配的条件。', 'Choose a comparison that matches the variable type.'],
  RULE_VALUE: ['请填写条件的比较值。', 'Enter a value for the comparison.'],
  BRANCH_LIMIT: ['每组最多 10 条分支，内容最多 4 层。', 'Use up to ten branches per group and four levels of content.'],
  OPTIONS_REQUIRED: ['请为选择变量添加独立选项。', 'Add distinct options for the choice field.'],
  MODULE_MISSING: ['模块缺失或属于其它品牌。', 'The module is missing or belongs to another brand.'],
  MODULE_REQUIRED: ['请填写模块名称并保存正文。', 'Name the module and save its text.'],
  MODULE_CYCLE: ['模块互相引用或超过 4 层。', 'The modules form a cycle or exceed four levels.'],
  MODULE_BINDINGS: ['请核对模块变量与模板变量的绑定。', 'Match the module keys to the template variables.'],
  MODULE_REFERENCED: ['先在模板和历史中处理模块引用。', 'Resolve references to this module in templates and history first.'],
  MODULE_REMAP: ['目标品牌缺少可以重映射的模块。', 'The destination brand has no matching module revision.'],
  SHORTCUT_NAME: ['指令支持字母、汉字、数字、下划线和连字符。', 'Use letters, numbers, underscores, or hyphens for shortcuts.'],
  SHORTCUT_PREFIX: ['请使用 1–4 个标点作为前缀。', 'Use one to four punctuation marks for the prefix.'],
  SHORTCUT_CONFLICT: ['这个工作区已有相同的指令或别名。', 'That shortcut or alias already exists in this workspace.'],
  TARGET_STALE: ['请重新点击原网页的输入框，再试一次。', 'Focus the original editor and try again.'],
  PERMISSION_REQUIRED: ['网页写入需要本站授权。可先复制。', 'Allow access to this site for insertion, or copy the reply.'],
  SELECT_TEXT: ['请先在当前网页输入框选中文字。', 'Select text in the current editor first.'],
  EDITOR_REFUSED: ['当前输入框写入失败。可复制后手动粘贴。', 'This editor rejected insertion. Copy and paste the text instead.'],
  WRITE_UNKNOWN: ['请先检查网页输入框，再决定是否重试。', 'Check the website editor before trying again.'],
  OUTPUT_LIMIT: ['内容超过当前输入框或模板的长度上限。', 'The text exceeds the editor or template limit.'],
  HOST_INVALID: ['请输入有效的 HTTPS 网站域名。', 'Enter a valid HTTPS hostname.'],
  TEMPLATE_NOT_READY: ['请完成必填项并核对预览。', 'Complete the required fields and review the preview.'],
  ITEM_MISSING: ['这条记录已移动或删除。', 'This entry has moved or been deleted.'],
  FILE_LIMIT: ['文件或解包内容超出可处理大小。', 'The file or its expanded contents exceed the size limit.'],
  FILE_INVALID: ['无法读取文件。请检查格式和编码。', 'The file could not be read. Check its format and encoding.'],
  FILE_TYPE: ['请选择 XLSX、XLS、CSV 或 TXT 文件。', 'Choose an XLSX, XLS, CSV, or TXT file.'],
  COLUMN_LIMIT: ['表格列数超出上限。', 'The sheet has too many columns.'],
  SHEET_LIMIT: ['最多可读取 40 张工作表。', 'You can import up to 40 sheets.'],
  ROW_LIMIT: ['请选中可导入的数据行。单次最多 10,000 行。', 'Select rows to import. You can import up to 10,000 at once.'],
  ROW_INVALID: ['此行缺少标题或可用正文。', 'This row needs a title and a valid reply body.'],
  IMPORT_TARGET: ['该行依赖的重复项未导入。请选择另建。', 'This row refers to a skipped row. Select create new.'],
  CSV_QUOTE: ['CSV 的引号未匹配。', 'The CSV has an unmatched quote.'],
  BACKUP_VERSION: ['请选择 ReplyDesk v1.0 的 JSON 完整备份。', 'Choose a ReplyDesk v1.0 JSON backup.'],
  BACKUP_CHECKSUM: ['备份校验失败。请使用原始 JSON 文件。', 'The backup failed its integrity check. Use the original JSON file.'],
  BACKUP_ENTITY: ['备份中的数据关系无效。', 'The backup contains invalid records or references.'],
  BACKUP_SETTINGS: ['备份中的设置无效。', 'The backup contains invalid settings.'],
  BACKUP_CHOICE: ['请为导入的同名品牌选择合并方式。', 'Choose how to handle matching brands.'],
  BATCH_SELECTION: ['请先选中要处理的条目。', 'Select the entries you want to change.'],
  BATCH_FIND_EMPTY: ['请填写要查找的文字。', 'Enter the text to find.'],
}

export function errorText(error: unknown, t: T) {
  const failure = error instanceof Error ? error.message.split(' · ')[0] : String(error)
  const code = error instanceof ReplyError ? error.code : failure
  const detail = error instanceof ReplyError ? error.detail : undefined
  return t(...(errors[code] ?? errors.OPERATION_FAILED)) + (detail ? ' ' + detail : '')
}

export const platformName = (platform: string, t: T) => ({
  general: t('通用', 'General'), instagram: 'Instagram', whatsapp: 'WhatsApp', gmail: 'Gmail', tiktok: 'TikTok',
})[platform] ?? platform
export const languageName = (language: string, t: T) => ({
  'en-US': 'English (US)', es: 'Español', 'zh-CN': t('简体中文', 'Simplified Chinese'),
})[language] ?? language
export const toneName = (tone: string, t: T) => ({
  Friendly: t('友好', 'Friendly'), Professional: t('专业', 'Professional'), Casual: t('随意', 'Casual'), Firm: t('坚定', 'Firm'),
})[tone] ?? tone
export const labels = { languages: LANGUAGES, platforms: PLATFORMS, tones: TONES }
export const brandName = (name: string, t: T) => name === 'General' ? t('General 通用', 'General') : name
export const localDate = (at: number, t: T) => new Intl.DateTimeFormat(t('zh-CN', 'en-US'), { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(at)
export const headline = (value: string) => value.trim().slice(0, 160)

export function previewRef(item: Item, variant: Variant, values: Values = {}): PreviewRef {
  return { item: item.id, itemRev: item.rev, variant: variant.id, variantRev: variant.rev, values }
}

export function useLibrary(enabled: boolean) {
  const [data, setData] = useState<LibraryView | null>(null)
  const [reason, setReason] = useState<unknown>(null)
  const current = useRef(0)
  async function refresh() {
    const number = ++current.current
    try {
      const next = await rpc<LibraryView>({ kind: 'library' })
      if (number === current.current) {
        setData(previous => {
          if (!previous || previous.library.generation !== next.library.generation || previous.library.revision !== next.library.revision) return next
          const { items, folders, workspaces, shortcuts, modules } = previous.library
          return { ...next, library: { ...next.library, items, folders, workspaces, shortcuts, modules } }
        })
        setReason(null)
      }
    } catch (error) { if (number === current.current) setReason(error) }
  }
  useEffect(() => {
    if (!enabled) return
    void refresh()
    function onUpdate(message: { kind?: string }) { if (message.kind === 'libraryChanged') void refresh() }
    chrome.runtime.onMessage.addListener(onUpdate)
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return
      void rpc<SiteContext>({ kind: 'site' }).then(site => setData(previous => previous &&
        JSON.stringify(previous.site) !== JSON.stringify(site) ? { ...previous, site } : previous)).catch(() => {})
    }, 700)
    window.addEventListener('focus', refresh)
    return () => {
      chrome.runtime.onMessage.removeListener(onUpdate)
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [enabled])
  return { data, reason, refresh }
}

export function useDraft<TValue>(key: string, initial: TValue, autoRestore = true) {
  const { library } = useData()
  const [value, setValue] = useState(initial)
  const [loaded, setLoaded] = useState(false)
  const [restored, setRestored] = useState(false)
  const [pending, setPending] = useState<TValue>()
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle')
  const saveTime = useRef(0)
  const touched = useRef(false)
  const generation = library.generation
  const initialValue = useRef(initial)
  useEffect(() => {
    let disposed = false
    void rpc<TValue | undefined>({ kind: 'draftGet', generation, key }).then(draft => {
      if (disposed || touched.current || draft === undefined) return
      if (!autoRestore) { setPending(draft); return }
      setValue(draft)
      setRestored(true)
    }).catch(() => {}).finally(() => { if (!disposed) setLoaded(true) })
    return () => { disposed = true }
  }, [key, generation, autoRestore])
  function put(next: TValue | undefined) {
    saveTime.current = Math.max(saveTime.current + .0001, performance.timeOrigin + performance.now())
    return rpc({ kind: 'draftSet', generation, key, value: next, updatedAt: saveTime.current })
  }
  return {
    value, loaded, restored, saveState, hasPending: pending !== undefined,
    resume() {
      if (pending === undefined) return
      setValue(pending)
      setRestored(true)
      setPending(undefined)
    },
    update(next: TValue) {
      touched.current = true
      setPending(undefined)
      setValue(next)
      setSaveState('saving')
      const request = put(next)
      const stamp = saveTime.current
      void request.then(() => { if (saveTime.current === stamp) setSaveState('saved') },
        () => { if (saveTime.current === stamp) setSaveState('failed') })
    },
    async clear() {
      touched.current = true
      setValue(initialValue.current)
      setRestored(false)
      setPending(undefined)
      setSaveState('idle')
      await put(undefined)
    },
  }
}

export async function writeClipboard(
  item: Item, variant: Variant, values: Values, field: Field,
  onFallback: (value: string) => void,
): Promise<boolean> {
  const packet = rpc<{ text: string; ticket: string }>({ kind: 'copyData', preview: previewRef(item, variant, values), field })
  // Start the user-activated clipboard call before awaiting the extension worker.
  if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
    try {
      const text = packet.then(value => new Blob([value.text], { type: 'text/plain' }))
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': text })])
      const { ticket } = await packet
      void rpc({ kind: 'copied', id: uid(), ticket }).catch(() => {})
      return true
    } catch { /* plain-text fallback below */ }
  }
  const { text, ticket } = await packet
  try {
    await navigator.clipboard.writeText(text)
    void rpc({ kind: 'copied', id: uid(), ticket }).catch(() => {})
    return true
  } catch { onFallback(text); return false }
}

export async function deliverText(item: Item, variant: Variant, mode: 'insert' | 'replace', values: Values, site: SiteContext) {
  if (!site.target?.insert || (mode === 'replace' && !site.target.replace)) throw new ReplyError(mode === 'replace' ? 'SELECT_TEXT' : 'TARGET_STALE')
  const action: BoundAction = { ...previewRef(item, variant, values), target: site.target.id, mode, tab: site.tab }
  const result = await rpc<WriteResult>({ kind: 'deliver', id: uid(), action })
  if (result.status !== 'written') throw new ReplyError(result.code ?? 'WRITE_UNKNOWN')
  return true
}

export async function sheetTask<TValue>(request: object, transfer: Transferable[] = []) {
  const worker = new Worker(chrome.runtime.getURL('sheet-worker.js'), { type: 'module' })
  try {
    return await new Promise<TValue>((resolve, reject) => {
      worker.onmessage = event => event.data?.ok ? resolve(event.data.payload as TValue) : reject(new ReplyError(event.data?.code ?? 'FILE_INVALID', event.data?.detail))
      worker.onerror = () => reject(new ReplyError('FILE_INVALID'))
      worker.postMessage(request, transfer)
    })
  } finally { worker.terminate() }
}

export function download(name: string, payload: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([payload], { type }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

export function chooseFile(value: FileList | null) { return value?.item(0) ?? null }
export function siteName(site: SiteContext, t: T) {
  return site.host ? platformFor(site.host) === 'general' ? site.host : platformName(site.platform, t) : t('侧栏', 'Side panel')
}
export function FieldLabel({ title, children }: { title: string; children: ReactNode }) {
  const id = useId()
  const control = isValidElement(children) && typeof children.type === 'string' && ['input', 'select', 'textarea'].includes(children.type)
    ? cloneElement(children as ReactElement<{ 'aria-labelledby'?: string }>, { 'aria-labelledby': id }) : children
  return <label className="field"><span id={id}>{title}</span>{control}</label>
}
export function SelectLanguage({ value, onChange }: { value: Language; onChange: (value: Language) => void }) {
  const { t } = useData()
  return <select value={value} onChange={event => onChange(event.target.value as Language)}>{LANGUAGES.map(language => <option key={language} value={language}>{languageName(language, t)}</option>)}</select>
}
export function Dialog({ title, onClose, children, wide = false }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const { t } = useData()
  const node = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useEffect(() => {
    const dialog = node.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])
  return <dialog ref={node} aria-labelledby={titleId} className={wide ? 'dialog wide' : 'dialog'} onCancel={event => { event.preventDefault(); onClose() }}>
    <div className="dialog-top"><h2 id={titleId}>{title}</h2><button className="icon-button" aria-label={t('关闭', 'Close')} onClick={onClose}>×</button></div>
    <div className="dialog-body">{children}</div>
  </dialog>
}
