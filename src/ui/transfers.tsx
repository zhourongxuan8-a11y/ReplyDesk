import { useMemo, useState } from 'react'
import {
  MAX_BACKUP, MAX_FILE, PLATFORMS, TONES, ReplyError, emptyFilters, folderPath, uid,
  type Item, type Platform, type Tone,
} from '../model.ts'
import type { Backup, MergeChoice } from '../backup.ts'
import { exchangeRows, type BatchAction, type BatchTarget, type ImportChoice, type ImportSettings, type Preview } from '../plans.ts'
import { rpc, type Protection } from '../protocol.ts'
import { LibraryIndex } from '../search.ts'
import { csvString, mappedRows, sheetLayouts, textSources, type ParsedSources, type SheetLayout, type SourceRow } from '../sheets.ts'
import { Dialog, FieldLabel, SelectLanguage, brandName, chooseFile, download, errorText, languageName, localDate, platformName, sheetTask, toneName, useData } from './client.tsx'

function Pager({ page, pages, set }: { page: number; pages: number; set: (page: number) => void }) {
  const { t } = useData()
  if (pages < 2) return null
  return <div className="inline spread pager"><button disabled={!page} onClick={() => set(page - 1)}>{t('上一页', 'Previous')}</button>
    <span>{page + 1} / {pages}</span><button disabled={page + 1 >= pages} onClick={() => set(page + 1)}>{t('下一页', 'Next')}</button></div>
}

function FolderList({ workspace }: { workspace: string }) {
  const { t, library } = useData()
  return <><option value="">{t('根目录', 'Root')}</option>
    {library.folders.filter(folder => folder.workspace === workspace).map(folder => <option key={folder.id} value={folder.id}>{folderPath(library, folder.id)}</option>)}</>
}

