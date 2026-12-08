import { useState } from 'react'
import {
  ACTIONS, DAY, GENERAL, HOSTS, LANGUAGES, TONES, configFor, folderPath, hostPattern, isDefaultHost, isHostName, uid,
  type Folder, type Item, type Language, type Library, type Preferences, type ReplyModule,
  type Shortcut, type SitePreference, type Tone, type Workspace,
} from '../model.ts'
import { rpc } from '../protocol.ts'
import type { Preview } from '../plans.ts'
import { ModuleEditor, reordered } from './studio.tsx'
import { Dialog, FieldLabel, SelectLanguage, brandName, languageName, localDate, platformName, useData } from './client.tsx'
import { PlanReview } from './transfers.tsx'

export function FolderOptions({ workspace, exclude }: { workspace: string; exclude?: string }) {
  const { library, t } = useData()
  return <><option value="">{t('根目录', 'Root')}</option>
    {library.folders.filter(folder => folder.workspace === workspace && folder.id !== exclude).map(folder =>
      <option key={folder.id} value={folder.id}>{folderPath(library, folder.id)}</option>)}</>
}

export function flattenFolders(library: Library, workspace: string) {
  const parents = new Map<string | null, Folder[]>()
  for (const folder of library.folders.filter(entry => entry.workspace === workspace).sort((a, b) => a.order - b.order)) {
    const siblings = parents.get(folder.parent) ?? []
    siblings.push(folder)
    parents.set(folder.parent, siblings)
  }
  const stack = (parents.get(null) ?? []).map(folder => ({ folder, depth: 0 })).reverse()
  const rows = []
  while (stack.length) {
    const current = stack.pop()!
    rows.push(current)
    for (const folder of [...(parents.get(current.folder.id) ?? [])].reverse()) stack.push({ folder, depth: current.depth + 1 })
  }
  return rows
}

export function Folders({ selected, open, create }: { selected: string | null; open: (id: string | null) => void; create: number }) {
  const app = useData()
  const { t, library, workspace } = app
  const [form, setForm] = useState<Folder | null>(() => create ? { id: uid(), rev: 0, workspace, parent: selected, order: Date.now(), name: '' } : null)
  const [remove, setRemove] = useState<Folder | null>(null)
  const [seen, setSeen] = useState(create)
  if (create !== seen) {
    setSeen(create)
    setForm({ id: uid(), rev: 0, workspace, parent: selected, order: Date.now(), name: '' })
  }
  const rows = flattenFolders(library, workspace)
  function move(folder: Folder, direction: number) {
    const siblings = rows.map(row => row.folder).filter(entry => entry.parent === folder.parent)
    const rank = siblings.findIndex(entry => entry.id === folder.id)
    const before = siblings[rank + (direction < 0 ? -1 : 2)]?.id
    if (direction < 0 && rank <= 0 || direction > 0 && rank >= siblings.length - 1) return
    void app.mutate({ kind: 'folderMove', id: folder.id, rev: folder.rev, parent: folder.parent, before })
  }
  return <section>
    <div className="section-head"><h2>{t('文件夹', 'Folders')}</h2><button className="primary small" onClick={() => setForm({
      id: uid(), rev: 0, workspace, parent: selected, name: '', order: Date.now(),
    })}>{t('新建文件夹', 'New folder')}</button></div>
    {!!rows.length && <p className="hint">{t('拖到同行排序，按住 Shift 拖入文件夹。也可用上下键按钮调整。', 'Drag to reorder. Hold Shift while dropping to nest a folder. The arrow buttons also reorder it.')}</p>}
    <button className="list-button" onClick={() => open(null)}>{t('打开根目录', 'Open root folder')}</button>
    {rows.map(({ folder, depth }) => <div key={folder.id} className="management-row folder-row"
      onDragOver={event => event.preventDefault()} onDrop={event => {
        event.preventDefault()
        const entry = library.folders.find(value => value.id === event.dataTransfer.getData('application/replydesk-folder'))
        if (entry && entry.id !== folder.id) void app.mutate({ kind: 'folderMove', id: entry.id, rev: entry.rev, parent: event.shiftKey ? folder.id : folder.parent, before: event.shiftKey ? undefined : folder.id })
      }}>
      <div className="inline" style={{ paddingInlineStart: Math.min(depth, 6) * 10 }}>
        <span className="drag-handle" draggable aria-hidden="true" onDragStart={event => event.dataTransfer.setData('application/replydesk-folder', folder.id)}>⠿</span>
        <button className="link" onClick={() => open(folder.id)}>{folder.name}</button>
      </div>
      <div className="inline">
        <button className="icon-button small" onClick={() => move(folder, -1)} aria-label={t('上移文件夹', 'Move folder up')}>↑</button>
        <button className="icon-button small" onClick={() => move(folder, 1)} aria-label={t('下移文件夹', 'Move folder down')}>↓</button>
        <button className="link" onClick={() => setForm(folder)}>{t('编辑', 'Edit')}</button>
        <button className="link danger" onClick={() => setRemove(folder)}>{t('删除', 'Delete')}</button>
      </div>
    </div>)}
    {form && <Dialog title={form.rev ? t('编辑文件夹', 'Edit folder') : t('新建文件夹', 'New folder')} onClose={() => setForm(null)}>
      <FieldLabel title={t('文件夹名称', 'Folder name')}><input autoFocus value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} /></FieldLabel>
      <FieldLabel title={t('父级', 'Parent')}><select value={form.parent ?? ''} onChange={event => setForm({ ...form, parent: event.target.value || null })}>
        <FolderOptions workspace={workspace} exclude={form.id} /></select></FieldLabel>
      <button className="primary" onClick={async () => { if (await app.mutate({ kind: 'folder', record: form })) setForm(null) }}>{t('保存文件夹', 'Save folder')}</button>
    </Dialog>}
    {remove && <Dialog title={t('删除文件夹', 'Delete folder')} onClose={() => setRemove(null)}>
      <p>{remove.name}</p>
      <div className="inline actions">
        <button onClick={async () => { if (await app.mutate({ kind: 'delete', table: 'folders', id: remove.id, rev: remove.rev, children: 'lift' })) setRemove(null) }}>
          {t('内容移到上一级', 'Move contents to parent')}</button>
        <button className="danger" onClick={async () => { if (await app.mutate({ kind: 'delete', table: 'folders', id: remove.id, rev: remove.rev, children: 'trash' })) setRemove(null) }}>
          {t('连同内容移入回收站', 'Trash folder and contents')}</button>
      </div>
    </Dialog>}
  </section>
}

