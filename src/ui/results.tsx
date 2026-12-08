import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import {
  FIELDS, emptyFilters, type Field, type Item, type SearchFilters, type Values, type Variable, type VariableValue, type Variant,
} from '../model.ts'
import { excerpt, highlight, variantEligible, type SearchResult } from '../search.ts'
import { blockText, hasConditions, recommendedVariant, renderTemplate, variantPreference } from '../template.ts'
import {
  Dialog, FieldLabel, brandName, errorText, labels, languageName, platformName, toneName, useData, useDraft,
} from './client.tsx'

type CommandAction = 'enter' | 'copy'
export type Registry = Map<string, (action: CommandAction) => void>

export function FilterBar({ filters, set, tags }: { filters: SearchFilters; set: (value: SearchFilters) => void; tags: string[] }) {
  const { t } = useData()
  function toggle<K extends 'languages' | 'platforms' | 'tones' | 'tags'>(key: K, entry: SearchFilters[K][number]) {
    const values = filters[key] as (typeof entry)[]
    set({ ...filters, [key]: values.includes(entry) ? values.filter(value => value !== entry) : [...values, entry] })
  }
  return <details className="filter-disclosure" open={Object.entries(filters).some(([key, value]) => key === 'kind' ? !!value : value.length > 0) || undefined}>
    <summary>{t('筛选结果', 'Filter results')}</summary>
    <div className="filter-grid">
      <div><span>{t('语言', 'Language')}</span><div className="pills">{labels.languages.map(language => <button type="button" key={language}
        aria-pressed={filters.languages.includes(language)} onClick={() => toggle('languages', language)}>{languageName(language, t)}</button>)}</div></div>
      <div><span>{t('平台', 'Platform')}</span><div className="pills">{labels.platforms.map(platform => <button type="button" key={platform}
        aria-pressed={filters.platforms.includes(platform)} onClick={() => toggle('platforms', platform)}>{platformName(platform, t)}</button>)}</div></div>
      <div><span>{t('语气', 'Tone')}</span><div className="pills">{labels.tones.map(tone => <button type="button" key={tone}
        aria-pressed={filters.tones.includes(tone)} onClick={() => toggle('tones', tone)}>{toneName(tone, t)}</button>)}</div></div>
      {!!tags.length && <div><span>{t('标签', 'Tags')}</span><div className="pills">{tags.map(tag => <button type="button" key={tag}
        aria-pressed={filters.tags.includes(tag)} onClick={() => toggle('tags', tag)}>{tag}</button>)}</div></div>}
      <div className="inline"><select aria-label={t('类型', 'Type')} value={filters.kind} onChange={event => set({ ...filters, kind: event.target.value as SearchFilters['kind'] })}>
        <option value="">{t('所有类型', 'All types')}</option><option value="ordinary">{t('普通话术', 'Plain reply')}</option><option value="template">{t('动态模板', 'Template')}</option>
      </select><button className="link" onClick={() => set(emptyFilters())}>{t('清除筛选', 'Clear filters')}</button></div>
    </div>
  </details>
}

function Highlight({ value, query }: { value: string; query: string }) {
  return highlight(value, query).map((part, index) => part.match ? <mark key={index}>{part.text}</mark> : <span key={index}>{part.text}</span>)
}

export function FieldName({ field }: { field: Field }) {
  const { t } = useData()
  return ({ subject: t('主题', 'Subject'), body: t('正文', 'Body'), signature: t('签名', 'Signature') })[field]
}