export function PlanReview({ preview, close, done, edit }: { preview: Preview; close: () => void; done?: () => void; edit?: (row: SourceRow) => void }) {
  const app = useData()
  const { t, library } = app
  const [picked, setPicked] = useState(() => new Set(preview.rows.filter(row => !row.error && row.suggested !== 'skip' && row.hits !== 0).map(row => row.key)))
  const [decision, setDecision] = useState<Record<string, ImportChoice>>({})
  const [merge, setMerge] = useState<Record<string, MergeChoice>>(() => Object.fromEntries(preview.restore?.conflicts.map(entry => [entry.id, 'copy']) ?? []))
  const [page, setPage] = useState(0)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [confirmation, setConfirmation] = useState(false)
  const [requestId] = useState(uid)
  const replace = preview.restore?.mode === 'replace'
  const rowCount = preview.rows.length
  const errors = preview.rows.filter(row => row.error)
  const pages = Math.ceil(rowCount / 20)
  const duplicateLabel = {
    exact: t('完全重复', 'Exact duplicate'), translation: t('同英文，译文不同', 'Same reply, different reference'),
    title: t('同标题，正文不同', 'Same title, different reply'), near: t('近似正文', 'Similar reply'),
  }
  function toggle(key: string, selected: boolean) {
    setPicked(previous => {
      const next = new Set(previous)
      if (selected) next.add(key)
      else next.delete(key)
      return next
    })
  }
  function cancel() {
    void rpc({ kind: 'discardPlan', id: preview.id }).catch(() => {})
    close()
  }
  async function commit() {
    setBusy(true)
    setErr('')
    try {
      const result = await rpc<{ value: { count: number } }>({ kind: 'commit', id: requestId, generation: library.generation,
        selection: { id: preview.id, selected: [...picked], decisions: decision, merge } })
      await app.refresh()
      app.notice(t('操作已完成 · ' + result.value.count + ' 条话术', 'Done · ' + result.value.count + ' replies'))
      done?.()
      close()
    } catch (error) {
      setErr(errorText(error, t))
    } finally { setBusy(false) }
  }
  return <Dialog title={preview.restore ? t('恢复预览', 'Restore preview') : t('确认变更', 'Review changes')} onClose={cancel} wide>
    {preview.restore ? <>
      <div className="stats-values">
        <div><strong>{preview.restore.counts.workspaces}</strong><span>{t('品牌', 'Brands')}</span></div>
        <div><strong>{preview.restore.counts.items}</strong><span>{t('话术', 'Replies')}</span></div>
        <div><strong>{preview.restore.counts.templates}</strong><span>{t('模板', 'Templates')}</span></div>
      </div>
      {!replace && preview.restore.conflicts.map(conflict => <FieldLabel key={conflict.id} title={conflict.name + ' · ' + conflict.count}>
        <select value={merge[conflict.id]} onChange={event => setMerge({ ...merge, [conflict.id]: event.target.value as MergeChoice })}>
          <option value="copy">{t('另建工作区，保留导入版本和指令', 'Copy into a new workspace with its versions and shortcuts')}</option>
          <option value="skip">{t('跳过导入的工作区', 'Skip the incoming workspace')}</option>
        </select>
      </FieldLabel>)}
      {replace && <label className="check notice"><input type="checkbox" checked={confirmation} onChange={event => setConfirmation(event.target.checked)} />
        {t('确认替换当前库。系统会先保存可恢复的保护备份。', 'Replace the current library. ReplyDesk saves a recoverable copy first.')}</label>}
    </> : <>
      <div className="inline spread"><span>{t('已选', 'Selected')} {picked.size} / {rowCount}</span>
        {!!errors.length && <button className="link" onClick={() => download('ReplyDesk-errors.csv', csvString([
          ['Location', 'Title', 'Issue'], ...errors.map(row => [row.detail ?? row.key, row.title, errorText(row.error, t)]),
        ]), 'text/csv;charset=utf-8')}>{t('下载错误明细', 'Download error details')}</button>}
      </div>
      {!rowCount && <p className="hint">{t('当前范围没有可更新的关联版本。', 'There are no linked versions to update in this scope.')}</p>}
      {preview.rows.slice(page * 20, page * 20 + 20).map(row => <article key={row.key} className="review-row">
        <div className="inline spread">
          <label className="check"><input type="checkbox" checked={picked.has(row.key)} disabled={!!row.error}
            onChange={event => toggle(row.key, event.target.checked)} /><strong>{row.title}</strong></label>
          {row.hits !== undefined && <span className="subtle">{row.hits} {t('处命中', 'matches')}</span>}
          {row.source && edit && <button className="link" onClick={() => { cancel(); edit(row.source!) }}>{t('编辑此行', 'Edit row')}</button>}
        </div>
        {row.detail && <p className="hint">{row.detail}</p>}
        {row.error && <p className="error">{errorText(row.error, t)}</p>}
        {row.duplicate && <FieldLabel title={duplicateLabel[row.duplicate]}><select value={decision[row.key] ?? row.suggested}
          onChange={event => { const choice = event.target.value as ImportChoice; setDecision({ ...decision, [row.key]: choice }); toggle(row.key, choice !== 'skip') }}>
          <option value="skip">{t('跳过', 'Skip')}</option><option value="new">{t('另建话术', 'Create new reply')}</option>
          <option value="reference">{t('采用新译文', 'Use new reference')}</option><option value="merge">{t('合并译文', 'Merge references')}</option>
        </select></FieldLabel>}
        {(row.before !== undefined || row.after !== undefined) && <details className="diff-details" open={rowCount <= 5 || undefined}>
          <summary>{t('查看差异', 'Review difference')}</summary><div className="diff">
            {row.before !== undefined && <div><strong>{t('原文', 'Before')}</strong><pre>{row.before}</pre></div>}
            {row.after !== undefined && <div><strong>{t('新内容', 'After')}</strong><pre>{row.after}</pre></div>}
          </div>
        </details>}
      </article>)}
      <Pager page={page} pages={pages} set={setPage} />
    </>}
    {err && <p className="notice error" role="alert">{err}</p>}
    <div className="inline actions dialog-actions">
      <button className={replace ? 'danger' : 'primary'} disabled={busy || (replace ? !confirmation : !preview.restore && !picked.size)} onClick={() => void commit()}>
        {busy ? t('正在提交…', 'Saving…') : replace ? t('替换并恢复', 'Replace and restore') : t('确认提交', 'Apply changes')}</button>
      <button onClick={cancel}>{t('返回', 'Back')}</button>
    </div>
  </Dialog>
}