export function Modules({ create = false }: { create?: boolean }) {
  const app = useData()
  const { t, workspace, library } = app
  const [edit, setEdit] = useState<ReplyModule | 'new' | null>(create ? 'new' : null)
  const [remove, setRemove] = useState<ReplyModule | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const modules = library.modules.filter(module => module.workspace === workspace)
  return <section>
    <div className="section-head"><h2>{t('模块库', 'Modules')}</h2><button className="primary small" onClick={() => setEdit('new')}>{t('新建模块', 'New module')}</button></div>
    {!modules.length && <p className="hint">{t('把常用政策或条款保存为模块，供同一品牌的模板调用。', 'Save reusable policies or terms for templates in this brand.')}</p>}
    {modules.map(module => <article key={module.id} className="management-row">
      <div><strong>{module.title}</strong><p className="hint">v{module.versions.at(-1)?.rev}</p></div>
      <div className="inline actions"><button className="small" onClick={() => setEdit(module)}>{t('编辑', 'Edit')}</button>
        <button className="small" onClick={async () => {
          try { setPreview(await rpc({ kind: 'plan', input: { kind: 'module', id: module.id } })) } catch (error) { app.fail(error) }
        }}>{t('预览关联更新', 'Preview linked updates')}</button>
        <button className="danger link" onClick={() => setRemove(module)}>{t('删除', 'Delete')}</button></div>
    </article>)}
    {edit && <ModuleEditor module={edit === 'new' ? undefined : edit} close={() => setEdit(null)} />}
    {preview && <PlanReview preview={preview} close={() => setPreview(null)} />}
    {remove && <Dialog title={t('将模块移入回收站', 'Trash module')} onClose={() => setRemove(null)}>
      <p>{remove.title}</p><button className="danger" onClick={async () => {
        if (await app.mutate({ kind: 'delete', table: 'modules', id: remove.id, rev: remove.rev })) setRemove(null)
      }}>{t('确认移入', 'Move to trash')}</button>
    </Dialog>}
  </section>
}

