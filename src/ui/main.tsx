import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import {
  DAY, GENERAL, defaultView, emptyFilters, folderPath, newItem, textBlock, uid,
  type EditorState, type Item, type Library, type SiteContext, type Values, type Variant, type ViewState,
} from '../model.ts'
import { rpc, type ShortcutInvocation } from '../protocol.ts'
import { LibraryIndex, type SearchResult } from '../search.ts'
import { Activity, Folders, Modules, Settings, Shortcuts, Stats, Trash } from './manage.tsx'
import { BackupView, BatchView, ImportView } from './transfers.tsx'
import { FilterBar, moveKeyboard, ResultCard, type Registry } from './results.tsx'
import { Studio } from './studio.tsx'
import {
  DataContext, Dialog, brandName, deliverText, errorText, siteName, useLibrary, writeClipboard,
  type AppContext, type Notice, type T,
} from './client.tsx'

const palette = document.body.dataset.surface === 'palette'
const manage = document.body.dataset.surface === 'manage'
const root = createRoot(document.getElementById('app')!)

function mark() { return <img className="mark" src="icons/48.png" alt="" width="31" height="31" /> }
function chromeLabels(t: T) {
  return {
    home: t('首页', 'Home'), library: t('全部话术', 'Library'), favorites: t('收藏', 'Favorites'), recent: t('最近', 'Recent'), folders: t('文件夹', 'Folders'),
    studio: t('模板工作室', 'Template Studio'), modules: t('模块库', 'Modules'), shortcuts: t('快捷指令', 'Shortcuts'), batch: t('批量管理', 'Batch manager'),
    import: t('导入话术', 'Import replies'), backup: t('备份与恢复', 'Backup and restore'), trash: t('回收站与撤销', 'Trash and undo'), settings: t('设置', 'Settings'),
  }
}
type Section = keyof ReturnType<typeof chromeLabels>
const mainNavigation: Section[] = ['home', 'library', 'favorites', 'recent', 'folders']
const moreNavigation: Section[] = ['studio', 'modules', 'shortcuts', 'batch', 'import', 'backup', 'trash', 'settings']

function connectPalette(): Promise<ShortcutInvocation | null> {
  if (!palette) return Promise.resolve(null)
  return new Promise((resolve, reject) => {
    const abort = new AbortController()
    const timer = window.setTimeout(() => { abort.abort(); reject(new Error('PALETTE_DENIED')) }, 8000)
    window.addEventListener('message', (event: MessageEvent) => {
      if (event.source !== parent || parent === window || event.data?.kind !== 'replydeskActivate' || typeof event.data.nonce !== 'string') return
      // The parent origin is untrusted. A runtime-issued nonce and sender metadata authenticate this frame.
      void rpc<ShortcutInvocation | null>({ kind: 'paletteAttach', nonce: event.data.nonce }).then(value => {
        window.clearTimeout(timer)
        abort.abort()
        resolve(value)
      }).catch(() => {})
    }, { signal: abort.signal })
  })
}

function Loading({ problem, retry }: { problem?: string; retry?: () => void }) {
  return <div className="loading">
    {mark()}<h1>ReplyDesk</h1>
    <p>{problem || '正在打开话术库…'}</p>
    {retry && <button onClick={retry}>重试</button>}
  </div>
}

function Boot({ invocation }: { invocation: ShortcutInvocation | null }) {
  const { data, reason, refresh } = useLibrary(true)
  if (!data) return <Loading problem={reason ? errorText(reason, (zh) => zh) : undefined} retry={reason ? refresh : undefined} />
  return <Desktop key={data.library.generation} library={data.library} site={data.site} refresh={refresh} invocation={invocation} />
}