export function ImportView({ folder }: { folder: string | null }) {
  const app = useData()
  const { t, library, workspace } = app
  const [input, setInput] = useState('')
  const [separator, setSeparator] = useState('')
  const [encoding, setEncoding] = useState('utf-8')
  const [file, setFile] = useState<File | null>(null)
  const [source, setSource] = useState<ParsedSources | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [layouts, setLayouts] = useState(new Map<string, SheetLayout>())
  const [editingSheet, setEditingSheet] = useState('')
  const [settings, setSettings] = useState<ImportSettings>({ workspace, folder, language: 'en-US', platform: 'general', tone: 'Friendly' })
  const [preview, setPreview] = useState<Preview | null>(null)
  const [busy, setBusy] = useState(false)
  const [edit, setEdit] = useState<SourceRow | null>(null)
  const [changes, setChanges] = useState<Record<string, SourceRow>>({})
  const activeSheet = selected.includes(editingSheet) ? editingSheet : selected[0] ?? ''
  const sample = source?.sheets.find(sheet => sheet.name === activeSheet)?.rows ?? []
  const columns = sample.reduce((max, row) => Math.max(max, row.length), 0)
  const layout = layouts.get(activeSheet)
  const missing = selected.filter(name => (layouts.get(name)?.mapping.body ?? -1) < 0)
  const rows = useMemo(() => source ? mappedRows(source, layouts, selected).map(row => changes[row.id] ?? row) : [],
    [source, selected, layouts, changes])
  function updateLayout(next: SheetLayout) {
    setLayouts(current => new Map(current).set(activeSheet, next))
  }

  async function parse(mode: 'file' | 'paste') {
    setBusy(true)
    try {
      let parsed: ParsedSources
      if (mode === 'file') {
        if (!file || file.size > MAX_FILE) throw new ReplyError('FILE_LIMIT')
        const bytes = await file.arrayBuffer()
        parsed = await sheetTask({ type: 'parse', name: file.name, bytes, encoding, delimiter: separator }, [bytes])
      } else parsed = textSources(input, separator === ',' || separator === '\t' || separator === ';', separator)
      setSource(parsed)
      const populated = parsed.sheets.filter(sheet => sheet.rows.length)
      setSelected(populated.map(sheet => sheet.name))
      setEditingSheet(populated[0]?.name ?? '')
      setLayouts(sheetLayouts(parsed))
      setChanges({})
    } catch (error) { app.fail(error) } finally { setBusy(false) }
  }
  async function review() {
    if (missing.length) { app.fail('BODY_REQUIRED'); return }
    setBusy(true)
    try { setPreview(await rpc({ kind: 'plan', input: { kind: 'import', rows, settings } })) }
    catch (error) { app.fail(error) } finally { setBusy(false) }
  }
  return <section className="transfer">
    <h2>{t('导入话术', 'Import replies')}</h2>
    <div className="surface settings-group">
      <FieldLabel title={t('Excel、CSV 或文本文件', 'Excel, CSV, or text file')}><input type="file" accept=".xlsx,.xls,.csv,.tsv,.txt" onChange={event => setFile(chooseFile(event.target.files))} /></FieldLabel>
      <div className="inline actions">
        <select aria-label={t('文本编码', 'Text encoding')} value={encoding} onChange={event => setEncoding(event.target.value)}><option value="utf-8">UTF-8</option><option value="gb18030">GB18030</option><option value="windows-1252">Windows-1252</option><option value="utf-16le">UTF-16 LE</option></select>
        <button disabled={!file || busy} onClick={() => void parse('file')}>{t('读取文件', 'Read file')}</button>
      </div>
      <details><summary>{t('从剪贴板粘贴', 'Paste text')}</summary>
        <FieldLabel title={t('表格或按段落写的话术', 'Table cells or paragraphs')}><textarea placeholder={t('粘贴「中文翻译」和「英文原话」两列，或粘贴纯文本。', 'Paste the two columns or paste plain text.')} rows={5} value={input} onChange={event => setInput(event.target.value)} /></FieldLabel>
        <FieldLabel title={t('分隔符（可选）', 'Delimiter (optional)')}><input value={separator} onChange={event => setSeparator(event.target.value)} /></FieldLabel>
        <button disabled={!input.trim() || busy} onClick={() => void parse('paste')}>{t('读取文本', 'Read pasted text')}</button>
      </details>
    </div>
    {source && <div className="surface settings-group">
      <h3>{t('选择工作表与匹配列', 'Choose sheets and map columns')}</h3>
      <div className="inline actions">{source.sheets.map(sheet => <label className="check" key={sheet.name}>
        <input type="checkbox" disabled={!sheet.rows.length} checked={selected.includes(sheet.name)} onChange={event => setSelected(event.target.checked ? [...selected, sheet.name] : selected.filter(name => name !== sheet.name))} />{sheet.name}
      </label>)}</div>
      {selected.length > 1 && <FieldLabel title={t('核对工作表', 'Review sheet')}><select value={activeSheet} onChange={event => setEditingSheet(event.target.value)}>
        {selected.map(name => <option key={name}>{name}</option>)}</select></FieldLabel>}
      {layout && <>
      <label className="check"><input type="checkbox" checked={layout.header} onChange={event => updateLayout({ ...layout, header: event.target.checked })} />{t('首行是列名', 'First row contains column names')}</label>
      <div className="form-grid">
        {(['title', 'reference', 'body'] as const).map((key, index) => <FieldLabel key={key} title={[t('标题', 'Title'), t('中文翻译（内部参考）', 'Chinese reference (internal)'), t('英文原话（正文）', 'Original reply (body)')][index]}>
          <select value={layout.mapping[key]} onChange={event => updateLayout({ ...layout, mapping: { ...layout.mapping, [key]: Number(event.target.value) } })}>
            <option value={-1}>{key === 'title' ? t('从参考或正文生成', 'Generate from reference or body') : t('选择一列', 'Choose a column')}</option>
            {Array.from({ length: columns }, (_, col) => <option key={col} value={col}>{layout.header ? sample[0]?.[col] || String(col + 1) : t('列 ', 'Column ') + (col + 1)}</option>)}
          </select>
        </FieldLabel>)}
      </div>
      {Array.from({ length: columns }).some((_, col) => !Object.values(layout.mapping).includes(col)) && <p className="hint">
        {t('以下列未导入：', 'Columns omitted: ')}{Array.from({ length: columns }, (_, col) => col).filter(col => !Object.values(layout.mapping).includes(col))
          .map(col => (layout.header && sample[0]?.[col]) || t('列 ', 'Column ') + (col + 1)).join(' / ')}</p>}
      </>}
      <div className="form-grid">
        <FieldLabel title={t('导入品牌', 'Destination brand')}><select value={settings.workspace} onChange={event => setSettings({ ...settings, workspace: event.target.value, folder: null })}>
          {library.workspaces.map(brand => <option key={brand.id} value={brand.id}>{brandName(brand.name, t)}</option>)}</select></FieldLabel>
        <FieldLabel title={t('导入目录', 'Destination folder')}><select value={settings.folder ?? ''} onChange={event => setSettings({ ...settings, folder: event.target.value || null })}><FolderList workspace={settings.workspace} /></select></FieldLabel>
        <FieldLabel title={t('正文语言', 'Reply language')}><SelectLanguage value={settings.language} onChange={language => setSettings({ ...settings, language })} /></FieldLabel>
        <FieldLabel title={t('平台', 'Platform')}><select value={settings.platform} onChange={event => setSettings({ ...settings, platform: event.target.value as Platform })}>
          {PLATFORMS.map(platform => <option key={platform} value={platform}>{platformName(platform, t)}</option>)}</select></FieldLabel>
      </div>
      {!!rows.length && <div className="table-scroll"><table><thead><tr><th>{t('标题', 'Title')}</th><th>{t('内部参考', 'Internal reference')}</th><th>{t('正文', 'Reply body')}</th></tr></thead>
        <tbody>{rows.filter(row => row.sheet === activeSheet).slice(0, 4).map(row => <tr key={row.id}><td>{row.title}</td><td>{row.reference}</td><td>{row.body}</td></tr>)}</tbody></table></div>}
      {!!missing.length && <p className="hint">{t('请先指定这些工作表的正文列：', 'Select the body column for: ')}{missing.join(' / ')}</p>}
      <button className="primary" disabled={busy || !rows.length || !!missing.length} onClick={() => void review()}>{t('预览导入', 'Preview import')} {rows.length || ''}</button>
    </div>}
    {preview && <PlanReview key={preview.id} preview={preview} close={() => setPreview(null)} edit={setEdit} done={() => {
      setSource(null); setFile(null); setInput(''); setChanges({})
    }} />}
    {edit && <Dialog title={t('编辑导入行', 'Edit import row')} onClose={() => setEdit(null)}>
      <p className="hint">{edit.sheet} · {edit.line}</p>
      <FieldLabel title={t('标题', 'Title')}><input value={edit.title} onChange={event => setEdit({ ...edit, title: event.target.value })} /></FieldLabel>
      <FieldLabel title={t('内部参考', 'Internal reference')}><textarea value={edit.reference} onChange={event => setEdit({ ...edit, reference: event.target.value })} /></FieldLabel>
      <FieldLabel title={t('正文', 'Reply body')}><textarea value={edit.body} onChange={event => setEdit({ ...edit, body: event.target.value })} /></FieldLabel>
      <button className="primary" onClick={() => { setChanges({ ...changes, [edit.id]: edit }); setEdit(null) }}>{t('保存此行', 'Save row')}</button>
    </Dialog>}
  </section>
}