export function Shortcuts() {
  const app = useData()
  const { t, library, workspace } = app
  const [query, setQuery] = useState('')
  const [only, setOnly] = useState<'all' | 'on' | 'off'>('all')
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [edit, setEdit] = useState<Shortcut | null>(null)
  const [remove, setRemove] = useState<Shortcut | null>(null)
  const items = library.items.filter(item => item.workspace === workspace)
  const scoped = library.shortcuts.filter(entry => entry.workspace === workspace)
  const rows = scoped.filter(entry => (only === 'all' || entry.enabled === (only === 'on')) &&
    [entry.name, ...entry.aliases, items.find(item => item.id === entry.item)?.title ?? ''].join(' ').toLowerCase().includes(query.toLowerCase())).sort((a, b) => a.order - b.order)
  const first = items[0]
  return <section>
    <div className="section-head"><h2>{t('快捷指令', 'Shortcuts')}</h2><button className="primary small" disabled={!first} onClick={() => first && setEdit({
      id: uid(), rev: 0, workspace, item: first.id, name: '', aliases: [], enabled: true, order: Date.now(),
    })}>{t('新增指令', 'New shortcut')}</button></div>
    <div className="inline actions">
      <input type="search" aria-label={t('搜索指令', 'Search shortcuts')} placeholder={t('搜索指令和别名', 'Search shortcuts and aliases')} value={query} onChange={event => setQuery(event.target.value)} />
      <select aria-label={t('指令状态', 'Shortcut state')} value={only} onChange={event => setOnly(event.target.value as typeof only)}><option value="all">{t('全部状态', 'All states')}</option><option value="on">{t('已启用', 'Enabled')}</option><option value="off">{t('已停用', 'Disabled')}</option></select>
    </div>
    {!!picked.size && <div className="inline actions">{[true, false].map(enabled => <button key={String(enabled)} className="small" onClick={() => void app.mutate({ kind: 'shortcutToggle', ids: [...picked], enabled })}>
      {enabled ? t('批量启用', 'Enable selected') : t('批量停用', 'Disable selected')}</button>)}</div>}
    {rows.map(shortcut => <article key={shortcut.id} className="management-row">
      <label className="check"><input type="checkbox" checked={picked.has(shortcut.id)} onChange={event => setPicked(previous => {
        const next = new Set(previous)
        if (event.target.checked) next.add(shortcut.id)
        else next.delete(shortcut.id)
        return next
      })} /><span><kbd>{library.preferences.prefix + shortcut.name}</kbd> {items.find(item => item.id === shortcut.item)?.title}
        <small className="subtle">{shortcut.enabled ? t('已启用', 'Enabled') : t('已停用', 'Disabled')} {shortcut.aliases.join(' / ')}</small></span></label>
      <div className="inline">
        {([-1, 1] as const).map(direction => <button key={direction} className="icon-button small" aria-label={direction < 0 ? t('上移', 'Move up') : t('下移', 'Move down')}
          onClick={() => void app.mutate({ kind: 'shortcutMove', id: shortcut.id, rev: shortcut.rev, direction })}>{direction < 0 ? '↑' : '↓'}</button>)}
        <button className="link" onClick={() => setEdit(shortcut)}>{t('编辑', 'Edit')}</button>
        <button className="link danger" onClick={() => setRemove(shortcut)}>{t('删除', 'Delete')}</button>
      </div>
    </article>)}
    {!rows.length && <p className="hint">{t('先保存一条话术，再给它指定快捷指令。', 'Save a reply to assign it a shortcut.')}</p>}
    {edit && <Dialog title={t('快捷指令', 'Shortcut')} onClose={() => setEdit(null)}>
      <FieldLabel title={t('关联话术', 'Reply')}><select value={edit.item} onChange={event => setEdit({ ...edit, item: event.target.value })}>
        {items.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></FieldLabel>
      <FieldLabel title={t('指令名', 'Shortcut name')}><div className="inline"><kbd>{library.preferences.prefix}</kbd><input value={edit.name} onChange={event => setEdit({ ...edit, name: event.target.value })} /></div></FieldLabel>
      <FieldLabel title={t('别名，以逗号分隔', 'Aliases, separated by commas')}><input defaultValue={edit.aliases.join(', ')}
        onBlur={event => setEdit({ ...edit, aliases: event.target.value.split(/[,，]/u).map(value => value.trim()).filter(Boolean) })} /></FieldLabel>
      <label className="check"><input type="checkbox" checked={edit.enabled} onChange={event => setEdit({ ...edit, enabled: event.target.checked })} />{t('启用', 'Enable')}</label>
      <button className="primary" onClick={async () => { if (await app.mutate({ kind: 'shortcut', record: edit })) setEdit(null) }}>{t('保存指令', 'Save shortcut')}</button>
    </Dialog>}
    {remove && <Dialog title={t('删除指令', 'Delete shortcut')} onClose={() => setRemove(null)}>
      <p>{library.preferences.prefix + remove.name}</p>
      <button className="danger" onClick={async () => {
        if (await app.mutate({ kind: 'delete', table: 'shortcuts', id: remove.id, rev: remove.rev })) setRemove(null)
      }}>{t('移入回收站', 'Move to trash')}</button>
    </Dialog>}
  </section>
}

function WorkspaceSettings({ changeWorkspace }: { changeWorkspace: (id: string) => void }) {
  const app = useData()
  const { library, t } = app
  const [record, setRecord] = useState<Workspace | null>(null)
  const [remove, setRemove] = useState<Workspace | null>(null)
  return <section className="settings-group">
    <div className="section-head"><h3>{t('品牌工作区', 'Brand workspaces')}</h3>
      <button className="small" onClick={() => setRecord({ id: uid(), rev: 0, name: '', language: 'en-US' })}>{t('添加品牌', 'Add brand')}</button></div>
    {library.workspaces.map(workspace => <div key={workspace.id} className="management-row">
      <button className="link" onClick={() => changeWorkspace(workspace.id)}>{brandName(workspace.name, t)}</button><span className="subtle">{languageName(workspace.language, t)}</span>
      <div className="inline">
        <button className="link" onClick={() => setRecord(workspace)}>{t('设置', 'Settings')}</button>
        {workspace.id !== GENERAL && <button className="danger link" onClick={() => setRemove(workspace)}>{t('删除', 'Delete')}</button>}
      </div>
    </div>)}
    {record && <Dialog title={t('品牌工作区', 'Brand workspace')} onClose={() => setRecord(null)}>
      <FieldLabel title={t('品牌名称', 'Brand name')}><input autoFocus disabled={record.id === GENERAL} value={record.name} onChange={event => setRecord({ ...record, name: event.target.value })} /></FieldLabel>
      <FieldLabel title={t('默认话术语言', 'Default reply language')}><SelectLanguage value={record.language} onChange={language => setRecord({ ...record, language })} /></FieldLabel>
      <button className="primary" onClick={async () => {
        if (await app.mutate({ kind: 'workspace', record })) { setRecord(null); changeWorkspace(record.id) }
      }}>{t('保存工作区', 'Save workspace')}</button>
    </Dialog>}
    {remove && <Dialog title={t('删除品牌工作区', 'Delete brand workspace')} onClose={() => setRemove(null)}>
      <p>{t('此操作会把该品牌及其内容移入回收站。', 'This moves the brand and its contents to the trash.')}</p>
      <button className="danger" onClick={async () => {
        if (await app.mutate({ kind: 'delete', table: 'workspaces', id: remove.id, rev: remove.rev, children: 'trash' })) setRemove(null)
      }}>{t('确认移入', 'Move to trash')}</button>
    </Dialog>}
  </section>
}

const sections = (t: ReturnType<typeof useData>['t']) => ({
  quick: t('快捷操作', 'Quick actions'), pinned: t('置顶', 'Pinned'), recent: t('最近使用', 'Recent'), stats: t('本地统计', 'Local activity'),
})

export function Settings({ workspace, backup }: { workspace: (id: string) => void; backup: () => void }) {
  const app = useData()
  const { t, library } = app
  const prefs = library.preferences
  const [host, setHost] = useState('')
  const [selectedHost, setSelectedHost] = useState(Object.keys(HOSTS)[0])
  const [access, setAccess] = useState<boolean | null>(null)
  const [confirm, setConfirm] = useState<'stats' | 'recent' | null>(null)
  const [keys, setKeys] = useState(chrome.commands.getAll())
  const [keyHint, setKeyHint] = useState('')
  const names = sections(t)
  const setting = (patch: Partial<Preferences>) => app.mutate({ kind: 'settings', patch })
  const sites = [...new Set([...Object.keys(HOSTS), ...prefs.optionalHosts])]
  const actualHost = sites.includes(selectedHost) ? selectedHost : sites[0]
  const current = configFor(prefs, actualHost)
  const setSite = (change: Partial<SitePreference>) => { void setting({ sites: { ...prefs.sites, [actualHost]: { ...current, ...change } } }) }
  function selectSite(value: string) {
    setSelectedHost(value)
    setAccess(null)
    void chrome.permissions.contains({ origins: [hostPattern(value)] }).then(setAccess).catch(() => setAccess(false))
  }
  async function add() {
    try {
      let parsed: URL
      try { parsed = new URL(host.includes('://') ? host.trim() : 'https://' + host.trim()) } catch { app.fail('HOST_INVALID'); return }
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port || !isHostName(parsed.hostname)) { app.fail('HOST_INVALID'); return }
      if (isDefaultHost(parsed.hostname) || prefs.optionalHosts.includes(parsed.hostname)) { selectSite(parsed.hostname); return }
      const granted = await chrome.permissions.request({ origins: [hostPattern(parsed.hostname)] })
      if (!granted) { app.fail('PERMISSION_REQUIRED'); return }
      await rpc({ kind: 'permission', host: parsed.hostname, grant: true })
      await app.refresh()
      setHost('')
      selectSite(parsed.hostname)
    } catch (error) { app.fail(error) }
  }
  return <section className="settings">
    <div className="section-head"><h2>{t('设置', 'Settings')}</h2></div>
    <section className="settings-group"><h3>{t('通用与外观', 'General and appearance')}</h3>
      <div className="form-grid">
        <FieldLabel title={t('界面语言', 'Interface language')}><select aria-label={t('界面语言', 'Interface language')} value={prefs.uiLanguage}
          onChange={event => void setting({ uiLanguage: event.target.value as Preferences['uiLanguage'] })}><option value="zh-CN">简体中文</option><option value="en">English</option></select></FieldLabel>
        <FieldLabel title={t('主题', 'Theme')}><select value={prefs.theme} onChange={event => void setting({ theme: event.target.value as Preferences['theme'] })}>
          <option value="system">{t('跟随系统', 'System')}</option><option value="light">{t('浅色', 'Light')}</option><option value="dark">{t('深色', 'Dark')}</option>
        </select></FieldLabel>
        <FieldLabel title={t('列表密度', 'List density')}><select value={prefs.density} onChange={event => void setting({ density: event.target.value as Preferences['density'] })}>
          <option value="auto">{t('自动', 'Auto')}</option><option value="compact">{t('紧凑', 'Compact')}</option><option value="card">{t('卡片', 'Cards')}</option>
        </select></FieldLabel>
      </div>
      <div className="inline"><label className="check"><input type="checkbox" checked={prefs.glass} onChange={event => void setting({ glass: event.target.checked })} />{t('玻璃效果', 'Glass effect')}</label>
        <label className="check"><input type="checkbox" checked={prefs.motion} onChange={event => void setting({ motion: event.target.checked })} />{t('界面动效', 'Motion')}</label></div>
    </section>
    <WorkspaceSettings changeWorkspace={workspace} />
    <section className="settings-group"><h3>{t('首页模块', 'Home sections')}</h3>
      {prefs.home.map((entry, index) => <div className="management-row" key={entry.kind}>
        <label className="check"><input type="checkbox" checked={entry.enabled} onChange={event => void setting({ home: prefs.home.map(value => value.kind === entry.kind ? { ...value, enabled: event.target.checked } : value) })} />{names[entry.kind]}</label>
        <div className="inline"><input type="number" min="1" max="100" aria-label={names[entry.kind] + ' ' + t('显示数量', 'Visible count')} value={entry.limit}
          onChange={event => void setting({ home: prefs.home.map(value => value.kind === entry.kind ? { ...value, limit: Math.max(1, Math.min(100, Number(event.target.value))) } : value) })} />
          <button className="icon-button small" disabled={!index} aria-label={t('上移', 'Move up')} onClick={() => void setting({ home: reordered(prefs.home, index, -1) })}>↑</button>
          <button className="icon-button small" disabled={index === prefs.home.length - 1} aria-label={t('下移', 'Move down')} onClick={() => void setting({ home: reordered(prefs.home, index, 1) })}>↓</button></div>
      </div>)}
    </section>
    <section className="settings-group"><h3>{t('快捷键与指令', 'Keyboard and shortcuts')}</h3>
      <div className="inline actions"><button onClick={async () => {
        const current = await keys.catch(() => [])
        setKeyHint(current.find(key => key.name === 'open-replydesk')?.shortcut || t('组合键未分配，请手动选择。', 'No shortcut is assigned. Choose a shortcut in Chrome.'))
        void chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }).catch(() => {})
        setKeys(chrome.commands.getAll())
      }}>{t('在 Chrome 改键', 'Change shortcut in Chrome')}</button>{keyHint && <kbd>{keyHint}</kbd>}</div>
      <p className="hint">{t('若快捷键与系统或其它扩展冲突，可在工具栏直接打开侧栏。', 'If a shortcut is taken, open the side panel from the toolbar.')}</p>
      <div className="form-grid">
        <FieldLabel title={t('指令前缀', 'Shortcut prefix')}><input key={prefs.prefix} defaultValue={prefs.prefix} maxLength={4} onBlur={event => {
          if (event.target.value !== prefs.prefix) void setting({ prefix: event.target.value })
        }} /></FieldLabel>
        <FieldLabel title={t('触发方式', 'Trigger')}><select value={prefs.trigger} onChange={event => void setting({ trigger: event.target.value as Preferences['trigger'] })}>
          <option value="candidate">{t('Tab 或点击候选', 'Tab or click candidate')}</option><option value="space">{t('空格自动展开', 'Expand on Space')}</option>
        </select></FieldLabel>
      </div>
      <label className="check"><input type="checkbox" checked={prefs.instructions} onChange={event => void setting({ instructions: event.target.checked })} />{t('启用快捷指令', 'Enable shortcuts')}</label>
    </section>
    <section className="settings-group"><h3>{t('站点集成', 'Site integrations')}</h3>
      <FieldLabel title={t('站点', 'Site')}><select value={actualHost} onChange={event => selectSite(event.target.value)}>{sites.map(site => <option key={site}>{site}</option>)}</select></FieldLabel>
      <div className="inline actions"><button className="small" onClick={() => selectSite(actualHost)}>{t('查看 Chrome 授权', 'Check Chrome access')}</button>
        {access !== null && <span className={'status-chip ' + (access ? 'green' : '')}>{access ? t('已授权', 'Allowed') : t('未授权', 'Needs access')}</span>}
        {!isDefaultHost(actualHost) && <button className="link danger" onClick={async () => {
          try { await rpc({ kind: 'permission', host: actualHost, grant: false }); await app.refresh(); setAccess(null) } catch (error) { app.fail(error) }
        }}>{t('撤销授权', 'Revoke access')}</button>}</div>
      <div className="form-grid">
        <label className="check"><input type="checkbox" checked={current.enabled} onChange={event => setSite({ enabled: event.target.checked })} />{t('启用本站', 'Enable site')}</label>
        <label className="check"><input type="checkbox" checked={current.instructions} onChange={event => setSite({ instructions: event.target.checked })} />{t('启用本站指令', 'Enable site shortcuts')}</label>
        <label className="check"><input type="checkbox" checked={current.recommend} onChange={event => setSite({ recommend: event.target.checked })} />{t('推荐站点版本', 'Recommend site versions')}</label>
        <FieldLabel title={t('默认品牌', 'Default brand')}><select value={current.workspace ?? ''} onChange={event => setSite({ workspace: event.target.value || undefined })}>
          <option value="">{t('当前品牌', 'Current brand')}</option>{library.workspaces.map(value => <option value={value.id} key={value.id}>{brandName(value.name, t)}</option>)}</select></FieldLabel>
        <FieldLabel title={t('默认语言', 'Default language')}><select value={current.language ?? ''} onChange={event => setSite({ language: event.target.value as Language || undefined })}>
          <option value="">{t('沿用品牌', 'Use brand setting')}</option>{LANGUAGES.map(language => <option value={language} key={language}>{languageName(language, t)}</option>)}</select></FieldLabel>
        <FieldLabel title={t('默认语气', 'Default tone')}><select value={current.tone ?? ''} onChange={event => setSite({ tone: event.target.value as Tone || undefined })}>
          <option value="">{t('默认', 'Default')}</option>{TONES.map(tone => <option key={tone}>{tone}</option>)}</select></FieldLabel>
        <FieldLabel title={t('Enter 动作', 'Enter action')}><select value={current.enter} onChange={event => setSite({ enter: event.target.value as SitePreference['enter'] })}>
          <option value="smart">{t('智能插入', 'Smart insert')}</option><option value="copy">{t('复制', 'Copy')}</option><option value="preview">{t('预览', 'Preview')}</option>
        </select></FieldLabel>
      </div>
      <div className="inline actions"><input aria-label={t('其它网站域名', 'Other website hostname')} placeholder="example.com" value={host} onChange={event => setHost(event.target.value)} />
        <button onClick={() => void add()}>{t('授权此站', 'Allow this site')}</button></div>
    </section>
    <section className="settings-group"><h3>{t('数据与隐私', 'Data and privacy')}</h3>
      <div className="inline actions"><button onClick={backup}>{t('备份与恢复', 'Backup and restore')}</button>
        <button onClick={() => void app.mutate({ kind: 'searchHistory' }).then(() => app.refresh())}>{t('清空搜索历史', 'Clear search history')}</button></div>
      <label className="check"><input type="checkbox" checked={prefs.searchHistoryEnabled} onChange={event => void setting({ searchHistoryEnabled: event.target.checked })} />{t('保留本地搜索历史', 'Keep local search history')}</label>
      <label className="check"><input type="checkbox" checked={prefs.statsEnabled} onChange={event => void setting({ statsEnabled: event.target.checked })} />{t('本地用量统计', 'Local usage statistics')}</label>
      <div className="inline actions"><button onClick={() => setConfirm('recent')}>{t('清空最近使用', 'Clear recent activity')}</button><button onClick={() => setConfirm('stats')}>{t('清空本地用量', 'Clear local usage')}</button></div>
    </section>
    {confirm && <Dialog title={confirm === 'stats' ? t('清空本地用量', 'Clear local usage') : t('清空最近使用', 'Clear recent activity')} onClose={() => setConfirm(null)}>
      <button className="danger" onClick={async () => {
        if (await app.mutate({ kind: 'clearUsage', recentOnly: confirm === 'recent' })) setConfirm(null)
      }}>{t('确认清空', 'Clear')}</button>
    </Dialog>}
  </section>
}