function Desktop({ library, site, refresh, invocation }: { library: Library; site: SiteContext; refresh: () => Promise<void>; invocation: ShortcutInvocation | null }) {
  const prefs = library.preferences
  const t: T = (zh, en) => prefs.uiLanguage === 'en' ? en : zh
  const options = chromeLabels(t)
  const pickedItem = invocation ? library.items.find(item => item.id === invocation.item) : undefined
  const preferredWorkspace = pickedItem?.workspace ?? library.workspaces.find(workspace => workspace.id === site.preference.workspace)?.id ?? prefs.workspace
  const [workspace, setWorkspace] = useState(preferredWorkspace)
  const [view, setView] = useState<ViewState>(() => palette ? { ...defaultView(), section: 'library' } : { ...defaultView(), ...prefs.views[preferredWorkspace] })
  const [message, setMessage] = useState<Notice | null>(null)
  const [fallback, setFallback] = useState('')
  const [active, setActive] = useState(0)
  const [auto, setAuto] = useState(invocation)
  const [width, setWidth] = useState(document.documentElement.clientWidth)
  const [shownRows, setShownRows] = useState(80)
  const [folderCreate, setFolderCreate] = useState(0)
  const [moduleCreate, setModuleCreate] = useState(0)
  const [busy, setBusy] = useState(false)
  const [lastSite, setLastSite] = useState(site.host)
  const registry = useRef<Registry>(new Map())
  const scroller = useRef<HTMLElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const navigationMore = useRef<HTMLDetailsElement>(null)
  const quick = useRef<HTMLDetailsElement>(null)
  const noticeTimer = useRef(0)
  const scrollTimer = useRef(0)
  const viewTimer = useRef(0)
  const viewPatch = useRef<Partial<ViewState>>({})
  const index = useMemo(() => new LibraryIndex(library), [library.items, library.folders, library.workspaces, library.shortcuts])
  const byWorkspace = useMemo(() => new Map(library.workspaces.map(value => [value.id, value.name])), [library.workspaces])
  const compact = palette || prefs.density === 'compact' || prefs.density === 'auto' && width < 400
  const currentFolder = library.folders.find(folder => folder.id === view.folder && folder.workspace === workspace)
  const rows = useMemo(() => {
    const found = index.search({ query: view.query, workspace, across: view.across,
      folder: view.query || view.across ? undefined : currentFolder?.id ?? (view.rootOnly ? null : undefined),
      filters: view.filters, limit: 10_000, recent: library.recent.map(entry => entry.item) })
    const singled = auto && library.items.find(item => item.id === auto.item)
    if (singled && !view.query) {
      const own = index.search({ query: '', workspace: singled.workspace, across: false, filters: emptyFilters(), limit: 10_000 }).find(row => row.item.id === singled.id)
      return own ? palette ? [own] : [own, ...found.filter(row => row.item.id !== own.item.id)] : found
    }
    return found
  }, [index, view.query, view.across, view.filters, view.rootOnly, workspace, currentFolder?.id, auto, library.items, library.recent])
  const tagOptions = [...new Set(library.items.filter(item => view.across || item.workspace === workspace).flatMap(item => item.tags))].sort()
  const suggestions = view.query ? index.suggest(view.query, workspace, view.across) : []
  const paletteMinRows = palette ? 35 : shownRows

  function notice(text: string, error = false) {
    setMessage({ text, error })
    window.clearTimeout(noticeTimer.current)
    noticeTimer.current = window.setTimeout(() => setMessage(null), error ? 8000 : 3800)
  }
  function fail(error: unknown) { notice(errorText(error, t), true) }
  async function mutate(mutation: Parameters<AppContext['mutate']>[0], quiet = false) {
    try {
      await rpc({ kind: 'mutate', id: uid(), generation: library.generation, mutation })
      if (!quiet) await refresh()
      return true
    } catch (error) { if (!quiet) fail(error); return false }
  }
  function updateView(patch: Partial<ViewState>, immediate = true, scope = workspace) {
    setView(current => ({ ...current, ...patch }))
    if (palette) return
    window.clearTimeout(viewTimer.current)
    viewPatch.current = { ...viewPatch.current, ...patch }
    const save = () => {
      const pending = viewPatch.current
      viewPatch.current = {}
      void mutate({ kind: 'view', workspace: scope, patch: pending }, true)
    }
    if (immediate) save()
    else viewTimer.current = window.setTimeout(save, 220)
  }
  function switchWorkspace(id: string, saved = true) {
    if (id === workspace) return
    window.clearTimeout(scrollTimer.current)
    window.clearTimeout(viewTimer.current)
    if (!palette && Object.keys(viewPatch.current).length) {
      void mutate({ kind: 'view', workspace, patch: viewPatch.current }, true)
      viewPatch.current = {}
    }
    setWorkspace(id)
    setAuto(null)
    setActive(0)
    setView(palette ? { ...view, folder: null } : { ...defaultView(), ...prefs.views[id], section: view.section === 'settings' ? 'settings' : prefs.views[id]?.section ?? 'home' })
    if (!palette && saved) void mutate({ kind: 'settings', patch: { workspace: id } }, true)
  }
  useEffect(() => {
    if (site.host !== lastSite) {
      setLastSite(site.host)
      if (site.preference.workspace && byWorkspace.has(site.preference.workspace)) switchWorkspace(site.preference.workspace, false)
    }
    if (!byWorkspace.has(workspace)) switchWorkspace(GENERAL)
  }, [site.host, site.preference.workspace, byWorkspace, workspace])
  useEffect(() => {
    document.documentElement.lang = prefs.uiLanguage
    document.documentElement.dataset.theme = prefs.theme
    document.documentElement.dataset.glass = String(prefs.glass)
    document.documentElement.dataset.motion = String(prefs.motion)
  }, [prefs.uiLanguage, prefs.theme, prefs.glass, prefs.motion])
  useEffect(() => {
    const observer = new ResizeObserver(entries => {
      const next = Math.round(entries[0].contentRect.width)
      setWidth(next)
      if (!palette) void mutate({ kind: 'view', workspace, patch: { width: next } }, true)
    })
    observer.observe(document.documentElement)
    return () => observer.disconnect()
  }, [workspace])
  useEffect(() => {
    const scroll = scroller.current
    if (scroll) scroll.scrollTop = view.scroll
  }, [workspace, view.section])
  useEffect(() => {
    if (!palette) return
    search.current?.focus()
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); void rpc({ kind: 'paletteClose' }) }
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [])

  function navigate(value: Section) {
    setAuto(null)
    navigationMore.current?.removeAttribute('open')
    quick.current?.removeAttribute('open')
    if (value !== 'folders') setFolderCreate(0)
    if (value !== 'modules') setModuleCreate(0)
    setShownRows(80)
    if (value === 'home' || value === 'library' || value === 'favorites' || value === 'studio') updateView({ section: value, query: '', filters: emptyFilters(), scroll: 0, folder: null, rootOnly: false })
    else updateView({ section: value, query: '', filters: emptyFilters(), scroll: 0 })
  }
  function edit(item?: Item, advanced = false, captured?: string) {
    const kind = item?.kind ?? (advanced ? 'template' : 'ordinary')
    const scope = item?.workspace ?? workspace
    const folder = item?.folder ?? currentFolder?.id ?? null
    const spec: EditorState = {
      key: 'edit:' + (item ? item.id : [scope, folder ?? 'root', kind].join(':')),
      workspace: scope, folder, item: item?.id, kind, advanced,
    }
    quick.current?.removeAttribute('open')
    if (!captured) { updateView({ editor: spec }); return }
    const created = newItem(scope, folder, 'en-US')
    created.variants[0].fields.body = [textBlock(captured)]
    spec.key += ':' + uid()
    void rpc({ kind: 'draftSet', generation: library.generation, key: spec.key, value: created, updatedAt: Date.now() }).then(() => updateView({ editor: spec }), fail)
  }
  async function copy(item: Item, variant: Variant, values: Values = {}, field: 'body' | 'subject' | 'signature' = 'body') {
    try {
      const done = await writeClipboard(item, variant, values, field, setFallback)
      if (done) notice(t('已复制。', 'Copied.'))
      return done
    } catch (error) { fail(error); return false }
  }
  async function deliver(item: Item, variant: Variant, mode: 'insert' | 'replace', values: Values = {}, bound?: SiteContext) {
    try {
      const done = await deliverText(item, variant, mode, values, bound ?? site)
      if (done) {
        if (palette) void rpc({ kind: 'paletteClose' }).catch(() => {})
        else notice(mode === 'insert' ? t('已插入当前输入框。', 'Inserted in the active editor.') : t('已替换选区。', 'Selection replaced.'))
      }
      return done
    } catch (error) { fail(error); return false }
  }
  async function capture() {
    if (!site.target?.capture) { fail('SELECT_TEXT'); return }
    setBusy(true)
    try { edit(undefined, false, await rpc<string>({ kind: 'capture', target: site.target.id, tab: site.tab })) }
    catch (error) { fail(error) } finally { setBusy(false) }
  }
  function searchFor(query: string) {
    setAuto(null)
    setActive(0)
    setShownRows(80)
    updateView({ query, section: 'library', scroll: 0 }, false)
    if (scroller.current) scroller.current.scrollTop = 0
  }
  function actionFromHistory(item: Item, variant: string) {
    if (!item.variants.some(entry => entry.id === variant)) { fail('VERSION_CHANGED'); return }
    if (item.workspace !== workspace) switchWorkspace(item.workspace)
    setActive(0)
    setShownRows(80)
    updateView({ section: 'library', query: '', across: false, folder: null, rootOnly: false, filters: emptyFilters(), scroll: 0 }, true, item.workspace)
    setAuto({ item: item.id, variant })
    if (scroller.current) scroller.current.scrollTop = 0
  }

  const context: AppContext = { library, site, workspace, t, palette, notice, fail, refresh, mutate, edit, copy, deliver }
  const folderLabel = currentFolder ? folderPath(library, currentFolder.id) : view.rootOnly ? t('根目录', 'Root') : ''
  const section = (view.section in options ? view.section : 'home') as Section
  const subject = byWorkspace.get(workspace) ?? 'General'
  const resultRows = (values: SearchResult[]) => <>
    <div className="reply-list" aria-label={t('话术结果', 'Reply results')}>
      {values.slice(0, paletteMinRows).map((row, index) => <ResultCard key={row.item.id} row={row} query={view.query}
        compact={compact || !!view.query} filters={view.filters} active={palette && active === index} registry={registry.current} auto={auto?.item === row.item.id ? auto : undefined} />)}
    </div>
    {!palette && values.length > shownRows && <button onClick={() => setShownRows(shownRows + 80)}>{t('显示更多', 'Show more')} · {shownRows}/{values.length}</button>}
  </>
  const noReplies = <div className="empty">
    <div className="empty-icon" aria-hidden="true">···</div>
    <h3>{view.query ? t('没有匹配的话术', 'No matching replies') : t('这里还没有话术', 'No replies here yet')}</h3>
    <p>{view.query ? t('试试其它关键词，或切换为所有工作区。', 'Try a different phrase or search all workspaces.') : t('新增一条常用回复，或把旧表导入这里。', 'Add a reply or import your existing spreadsheet.')}</p>
    {!palette && <div className="inline actions">{view.query ? <button onClick={() => updateView({ across: true })}>{t('所有工作区', 'All workspaces')}</button>
      : <><button className="primary" onClick={() => edit()}>{t('新增话术', 'New reply')}</button><button onClick={() => navigate('import')}>{t('导入旧表', 'Import spreadsheet')}</button></>}</div>}
  </div>
  const pinned = index.search({ query: '', workspace, across: false, filters: emptyFilters(), limit: 10_000 }).filter(row => row.item.pin !== null).sort((a, b) => a.item.pin! - b.item.pin!)
  function movePinned(row: SearchResult, before?: string) { void mutate({ kind: 'pinMove', id: row.item.id, rev: row.item.rev, before }) }
  function homeSection(kind: string, limit: number): ReactNode {
    if (kind === 'quick') return <div className="quick-well">
      <div><h2>{t('快捷操作', 'Quick actions')}</h2><p>{t('支持导入 Excel、CSV 或粘贴文本。', 'Import Excel, CSV, or pasted text.')}</p></div>
      <div className="inline actions"><button className="primary" onClick={() => edit()}>{t('新增话术', 'New reply')}</button>
        <button onClick={() => navigate('import')}>{t('导入旧表', 'Import spreadsheet')}</button>
        <button className="link" onClick={() => edit(undefined, true)}>{t('从商务模板起草', 'Draft a business template')}</button></div>
    </div>
    if (kind === 'pinned') return <div className="home-section"><div className="section-head"><h2>{t('置顶话术', 'Pinned replies')}</h2></div>
      {!pinned.length ? <p className="hint">{t('展开一条话术即可置顶。', 'Open a reply to pin it here.')}</p> : pinned.slice(0, limit).map((row, position) =>
        <ResultCard key={row.item.id} row={row} compact={compact} pinOps={{
          up: position > 0 ? () => movePinned(row, pinned[position - 1].item.id) : undefined,
          down: position < pinned.length - 1 ? () => movePinned(row, pinned[position + 2]?.item.id) : undefined,
          drop: id => { const dragged = pinned.find(value => value.item.id === id); if (dragged) movePinned(dragged, row.item.id) },
        }} />)}
    </div>
    if (kind === 'recent') return <div className="home-section"><div className="section-head"><h2>{t('最近使用', 'Recent activity')}</h2>
      <button className="link" onClick={() => navigate('recent')}>{t('查看全部', 'View all')}</button></div><Activity compact limit={limit} open={actionFromHistory} /></div>
    return <div className="home-section"><div className="section-head"><h2>{t('本地用量', 'Local usage')}</h2></div><Stats key={workspace} limit={limit} /></div>
  }
  const reminder = !!library.items.length && (!prefs.lastBackup || Date.now() - prefs.lastBackup >= prefs.backupDays * DAY)
  return <DataContext.Provider value={context}>
    <div className={'app-shell' + (manage ? ' workbench' : '') + (palette ? ' palette-shell' : '')}>
      <header className="topbar">
        <div className="identity-row">
          <div className="identity">{mark()}<div><strong>ReplyDesk</strong>{manage && <span className="subtle">{t('管理工作台', 'Management')}</span>}</div></div>
          <div className="inline">
            <select className="workspace" aria-label={t('品牌工作区', 'Brand workspace')} value={workspace} onChange={event => switchWorkspace(event.target.value)}>
              {library.workspaces.map(brand => <option key={brand.id} value={brand.id}>{brandName(brand.name, t)}</option>)}</select>
            {palette ? <button className="icon-button" aria-label={t('关闭命令面板', 'Close command palette')} onClick={() => void rpc({ kind: 'paletteClose' })}>×</button> :
              <details ref={quick} className="menu">
                <summary className="icon-button add" aria-label={t('新建', 'New')}>+</summary>
                <div className="menu-items">
                  <button onClick={() => edit()}>{t('普通话术', 'Plain reply')}</button><button onClick={() => edit(undefined, true)}>{t('动态模板', 'Dynamic template')}</button>
                  <button onClick={() => { navigate('modules'); setModuleCreate(value => value + 1) }}>{t('可复用模块', 'Reusable module')}</button>
                  <button onClick={() => { navigate('folders'); setFolderCreate(value => value + 1) }}>{t('文件夹', 'Folder')}</button>
                </div>
              </details>}
          </div>
        </div>
        {!(palette && invocation) && <div className="search-box">
          <span className="search-icon" aria-hidden="true"></span>
          <input ref={search} type="search" aria-label={t('搜索话术', 'Search replies')} value={view.query}
            placeholder={t('搜话术、中文参考或指令', 'Search replies, references, or shortcuts')} onChange={event => searchFor(event.target.value)}
            onKeyDown={event => {
              const subset = rows.slice(0, paletteMinRows)
              if (palette) moveKeyboard(event, Math.min(active, Math.max(0, subset.length - 1)), subset, setActive, registry.current)
              if (event.key === 'Enter' && !event.nativeEvent.isComposing && !palette && view.query.trim()) void mutate({ kind: 'searchHistory', query: view.query }, true)
            }} />
          <button className="scope-toggle" aria-pressed={view.across} onClick={() => { setActive(0); updateView({ across: !view.across }) }}>
            {view.across ? t('所有品牌', 'All brands') : t('当前品牌', 'This brand')}</button>
        </div>}
        <div className="site-bar">
          <div className="inline"><span className={'site-dot' + (site.target?.insert ? ' live' : '')}></span><strong>{siteName(site, t)}</strong>
            <span className="subtle">{site.target?.insert ? t('可插入', 'Ready to insert') : t('可复制', 'Copy available')}</span></div>
          <div className="inline">
            {site.target?.requiresChoice && <button className="link" onClick={async () => {
              try { await rpc({ kind: 'chooseEditor', tab: site.tab }); await refresh() } catch (error) { fail(error) }
            }}>{t('使用当前输入框', 'Use this editor')}</button>}
            {!palette && site.target?.capture && <button className="link" disabled={busy} onClick={() => void capture()}>{t('收录选区', 'Capture selection')}</button>}
            {!palette && <button className="icon-button small" aria-label={t('设置', 'Settings')} onClick={() => navigate('settings')}>⚙</button>}
          </div>
        </div>
        {!palette && <nav className="navigation" aria-label={t('主导航', 'Main navigation')}>
          <div className="nav-scroll">{mainNavigation.map(value => <button key={value} aria-current={value === section ? 'page' : undefined} onClick={() => navigate(value)}>{options[value]}</button>)}</div>
          <details ref={navigationMore} className="menu">
            <summary className="more-button" aria-label={t('更多功能', 'More options')}>···</summary>
            <div className="menu-items">
              {moreNavigation.map(value => <button key={value} aria-current={value === section ? 'page' : undefined} onClick={() => navigate(value)}>{options[value]}</button>)}
              {!manage && <button onClick={() => void chrome.runtime.openOptionsPage()}>{t('在标签页打开工作台', 'Open management tab')}</button>}
            </div>
          </details>
        </nav>}
      </header>
      <main ref={scroller} className="view" onScroll={() => {
        if (palette || !scroller.current) return
        window.clearTimeout(scrollTimer.current)
        const scroll = scroller.current.scrollTop
        scrollTimer.current = window.setTimeout(() => updateView({ scroll }), 150)
      }}>
        {palette ? <>
          {view.query && <FilterBar filters={view.filters} tags={tagOptions} set={filters => { setActive(0); updateView({ filters }) }} />}
          {rows.length ? resultRows(rows) : noReplies}
        </> : <>
          {section === 'home' && <>
            <div className="page-heading"><div><h1>{brandName(subject, t)}</h1><p className="hint">{library.items.filter(item => item.workspace === workspace).length} {t('条话术', 'replies')}</p></div>
              <button className="link" onClick={() => navigate('library')}>{t('打开话术库', 'Open library')}</button></div>
            {reminder && <div className="notice inline spread"><span>{t('为本地话术库创建一份备份。', 'Keep a backup of your local library.')}</span><button className="link" onClick={() => navigate('backup')}>{t('备份', 'Back up')}</button></div>}
            {prefs.home.filter(entry => entry.enabled).map(entry => <section key={entry.kind}>{homeSection(entry.kind, entry.limit)}</section>)}
          </>}
          {(section === 'library' || section === 'favorites' || section === 'studio') && <>
            <div className="section-head"><h2>{view.query ? t('搜索结果', 'Search results') : folderLabel || options[section]}</h2>
              <div className="inline">
                {folderLabel && <button className="link" onClick={() => updateView({ folder: null, rootOnly: false })}>{t('返回全部', 'All replies')}</button>}
                {section === 'studio' && <button className="primary small" onClick={() => edit(undefined, true)}>{t('新建模板', 'New template')}</button>}
              </div>
            </div>
            {section === 'library' && <FilterBar filters={view.filters} tags={tagOptions} set={filters => { setActive(0); updateView({ filters }) }} />}
            {!!suggestions.length && <div className="pills suggestion-words">{suggestions.map(word => <button key={word} onClick={() => searchFor(view.query.replace(/[\p{L}\p{N}_-]+$/u, word))}>{word}</button>)}</div>}
            {!view.query && section === 'library' && !!prefs.searchHistory.length && <details>
              <summary>{t('最近搜索', 'Recent searches')}</summary><div className="pills">{prefs.searchHistory.map(word => <button key={word} onClick={() => searchFor(word)}>{word}</button>)}</div>
            </details>}
            {(() => {
              const filtered = rows.filter(row => section === 'favorites' ? row.item.favorite : section === 'studio' ? row.item.kind === 'template' : true)
              return filtered.length ? resultRows(filtered) : noReplies
            })()}
          </>}
          {section === 'folders' && <Folders selected={currentFolder?.id ?? null} create={folderCreate} open={folder => updateView({ folder, rootOnly: folder === null, section: 'library', query: '', filters: emptyFilters(), scroll: 0 })} />}
          {section === 'recent' && <section><h2>{t('最近使用', 'Recent activity')}</h2><Activity compact={false} open={actionFromHistory} /></section>}
          {section === 'modules' && <Modules key={workspace + ':' + moduleCreate} create={!!moduleCreate} />}
          {section === 'shortcuts' && <Shortcuts key={workspace} />}
          {section === 'batch' && <BatchView />}
          {section === 'import' && <ImportView key={workspace} folder={currentFolder?.id ?? null} />}
          {section === 'backup' && <BackupView />}
          {section === 'trash' && <Trash />}
          {section === 'settings' && <Settings workspace={switchWorkspace} backup={() => navigate('backup')} />}
        </>}
      </main>
      {palette && <footer className="palette-foot"><span><kbd>↑</kbd> <kbd>↓</kbd> {t('选择', 'Select')} <kbd>Enter</kbd> {t('执行', 'Run')}</span><span><kbd>Esc</kbd> {t('关闭', 'Close')}</span></footer>}
      <div className="live-status" aria-live="polite" aria-atomic="true">
        {message && <div className={'toast' + (message.error ? ' error' : '')} role={message.error ? 'alert' : 'status'}>{message.text}
          <button className="icon-button small" aria-label={t('关闭提示', 'Dismiss message')} onClick={() => setMessage(null)}>×</button></div>}
      </div>
      {!palette && view.editor && <Studio key={view.editor.key} spec={view.editor} close={() => updateView({ editor: null })} />}
      {!!fallback && <Dialog title={t('手动复制', 'Copy manually')} onClose={() => setFallback('')}>
        <p>{t('剪贴板不可用。请选择下面的正文并复制。', 'Clipboard access is unavailable. Select and copy the text below.')}</p>
        <textarea autoFocus readOnly rows={7} value={fallback} onFocus={event => event.currentTarget.select()} />
      </Dialog>}
    </div>
  </DataContext.Provider>
}

root.render(<Loading />)
void connectPalette().then(invocation => root.render(<Boot invocation={invocation} />), () => root.render(<Loading problem="请从 ReplyDesk 侧栏打开话术库。 Open the ReplyDesk side panel." />))