export function VariableInput({ variable, value, change, error, language }: {
  variable: Variable; value?: VariableValue; change: (value: VariableValue) => void; error?: string; language: Variant['language']
}) {
  const { t } = useData()
  const title = (variable.labels?.[language] || variable.label) + (variable.required ? ' *' : '')
  const id = 'field-' + variable.id
  const invalid = error ? 'true' : undefined
  const describedBy = error ? id + '-status' : undefined
  const text = typeof value === 'string' || typeof value === 'number' ? String(value) : ''
  let field
  if (variable.kind === 'single' || variable.kind === 'boolean') {
    const boolean = variable.kind === 'boolean'
    const optionList = boolean ? [{ id: 'true', label: t('是', 'Yes') }, { id: 'false', label: t('否', 'No') }] :
      (variable.options ?? []).map(option => ({ id: option.id, label: option.labels?.[language] || option.label }))
    field = <select id={id} value={boolean && typeof value === 'boolean' ? String(value) : text} aria-invalid={invalid} aria-describedby={describedBy}
      onChange={event => change(boolean && event.target.value ? event.target.value === 'true' : event.target.value)}>
      <option value="">{t('请选择', 'Choose')}</option>{optionList.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
    </select>
  } else if (variable.kind === 'multiple') {
    const chosen = Array.isArray(value) ? value : []
    return <fieldset className="choice-group" aria-describedby={describedBy}><legend>{title}</legend>
      {(variable.options ?? []).map(option => <label className="check" key={option.id}>
        <input type="checkbox" checked={chosen.includes(option.id)} onChange={event => change(event.target.checked ? [...chosen, option.id] : chosen.filter(id => id !== option.id))} />
        {option.labels?.[language] || option.label}
      </label>)}{error && <small className="error" id={describedBy}>{errorText(error, t)}</small>}
    </fieldset>
  } else if (variable.kind === 'multiline') {
    field = <textarea id={id} value={text} aria-invalid={invalid} aria-describedby={describedBy} rows={3} onChange={event => change(event.target.value)} />
  } else {
    const type = ({ number: 'number', date: 'date', phone: 'tel', url: 'url', email: 'email', text: 'text' } as const)[variable.kind]
    field = <input id={id} type={type} value={text} min={variable.min} max={variable.max} step="any" aria-invalid={invalid} aria-describedby={describedBy} onChange={event => change(event.target.value)} />
  }
  return <label className="field" htmlFor={id}><span>{title}</span>{field}{error && <small className="error" id={describedBy}>{errorText(error, t)}</small>}</label>
}

function TemplateForm({ item, variant, close, restart, inline }: { item: Item; variant: Variant; close: () => void; restart: () => void; inline: boolean }) {
  const app = useData()
  const { t, library, site } = app
  const [bound] = useState(site)
  const [busy, setBusy] = useState(false)
  const [started, setStarted] = useState(false)
  const container = useRef<HTMLDivElement>(null)
  const instance = bound.target?.id ?? ['manual', app.palette ? 'palette' : 'panel', bound.tab ?? 'local'].join(':')
  const key = ['form', item.workspace, item.id, variant.id, instance].join(':')
  const types = Object.fromEntries(item.variables.map(variable => [variable.id, variable.kind]))
  const draft = useDraft<{ revision: number; inputs: Values; types: typeof types }>(key, { revision: variant.rev, inputs: {}, types }, !!bound.target?.id)
  const result = useMemo(() => renderTemplate(item, variant, draft.value.inputs, library.modules), [item, variant, draft.value, library.modules])
  const email = variant.platform === 'gmail'
  const targetValid = bound.tab === site.tab && !!bound.target?.insert && bound.target.id === site.target?.id
  const revisionChanged = draft.value.revision !== variant.rev
  const contextChanged = bound.tab !== site.tab || bound.target?.id !== site.target?.id
  useEffect(() => {
    if (app.palette) container.current?.querySelector<HTMLElement>('input, textarea, select')?.focus()
  }, [app.palette])
  async function act(mode: 'copy' | 'insert' | 'replace', field: Field = 'body') {
    setStarted(true)
    if (!draft.loaded || !result.outputReady || revisionChanged) return
    setBusy(true)
    try {
      const done = mode === 'copy' ? await app.copy(item, variant, draft.value.inputs, field) :
        await app.deliver(item, variant, mode, draft.value.inputs, bound)
      if (done && mode !== 'copy') { await draft.clear(); close() }
    } finally { setBusy(false) }
  }
  const content = <div ref={container} className={inline ? 'template-form inline-form' : 'template-form'}>
    <div className="version-meta">{languageName(variant.language, t)} / {platformName(variant.platform, t)} / {toneName(variant.tone, t)}</div>
    {draft.hasPending && <button className="link" onClick={draft.resume}>{t('恢复上次手动填写', 'Resume previous manual draft')}</button>}
    <div className="hint" role="status">{draft.saveState === 'failed' ? t('本地草稿保存失败，请在关闭前复制填写结果。', 'Draft save failed. Copy the result before closing.') :
      draft.saveState === 'saved' ? t('已保存本次填写', 'Draft saved locally') :
      draft.restored ? t('已恢复本次填写', 'Draft restored') : null}</div>
    {contextChanged && <div className="notice">{t('网页输入框已切换。这份预览仍属于上一次填写。', 'The editor changed. This preview belongs to the previous form.')}
      {site.target?.insert && <button className="link" onClick={restart}>{t('在当前输入框重新填写', 'Start in the current editor')}</button>}</div>}
    {revisionChanged && <div className="notice error">
      {t('模板版本已更新，请核对字段和值。', 'This version changed. Review the fields and values.')}
      <button className="link" onClick={() => draft.update({ revision: variant.rev, types, inputs: Object.fromEntries(Object.entries(draft.value.inputs).filter(([id]) => !!types[id] && types[id] === draft.value.types[id])) })}>
        {t('采用当前版本', 'Review current version')}
      </button>
    </div>}
    <div className="form-preview-grid">
      <div>{result.visibleFields.map(variable => <VariableInput key={variable.id} variable={variable}
        value={Object.hasOwn(draft.value.inputs, variable.id) ? draft.value.inputs[variable.id] : variable.defaultValue}
        change={value => { setStarted(true); draft.update({ ...draft.value, inputs: { ...draft.value.inputs, [variable.id]: value } }) }}
        error={started ? result.fieldErrors[variable.id] : undefined} language={variant.language} />)}</div>
      <div aria-live="polite">
        {result.diagnostics.map(diagnostic => <p key={diagnostic} className="notice error">{errorText(diagnostic, t)}</p>)}
        {(email ? ['subject', 'body', 'signature'] as const : ['body'] as const).map(field =>
          <div key={field} className="preview-field">
            <div className="inline spread"><strong>{email ? <FieldName field={field} /> : t('预览', 'Preview')}</strong>
              {email && field !== 'body' && <button className="link" disabled={busy || !result.outputReady || !result.fields[field].trim() || revisionChanged} onClick={() => void act('copy', field)}>{t('复制', 'Copy')}</button>}</div>
            <div className="reply-text">{result.fields[field] || '—'}</div>
          </div>)}
      </div>
    </div>
    <div className="inline actions">
      <button disabled={!result.outputReady || revisionChanged || !result.fields.body.trim() || busy} onClick={() => void act('copy')}>{t('复制正文', 'Copy body')}</button>
      <button className="primary" disabled={!result.outputReady || revisionChanged || !targetValid || busy || !result.fields.body.trim()} onClick={() => void act('insert')}>{t('插入', 'Insert')}</button>
      <button disabled={!result.outputReady || revisionChanged || !targetValid || !bound.target?.replace || busy} onClick={() => void act('replace')}>{t('替换选区', 'Replace selection')}</button>
      {inline && <button className="link" onClick={close}>{t('收起', 'Close')}</button>}
    </div>
  </div>
  if (inline || app.palette) return content
  return <Dialog title={item.title} onClose={close} wide>{content}</Dialog>
}

export function ResultCard({ row, query = '', filters = emptyFilters(), compact, active = false, registry, auto, pinOps }: {
  row: SearchResult; query?: string; filters?: SearchFilters; compact: boolean; active?: boolean; registry?: Registry
  auto?: { variant?: string }; pinOps?: { up?: () => void; down?: () => void; drop: (id: string) => void }
}) {
  const app = useData()
  const { item } = row
  const { library, site, t, palette } = app
  const [manual, setManual] = useState(auto?.variant ?? '')
  const [expanded, setExpanded] = useState(!!auto)
  const [filling, setFilling] = useState(!!auto && item.kind === 'template')
  const [formInstance, setFormInstance] = useState(0)
  const [busy, setBusy] = useState(false)
  const [copyStatus, setCopyStatus] = useState(false)
  const card = useRef<HTMLElement>(null)
  const versionSelect = useRef<HTMLSelectElement>(null)
  const candidates = item.variants.filter(variant => variantEligible(variant, filters))
  const preference = variantPreference(library, item, site.preference)
  const matched = candidates.filter(value => row.matchedVariants.includes(value.id))
  const constrained = matched.length < item.variants.length
  const matchLanguage = constrained && matched.every(value => value.language === matched[0]?.language) ? matched[0]?.language : undefined
  const suggested = recommendedVariant({ id: item.id, variants: matched }, site.platform,
    matchLanguage ?? preference.language, preference.tone, site.preference.recommend, library.recent)
  const chosen = candidates.find(value => value.id === manual)
  const variant = chosen ?? suggested ?? (constrained && matched.length === 1 ? matched[0] : undefined)
  const actual = variant ?? row.variant
  const templated = item.kind === 'template'
  const showPreview = expanded || (!compact && !templated)
  const mail = actual.platform === 'gmail'
  const outgoing = variant && !templated ? blockText(variant.fields.body) : ''
  const clipboard = (field: Field = 'body') => {
    if (!variant) { setExpanded(true); window.setTimeout(() => versionSelect.current?.focus(), 0); return }
    if (templated) { setFilling(true); return }
    setBusy(true)
    void app.copy(item, variant, {}, field).then(done => {
      if (done) { setCopyStatus(true); window.setTimeout(() => setCopyStatus(false), 1800) }
    }).finally(() => setBusy(false))
  }
  function activate(action: CommandAction) {
    if (busy) return
    if (!variant) {
      setExpanded(true)
      window.setTimeout(() => versionSelect.current?.focus(), 0)
      return
    }
    if (templated) {
      setExpanded(true)
      setManual(variant.id)
      setFilling(true)
      return
    }
    if (action === 'copy' || site.preference.enter === 'copy') { clipboard(); return }
    if (site.preference.enter === 'preview') { setExpanded(true); card.current?.focus(); return }
    if (site.target?.insert) { void app.deliver(item, variant, 'insert'); return }
    void app.copy(item, variant).then(done => { if (done) app.notice(t('未找到可用输入框，已复制。', 'No editor found. Reply copied.')) })
  }
  useEffect(() => {
    registry?.set(item.id, activate)
    return () => { registry?.delete(item.id) }
  })
  useEffect(() => { if (active && registry) card.current?.scrollIntoView({ block: 'nearest' }) }, [active, registry])
  const meta = [brandName(row.brand, t), row.path, languageName(actual.language, t), platformName(actual.platform, t), toneName(actual.tone, t)].filter(Boolean).join(' / ')
  return <article ref={card} tabIndex={-1} className={'reply-card ' + (compact ? 'compact' : 'full') + (active ? ' selected' : '')}
    aria-label={item.title} onDragOver={event => { if (pinOps) event.preventDefault() }} onDrop={event => {
      if (!pinOps) return
      event.preventDefault()
      const id = event.dataTransfer.getData('application/replydesk-pin')
      if (id && id !== item.id) pinOps.drop(id)
    }}>
    <div className="reply-head">
      <button className="reply-title" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <Highlight value={item.title} query={query} /> <span aria-hidden="true">{expanded ? '⌃' : '›'}</span>
      </button>
      {!palette && <div className="row-icons">
        {pinOps && <span className="drag-handle" draggable onDragStart={event => event.dataTransfer.setData('application/replydesk-pin', item.id)} aria-hidden="true">⠿</span>}
        {pinOps?.up && <button className="icon-button small" aria-label={t('向上调整置顶', 'Move pinned reply up')} onClick={pinOps.up}>↑</button>}
        {pinOps?.down && <button className="icon-button small" aria-label={t('向下调整置顶', 'Move pinned reply down')} onClick={pinOps.down}>↓</button>}
        <button className="icon-button small" aria-label={t('收藏', 'Favorite')} aria-pressed={item.favorite} onClick={() => void app.mutate({ kind: 'flag', flag: 'favorite', id: item.id, rev: item.rev, value: !item.favorite })}>{item.favorite ? '★' : '☆'}</button>
      </div>}
    </div>
    <div className="version-meta">{variant ? meta : [brandName(row.brand, t), row.path, t('请选择版本', 'Choose a version')].filter(Boolean).join(' / ')}</div>
    {!!row.names.length && <div className="commands-line">{row.names.map(name => <kbd key={name}>{library.preferences.prefix + name}</kbd>)}</div>}
    {query && !showPreview && <>
      {item.reference && <p className="match-snippet"><b>{t('内部参考', 'Reference')}</b> <Highlight value={excerpt(item.reference, query)} query={query} /></p>}
      {outgoing && <p className="outgoing-snippet"><b>{t('正文', 'Body')}</b> <Highlight value={excerpt(outgoing, query)} query={query} /></p>}
    </>}
    {showPreview && <>
      {expanded && <FieldLabel title={t('话术版本', 'Reply version')}><select ref={versionSelect} value={variant?.id ?? ''} onChange={event => { setManual(event.target.value); setFilling(false) }}>
        {!variant && <option value="">{t('选择话术版本', 'Choose a reply version')}</option>}
        {candidates.map(value => <option value={value.id} key={value.id}>{[languageName(value.language, t), platformName(value.platform, t), toneName(value.tone, t)].join(' / ')}</option>)}
      </select></FieldLabel>}
      {item.reference && <p className="reference"><b>{t('内部参考', 'Reference')}</b> <Highlight value={item.reference} query={query} /></p>}
      {!templated && variant && (mail ? ['subject', 'body', 'signature'] as const : ['body'] as const).map(field => {
        const body = blockText(variant.fields[field])
        return body ? <div className="preview-field" key={field}>
          {mail && <div className="inline spread"><strong><FieldName field={field} /></strong>
            {field !== 'body' && <button className="link" onClick={() => clipboard(field)}>{t('复制', 'Copy')}</button>}</div>}
          <div className="reply-text"><Highlight value={body} query={query} /></div>
        </div> : null
      })}
      {!!item.tags.length && <div className="tag-list">{item.tags.map(tag => <span key={tag}>{tag}</span>)}</div>}
    </>}
    {!filling && <div className="inline actions">
      {templated ? <button className="primary small" onClick={() => activate('enter')}>{t('填写模板', 'Fill template')}</button> :
        <><button className="small copy-button" disabled={busy} onClick={() => clipboard()}>{copyStatus ? t('已复制', 'Copied') : t('复制', 'Copy')}</button>
          <button className="small primary" disabled={!variant || !site.target?.insert} onClick={() => variant && void app.deliver(item, variant, 'insert')}>{t('插入', 'Insert')}</button>
          {expanded && <button className="small" disabled={!variant || !site.target?.replace} onClick={() => variant && void app.deliver(item, variant, 'replace')}>{t('替换选区', 'Replace selection')}</button>}</>}
      {expanded && !palette && <>
        <button className="link" onClick={() => app.edit(item, templated)}>{t('编辑', 'Edit')}</button>
        <button className="link" onClick={() => void app.mutate({ kind: 'flag', flag: 'pin', id: item.id, rev: item.rev, value: item.pin === null })}>
          {item.pin === null ? t('置顶', 'Pin') : t('取消置顶', 'Unpin')}</button>
      </>}
    </div>}
    {filling && variant && templated && <TemplateForm key={variant.id + ':' + formInstance} item={item} variant={variant} close={() => setFilling(false)}
      restart={() => setFormInstance(value => value + 1)} inline={item.variables.length <= 2 && !hasConditions(item, variant)} />}
  </article>
}

export function moveKeyboard(event: KeyboardEvent, active: number, rows: SearchResult[], setActive: (value: number) => void, registry: Registry) {
  if (event.nativeEvent.isComposing) return
  if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && rows.length) {
    event.preventDefault()
    setActive((active + (event.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length)
  }
  if (event.key === 'Enter' && rows[active]) {
    event.preventDefault()
    event.stopPropagation()
    registry.get(rows[active].item.id)?.(event.ctrlKey || event.metaKey ? 'copy' : 'enter')
  }
}