export function Trash() {
  const app = useData()
  const { library, t, workspace } = app
  const [picked, setPicked] = useState<string[]>([])
  const [confirm, setConfirm] = useState<string[] | null>(null)
  const [folder, setFolder] = useState('')
  return <section>
    <h2>{t('回收站与撤销', 'Trash and undo')}</h2>
    <div className="inline actions">
      <select aria-label={t('原目录失效时的恢复位置', 'Restore location if original is missing')} value={folder} onChange={event => setFolder(event.target.value)}><FolderOptions workspace={workspace} /></select>
      <button className="primary" disabled={!picked.length} onClick={async () => { if (await app.mutate({ kind: 'restoreTrash', ids: picked, folder: folder || null })) setPicked([]) }}>{t('恢复所选', 'Restore selected')}</button>
      <button className="danger link" disabled={!picked.length} onClick={() => setConfirm(picked)}>{t('永久删除所选', 'Delete selected permanently')}</button>
      <button className="danger link" disabled={!library.trash.length} onClick={() => setConfirm(library.trash.map(entry => entry.id))}>{t('清空回收站', 'Empty trash')}</button>
    </div>
    {library.trash.slice().reverse().map(entry => <div key={entry.id} className="management-row">
      <label className="check"><input type="checkbox" checked={picked.includes(entry.id)} onChange={event => setPicked(event.target.checked ? [...picked, entry.id] : picked.filter(id => id !== entry.id))} />{entry.label}</label>
      <span className="subtle">{localDate(entry.at, t)} · {entry.changes.length}</span>
      <button className="link" onClick={() => void app.mutate({ kind: 'restoreTrash', ids: [entry.id], folder: folder || null })}>{t('恢复', 'Restore')}</button>
    </div>)}
    {!library.trash.length && <p className="hint">{t('回收站为空。', 'Trash is empty.')}</p>}
    <h3>{t('撤销中心', 'Undo history')}</h3>
    {library.operations.slice(-100).reverse().map(entry => <div key={entry.id} className="management-row">
      <div><strong>{entry.label}</strong><p className="hint">{localDate(entry.at, t)} · {entry.changes.length}</p></div>
      <button className="small" onClick={() => void app.mutate({ kind: entry.undone ? 'redo' : 'undo', id: entry.id })}>
        {entry.undone ? t('重做', 'Redo') : t('撤销', 'Undo')}</button>
    </div>)}
    {confirm && <Dialog title={t('永久删除', 'Delete permanently')} onClose={() => setConfirm(null)}>
      <p>{t('将永久删除选定记录及其回收内容。', 'Permanently delete the selected trash records.')} {confirm.length}</p>
      <button className="danger" onClick={async () => {
        if (await app.mutate({ kind: 'purge', ids: confirm })) { setConfirm(null); setPicked([]) }
      }}>{t('确认删除', 'Delete permanently')}</button>
    </Dialog>}
  </section>
}