async function exchange(items: Item[], library: ReturnType<typeof useData>['library'], kind: 'xlsx' | 'csv') {
  const rows = exchangeRows(items, library)
  if (kind === 'csv') download('ReplyDesk.csv', csvString(rows), 'text/csv;charset=utf-8')
  else {
    const bytes = await sheetTask<ArrayBuffer>({ type: 'export', rows })
    download('ReplyDesk.xlsx', bytes, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  }
}

export function BatchView() {
  const app = useData()
  const { library, t, workspace } = app
  const [scope, setScope] = useState(workspace)
  const [query, setQuery] = useState('')
  const [folder, setFolder] = useState('*')
  const [page, setPage] = useState(0)
  const [picked, setPicked] = useState<Map<string, BatchTarget>>(new Map())
  const [action, setAction] = useState<BatchAction>({ kind: 'replace', find: '', replacement: '', caseSensitive: true })
  const [preview, setPreview] = useState<Preview | null>(null)
  const [busy, setBusy] = useState(false)
  const index = useMemo(() => new LibraryIndex(library), [library.items, library.folders, library.workspaces, library.shortcuts])
  const rows = index.search({ query, workspace: scope, across: scope === '*', folder: folder === '*' ? undefined : folder || null, filters: emptyFilters(), limit: 10_000 })
  const pageSize = 25
  const pages = Math.ceil(rows.length / pageSize)
  const visible = rows.slice(page * pageSize, (page + 1) * pageSize)
  function pick(item: Item, value: boolean, variant?: string) {
    setPicked(previous => {
      const next = new Map(previous)
      if (variant) {
        const saved = next.get(item.id)
        const variants = new Set(saved ? saved.variants ?? item.variants.map(entry => entry.id) : [])
        if (value) variants.add(variant)
        else variants.delete(variant)
        if (variants.size) next.set(item.id, { id: item.id, rev: saved?.rev ?? item.rev, variants: [...variants] })
        else next.delete(item.id)
      } else if (value) next.set(item.id, { id: item.id, rev: item.rev })
      else next.delete(item.id)
      return next
    })
  }
  function changeKind(kind: BatchAction['kind']) {
    if (kind === 'replace') setAction({ kind, find: '', replacement: '', caseSensitive: true })
    else if (kind === 'move') setAction({ kind, folder: null })
    else if (kind === 'copy') setAction({ kind, workspace, folder: null, modules: 'copy', shortcuts: 'disabled' })
    else if (kind === 'tags') setAction({ kind, add: [], remove: [] })
    else if (kind === 'properties' || kind === 'delete') setAction({ kind })
    else setAction({ kind, value: true })
  }
  async function review() {
    setBusy(true)
    try { setPreview(await rpc({ kind: 'plan', input: { kind: 'batch', targets: [...picked.values()], action } })) }
    catch (error) { app.fail(error) } finally { setBusy(false) }
  }
  async function exportSelected(kind: 'xlsx' | 'csv') {
    try { await exchange(library.items.filter(item => picked.has(item.id)).map(item => {
      const variants = picked.get(item.id)?.variants
      return variants ? { ...item, variants: item.variants.filter(variant => variants.includes(variant.id)) } : item
    }), library, kind) } catch (error) { app.fail(error) }
  }
  return <section>
    <div className="section-head"><h2>{t('批量管理', 'Batch manager')}</h2><span className="status-chip">{t('已选', 'Selected')} {picked.size}</span></div>
    <div className="inline actions">
      <input type="search" aria-label={t('搜索待批量话术', 'Search replies to manage')} value={query} onChange={event => { setQuery(event.target.value); setPage(0) }} />
      <select aria-label={t('品牌范围', 'Brand scope')} value={scope} onChange={event => { setScope(event.target.value); setFolder('*'); setPage(0) }}>
        <option value="*">{t('所有品牌', 'All brands')}</option>{library.workspaces.map(brand => <option key={brand.id} value={brand.id}>{brand.name}</option>)}</select>
      <select aria-label={t('目录范围', 'Folder scope')} value={folder} onChange={event => { setFolder(event.target.value); setPage(0) }}>
        <option value="*">{t('所有目录', 'All folders')}</option><FolderList workspace={scope} /></select>
    </div>
    <div className="inline actions">
      <button className="small" onClick={() => setPicked(previous => {
        const next = new Map(previous)
        for (const { item } of rows) if (!next.has(item.id)) next.set(item.id, { id: item.id, rev: item.rev })
        return next
      })}>{t('选中当前筛选', 'Select filtered replies')} ({rows.length})</button>
      <button className="small" onClick={() => setPicked(previous => {
        const next = new Map(previous)
        for (const { item } of rows) { if (next.has(item.id)) next.delete(item.id); else next.set(item.id, { id: item.id, rev: item.rev }) }
        return next
      })}>{t('反选', 'Invert selection')}</button>
      <button className="link" onClick={() => setPicked(new Map())}>{t('清空选择', 'Clear selection')}</button>
      <button className="link" onClick={() => setPicked(previous => new Map(library.items.filter(item => previous.has(item.id)).map(item => [item.id, { ...previous.get(item.id)!, rev: item.rev }])))}>
        {t('刷新所选版本', 'Refresh selected revisions')}</button>
    </div>
    {visible.map(({ item, brand, path }) => <article className="batch-row" key={item.id}>
      <label className="check"><input type="checkbox" checked={picked.has(item.id)} onChange={event => pick(item, event.target.checked)} /><strong>{item.title}</strong></label>
      <small className="subtle">{brand} / {path || t('根目录', 'Root')}</small>
      {item.variants.length > 1 && <details><summary>{t('选择话术版本', 'Select versions')}</summary>
        {item.variants.map(variant => <label key={variant.id} className="check"><input type="checkbox"
          checked={picked.has(item.id) && (picked.get(item.id)?.variants?.includes(variant.id) ?? true)} onChange={event => pick(item, event.target.checked, variant.id)} />
          {languageName(variant.language, t)} / {platformName(variant.platform, t)} / {toneName(variant.tone, t)}</label>)}
      </details>}
    </article>)}
    <Pager page={page} pages={pages} set={setPage} />
    <div className="surface settings-group">
      <FieldLabel title={t('批量操作', 'Batch action')}><select value={action.kind} onChange={event => changeKind(event.target.value as BatchAction['kind'])}>
        <option value="replace">{t('查找与替换', 'Find and replace')}</option><option value="move">{t('移动目录', 'Move to folder')}</option>
        <option value="copy">{t('跨品牌复制', 'Copy across brands')}</option><option value="tags">{t('添加或移除标签', 'Add or remove tags')}</option>
        <option value="properties">{t('版本属性', 'Version attributes')}</option><option value="favorite">{t('收藏', 'Favorite')}</option>
        <option value="pin">{t('置顶', 'Pin')}</option><option value="shortcut">{t('启用或停用指令', 'Enable or disable shortcuts')}</option>
        <option value="delete">{t('移入回收站', 'Move to trash')}</option>
      </select></FieldLabel>
      {action.kind === 'replace' && <><div className="form-grid">
        <FieldLabel title={t('查找', 'Find')}><input value={action.find} onChange={event => setAction({ ...action, find: event.target.value })} /></FieldLabel>
        <FieldLabel title={t('替换为', 'Replace with')}><input value={action.replacement} onChange={event => setAction({ ...action, replacement: event.target.value })} /></FieldLabel>
      </div><label className="check"><input type="checkbox" checked={action.caseSensitive} onChange={event => setAction({ ...action, caseSensitive: event.target.checked })} />{t('区分大小写', 'Match case')}</label></>}
      {'value' in action && <label className="check"><input type="checkbox" checked={action.value} onChange={event => setAction({ ...action, value: event.target.checked })} />{t('启用', 'Enable')}</label>}
      {action.kind === 'copy' && <div className="form-grid">
        <FieldLabel title={t('目标品牌', 'Destination brand')}><select value={action.workspace} onChange={event => setAction({ ...action, workspace: event.target.value, folder: null })}>
          {library.workspaces.map(brand => <option key={brand.id} value={brand.id}>{brand.name}</option>)}</select></FieldLabel>
        <FieldLabel title={t('模块引用', 'Module links')}><select value={action.modules} onChange={event => setAction({ ...action, modules: event.target.value as typeof action.modules })}><option value="copy">{t('复制依赖模块', 'Copy linked modules')}</option><option value="match">{t('映射到相同模块', 'Match equivalent modules')}</option></select></FieldLabel>
        <FieldLabel title={t('快捷指令', 'Shortcuts')}><select value={action.shortcuts} onChange={event => setAction({ ...action, shortcuts: event.target.value as typeof action.shortcuts })}>
          <option value="disabled">{t('复制为停用', 'Copy as disabled')}</option><option value="enabled">{t('保留启用状态', 'Keep enabled state')}</option><option value="skip">{t('跳过', 'Skip')}</option></select></FieldLabel>
      </div>}
      {(action.kind === 'move' || action.kind === 'copy') && <FieldLabel title={t('目标目录', 'Destination folder')}>
        <select value={action.folder ?? ''} onChange={event => setAction({ ...action, folder: event.target.value || null })}><FolderList workspace={action.kind === 'copy' ? action.workspace : scope} /></select>
      </FieldLabel>}
      {action.kind === 'tags' && <div className="form-grid">
        <FieldLabel title={t('添加标签（逗号分隔）', 'Add tags (comma separated)')}><input onBlur={event => setAction({ ...action, add: event.target.value.split(/[,，]/).map(tag => tag.trim()).filter(Boolean) })} /></FieldLabel>
        <FieldLabel title={t('移除标签（逗号分隔）', 'Remove tags (comma separated)')}><input onBlur={event => setAction({ ...action, remove: event.target.value.split(/[,，]/).map(tag => tag.trim()).filter(Boolean) })} /></FieldLabel>
      </div>}
      {action.kind === 'properties' && <div className="form-grid">
        <FieldLabel title={t('语言', 'Language')}><select value={action.language ?? ''} onChange={event => setAction({ ...action, language: event.target.value as ImportSettings['language'] || undefined })}>
          <option value="">{t('沿用原语言', 'Keep language')}</option>{(['en-US', 'es', 'zh-CN'] as const).map(language => <option key={language} value={language}>{languageName(language, t)}</option>)}</select></FieldLabel>
        <FieldLabel title={t('平台', 'Platform')}><select value={action.platform ?? ''} onChange={event => setAction({ ...action, platform: event.target.value as Platform || undefined })}>
          <option value="">{t('沿用原平台', 'Keep platform')}</option>{PLATFORMS.map(platform => <option key={platform} value={platform}>{platformName(platform, t)}</option>)}</select></FieldLabel>
        <FieldLabel title={t('语气', 'Tone')}><select value={action.tone ?? ''} onChange={event => setAction({ ...action, tone: event.target.value as Tone || undefined })}>
          <option value="">{t('沿用原语气', 'Keep tone')}</option>{TONES.map(tone => <option key={tone} value={tone}>{toneName(tone, t)}</option>)}</select></FieldLabel>
      </div>}
      <div className="inline actions"><button className="primary" disabled={!picked.size || busy} onClick={() => void review()}>{t('逐项预览', 'Review changes')}</button>
        <button disabled={!picked.size} onClick={() => void exportSelected('xlsx')}>{t('导出所选为 Excel', 'Export selected to Excel')}</button>
        <button disabled={!picked.size} onClick={() => void exportSelected('csv')}>{t('导出所选为 CSV', 'Export selected to CSV')}</button></div>
    </div>
    {preview && <PlanReview key={preview.id} preview={preview} close={() => setPreview(null)} done={() => setPicked(new Map())} />}
  </section>
}

export function BackupView() {
  const app = useData()
  const { t, library } = app
  const [events, setEvents] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [mode, setMode] = useState<'merge' | 'replace'>('merge')
  const [preview, setPreview] = useState<Preview | null>(null)
  const [saved, setSaved] = useState<Protection[] | null>(null)
  const [busy, setBusy] = useState(false)
  const name = (backup: Backup, label: string) => 'ReplyDesk-' + label + '-' + new Date(backup.createdAt).toISOString().slice(0, 10) + '.json'
  function save(backup: Backup, label: string) { download(name(backup, label), JSON.stringify(backup), 'application/json;charset=utf-8') }
  async function exportBackup() {
    setBusy(true)
    try { save(await rpc<Backup>({ kind: 'backup', includeUsage: events }), 'backup') }
    catch (error) { app.fail(error) } finally { setBusy(false) }
  }
  async function importBackup() {
    if (!file) return
    setBusy(true)
    try {
      if (file.size > MAX_BACKUP) throw new ReplyError('FILE_LIMIT')
      const backup = JSON.parse((await file.text()).replace(/^\uFEFF/, '')) as Backup
      setPreview(await rpc({ kind: 'plan', input: { kind: 'restore', mode, backup } }))
    } catch (error) { app.fail(error instanceof SyntaxError ? 'FILE_INVALID' : error) } finally { setBusy(false) }
  }
  return <section>
    <h2>{t('备份与恢复', 'Backup and restore')}</h2>
    <div className="surface settings-group">
      <h3>{t('JSON 完整备份', 'Complete JSON backup')}</h3>
      {library.preferences.lastBackup && <p className="hint">{t('上次备份', 'Last backup')} {localDate(library.preferences.lastBackup, t)}</p>}
      <label className="check"><input type="checkbox" checked={events} onChange={event => setEvents(event.target.checked)} />{t('包含本地使用记录', 'Include local usage history')}</label>
      <FieldLabel title={t('备份提醒间隔（天）', 'Backup reminder (days)')}><input type="number" min={1} max={365} defaultValue={library.preferences.backupDays} onBlur={event => void app.mutate({
        kind: 'settings', patch: { backupDays: Number(event.target.value) },
      })} /></FieldLabel>
      <button className="primary" disabled={busy} onClick={() => void exportBackup()}>{t('导出全库 JSON', 'Export library JSON')}</button>
    </div>
    <div className="surface settings-group"><h3>{t('恢复话术库', 'Restore library')}</h3>
      <FieldLabel title={t('选择 JSON 备份', 'Choose a JSON backup')}><input type="file" accept=".json,application/json" onChange={event => setFile(chooseFile(event.target.files))} /></FieldLabel>
      <FieldLabel title={t('恢复方式', 'Restore mode')}><select value={mode} onChange={event => setMode(event.target.value as typeof mode)}><option value="merge">{t('合并到当前库', 'Merge into current library')}</option><option value="replace">{t('替换当前库', 'Replace current library')}</option></select></FieldLabel>
      <button disabled={!file || busy} onClick={() => void importBackup()}>{t('预览恢复', 'Preview restore')}</button>
    </div>
    <div className="surface settings-group"><h3>{t('Excel 与 CSV 交换', 'Excel and CSV exchange')}</h3>
      <p className="hint">{t('保留话术字段和模板版本正文。条件、模块及历史通过 JSON 往返。', 'Includes reply fields and version text. Use JSON for conditions, modules, and history.')}</p>
      <div className="inline actions">{(['xlsx', 'csv'] as const).map(kind => <button key={kind} onClick={() => void exchange(library.items, library, kind).catch(app.fail)}>{kind === 'xlsx' ? 'Excel' : 'CSV'}</button>)}</div>
    </div>
    <div className="surface settings-group"><h3>{t('保护备份', 'Recovery copies')}</h3>
      <button onClick={async () => { try { setSaved(await rpc({ kind: 'protections' })) } catch (error) { app.fail(error) } }}>{t('查看保护备份', 'View recovery copies')}</button>
      {saved && !saved.length && <p className="hint">{t('当前没有保护备份。', 'There are no recovery copies.')}</p>}
      {saved?.map(entry => <div className="management-row" key={entry.id}>
        <span>{localDate(entry.backup.createdAt, t)}</span><button className="link" onClick={() => save(entry.backup, 'recovery')}>{t('下载', 'Download')}</button>
      </div>)}
    </div>
    {preview && <PlanReview key={preview.id} preview={preview} close={() => setPreview(null)} done={() => { setFile(null); setSaved(null) }} />}
  </section>
}