export function Activity({ compact, limit, open }: { compact: boolean; limit?: number; open: (item: Item, variant: string) => void }) {
  const { library, workspace, t } = useData()
  const [scope, setScope] = useState('current')
  const [platform, setPlatform] = useState('')
  const [period, setPeriod] = useState(30)
  const rows = library.recent.filter(event => (scope === 'all' || event.workspace === (scope === 'current' ? workspace : scope)) &&
    (!platform || event.platform === platform) && (!period || Date.now() - event.at < period * DAY)).slice(0, limit)
  const itemList = new Map(library.items.map(item => [item.id, item]))
  const actionNames: Record<typeof ACTIONS[number], string> = { copy: t('复制', 'Copy'), insert: t('插入', 'Insert'), replace: t('替换', 'Replace'), expand: t('展开', 'Expand') }
  return <>
    {!compact && <div className="inline actions">
      <select aria-label={t('品牌范围', 'Brand scope')} value={scope} onChange={event => setScope(event.target.value)}>
        <option value="current">{t('当前品牌', 'Current brand')}</option><option value="all">{t('所有品牌', 'All brands')}</option>
        {library.workspaces.map(value => <option key={value.id} value={value.id}>{value.name}</option>)}</select>
      <select aria-label={t('平台', 'Platform')} value={platform} onChange={event => setPlatform(event.target.value)}>
        <option value="">{t('所有平台', 'All platforms')}</option>{['general', ...Object.values(HOSTS)].map(value => <option key={value} value={value}>{platformName(value, t)}</option>)}</select>
      <select aria-label={t('时间范围', 'Time range')} value={period} onChange={event => setPeriod(Number(event.target.value))}>
        <option value="1">{t('最近一天', 'Last day')}</option><option value="7">{t('最近 7 天', 'Last 7 days')}</option><option value="30">{t('最近 30 天', 'Last 30 days')}</option><option value="0">{t('任何时间', 'Any time')}</option>
      </select>
    </div>}
    {!rows.length && <p className="hint">{t('复制或插入话术后，会在这里显示记录。', 'Copied and inserted replies will appear here.')}</p>}
    {rows.map(event => {
      const item = itemList.get(event.item)
      return <div className="activity-row" key={event.id}><div><button className="link" disabled={!item} onClick={() => item && open(item, event.variant)}>{item?.title ?? t('已删除话术', 'Deleted reply')}</button>
        <span className="subtle">{library.workspaces.find(value => value.id === event.workspace)?.name} / {platformName(event.platform, t)} / {languageName(event.language, t)} / {event.tone}</span></div>
        <small>{actionNames[event.action]}<br />{localDate(event.at, t)}</small></div>
    })}
  </>
}

export function Stats({ limit }: { limit: number }) {
  const { library, workspace, t } = useData()
  const [days, setDays] = useState(30)
  const [platform, setPlatform] = useState('')
  const [scope, setScope] = useState(workspace)
  const base = new Date().toISOString().slice(0, 10)
  const since = (dayCount: number) => new Date(Date.parse(base) - (dayCount - 1) * DAY).toISOString().slice(0, 10)
  const keys = Array.from({ length: 30 }, (_, index) => since(30 - index))
  const buckets = library.usage.filter(entry => (!scope || entry.workspace === scope) && (!platform || entry.platform === platform))
  const selected = buckets.filter(entry => entry.day >= since(days))
  const month = new Set(buckets.filter(entry => entry.day.slice(0, 7) === base.slice(0, 7)).map(entry => entry.item)).size
  const byItem = new Map<string, number>()
  const byPlatform = new Map<string, number>()
  const trend = new Map<string, number>()
  for (const row of selected) {
    byItem.set(row.item, (byItem.get(row.item) ?? 0) + row.count)
    byPlatform.set(row.platform, (byPlatform.get(row.platform) ?? 0) + row.count)
  }
  for (const row of buckets) if (row.day >= keys[0]) trend.set(row.day, (trend.get(row.day) ?? 0) + row.count)
  const max = Math.max(1, ...trend.values())
  return <div className="stats">
    <div className="inline actions">
      <select aria-label={t('时间范围', 'Time range')} value={days} onChange={event => setDays(Number(event.target.value))}>
        <option value="1">{t('日', 'Day')}</option><option value="7">{t('周', 'Week')}</option><option value="30">{t('月', 'Month')}</option></select>
      <select aria-label={t('品牌', 'Brand')} value={scope} onChange={event => setScope(event.target.value)}><option value="">{t('所有品牌', 'All brands')}</option>
        {library.workspaces.map(value => <option key={value.id} value={value.id}>{value.name}</option>)}</select>
      <select aria-label={t('平台', 'Platform')} value={platform} onChange={event => setPlatform(event.target.value)}>
        <option value="">{t('所有平台', 'All platforms')}</option>{['general', ...Object.values(HOSTS)].map(value => <option key={value} value={value}>{platformName(value, t)}</option>)}</select>
    </div>
    <div className="stats-values">
      <div><strong>{library.items.filter(item => !scope || item.workspace === scope).length}</strong><span>{t('话术总数', 'Replies')}</span></div>
      <div><strong>{month}</strong><span>{t('本月用过', 'Used this month')}</span></div>
      <div><strong>{selected.reduce((sum, row) => sum + row.count, 0)}</strong><span>{t('成功调用', 'Completed actions')}</span></div>
    </div>
    <div className="trend" role="img" aria-label={t('近 30 天用量', 'Activity over 30 days') + ' · ' + keys.map(day => day + ' ' + (trend.get(day) ?? 0)).join(', ')}>
      {keys.map(day => <span key={day} title={day + ' · ' + (trend.get(day) ?? 0)} style={{ height: Math.max(4, (trend.get(day) ?? 0) / max * 100) + '%' }} />)}
    </div>
    <div className="inline spread subtle"><span>{t('近 30 天', 'Last 30 days')}</span><span>{keys.at(-1)}</span></div>
    {!!byPlatform.size && <div className="pills plain">{[...byPlatform].map(([value, count]) => <span key={value}>{platformName(value, t)} {count}</span>)}</div>}
    {[...byItem].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([id, count]) => <div key={id} className="activity-row"><span>{library.items.find(item => item.id === id)?.title ?? t('已删除话术', 'Deleted reply')}</span><strong>{count}</strong></div>)}
  </div>
}
