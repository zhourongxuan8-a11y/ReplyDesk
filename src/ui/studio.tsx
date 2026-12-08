import { useMemo, useState } from 'react'
import {
  FIELDS, KINDS, PLATFORMS, TONES, newItem, newVariant, textBlock, uid,
  type Block, type Comparator, type EditorState, type Field, type Item, type Platform, type ReplyModule,
  type Rule, type TestRule, type Tone, type Values, type Variable, type VariableKind, type Variant,
} from '../model.ts'
import { blockText, currentModule, detachModule, operators, renderTemplate } from '../template.ts'
import { FieldLabel, Dialog, SelectLanguage, errorText, headline, languageName, localDate, platformName, toneName, useData, useDraft, type T } from './client.tsx'
import { FieldName, VariableInput } from './results.tsx'
import { createStarter, starters } from '../starters.ts'

const kindName = (kind: VariableKind, t: T) => ({
  text: t('单行文本', 'Text'), multiline: t('多行文本', 'Paragraph'), single: t('单选', 'Single choice'), multiple: t('多选', 'Multiple choice'),
  number: t('数字', 'Number'), date: t('日期', 'Date'), boolean: t('布尔开关', 'Yes or no'), email: t('邮箱', 'Email'),
  phone: t('电话', 'Phone'), url: 'URL',
})[kind]
const opName = (op: Comparator, t: T) => ({
  filled: t('已填写', 'Is filled'), empty: t('未填写', 'Is empty'), eq: t('等于', 'Equals'), neq: t('不等于', 'Does not equal'),
  contains: t('包含', 'Contains'), gt: t('大于', 'Greater than'), gte: t('大于等于', 'At least'), lt: t('小于', 'Less than'),
  lte: t('小于等于', 'At most'), anyOf: t('包含任一', 'Contains any'), allOf: t('包含全部', 'Contains all'), noneOf: t('不含任意', 'Contains none'),
})[op]
const basicRule = (variables: Variable[]): Rule => ({ varId: variables[0]?.id ?? '', op: 'filled' })
const draftVariable = (variables: Variable[]): Variable => {
  let index = variables.length + 1
  while (variables.some(variable => variable.key === 'field_' + index)) index++
  return { id: uid(), key: 'field_' + index, label: 'field_' + index, kind: 'text', required: true }
}
export function reordered<TValue>(list: TValue[], index: number, direction: number) {
  const next = [...list]
  const position = index + direction
  if (position < 0 || position >= next.length) return next
  const item = next[index]
  next[index] = next[position]
  next[position] = item
  return next
}

function OrderButtons({ index, length, move }: { index: number; length: number; move: (direction: number) => void }) {
  const { t } = useData()
  return <div className="inline">
    <button type="button" className="icon-button small" disabled={!index} aria-label={t('上移', 'Move up')} onClick={() => move(-1)}>↑</button>
    <button type="button" className="icon-button small" disabled={index === length - 1} aria-label={t('下移', 'Move down')} onClick={() => move(1)}>↓</button>
  </div>
}

function RuleEditor({ rule, variables, update, depth = 1 }: { rule: Rule; variables: Variable[]; update: (rule: Rule) => void; depth?: number }) {
  const { t } = useData()
  if ('logic' in rule) return <fieldset className="rule-group">
    <legend>{t('条件组', 'Condition group')}</legend>
    <label className="inline"><span>{t('组的关系', 'Match')}</span><select value={rule.logic} onChange={event => update({ ...rule, logic: event.target.value as typeof rule.logic })}>
      <option value="all">ALL {t('组内全部', 'All in group')}</option><option value="any">ANY {t('组内任一', 'Any in group')}</option>
      <option value="and">AND {t('连接条件组', 'Combine groups')}</option><option value="or">OR {t('连接条件组', 'Combine groups')}</option>
    </select></label>
    {rule.rules.map((child, index) => <div key={index} className="rule-child">
      <div className="inline spread"><OrderButtons index={index} length={rule.rules.length} move={direction => update({ ...rule, rules: reordered(rule.rules, index, direction) })} />
        <button className="link" onClick={() => update({ ...rule, rules: rule.rules.filter((_, position) => position !== index) })}>{t('移除条件', 'Remove condition')}</button></div>
      <RuleEditor rule={child} variables={variables} depth={depth + 1} update={value => update({ ...rule, rules: rule.rules.map((entry, position) => position === index ? value : entry) })} />
    </div>)}
    <div className="inline actions"><button className="small" onClick={() => update({ ...rule, rules: [...rule.rules, basicRule(variables)] })}>{t('加条件', 'Add condition')}</button>
      <button className="small" disabled={depth >= 4} onClick={() => update({ ...rule, rules: [...rule.rules, { logic: 'all', rules: [basicRule(variables)] }] })}>{t('加分组', 'Add group')}</button></div>
  </fieldset>
  const variable = variables.find(value => value.id === rule.varId)
  const opts = operators(variable?.kind ?? 'text')
  const certain = rule.op !== 'filled' && rule.op !== 'empty'
  const raw = rule.value === undefined ? '' : String(rule.value)
  function setValue(value: TestRule['value']) { update({ ...rule, value }) }
  return <div className="rule-leaf">
    <select aria-label={t('条件变量', 'Condition field')} value={rule.varId} onChange={event => update({ varId: event.target.value, op: 'filled' })}>
      {!variable && <option value="">{t('选择字段', 'Choose a field')}</option>}{variables.map(field => <option key={field.id} value={field.id}>{field.label}</option>)}
    </select>
    <select aria-label={t('比较方式', 'Comparison')} value={rule.op} onChange={event => update({ ...rule, op: event.target.value as Comparator, value: undefined })}>
      {opts.map(op => <option key={op} value={op}>{opName(op, t)}</option>)}
    </select>
    {certain && variable?.kind === 'boolean' && <select aria-label={t('比较值', 'Comparison value')} value={raw} onChange={event => setValue(event.target.value ? event.target.value === 'true' : undefined)}>
      <option value="">{t('选择值', 'Choose a value')}</option><option value="true">{t('是', 'Yes')}</option><option value="false">{t('否', 'No')}</option>
    </select>}
    {certain && variable?.kind === 'single' && <select aria-label={t('比较值', 'Comparison value')} value={raw} onChange={event => setValue(event.target.value)}>
      <option value="">{t('选择值', 'Choose a value')}</option>{variable.options?.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
    </select>}
    {certain && variable?.kind === 'multiple' && <select multiple aria-label={t('比较值', 'Comparison value')} value={Array.isArray(rule.value) ? rule.value : []}
      onChange={event => setValue([...event.target.selectedOptions].map(option => option.value))}>{variable.options?.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}</select>}
    {certain && !['single', 'multiple', 'boolean'].includes(variable?.kind ?? '') && <input aria-label={t('比较值', 'Comparison value')} type={variable?.kind === 'date' ? 'date' : variable?.kind === 'number' ? 'number' : 'text'} value={raw}
      onChange={event => setValue(variable?.kind === 'number' && event.target.value ? Number(event.target.value) : event.target.value)} />}
    {depth <= 4 && <button className="link" onClick={() => update({ logic: 'all', rules: [rule] })}>{t('放入分组', 'Group condition')}</button>}
  </div>
}

export function BlocksEditor({ blocks, variables, modules, update, advanced = true, depth = 0 }: {
  blocks: Block[]; variables: Variable[]; modules: ReplyModule[]; update: (blocks: Block[]) => void; advanced?: boolean; depth?: number
}) {
  const { t, fail } = useData()
  const [moduleId, setModuleId] = useState('')
  const [variableKey, setVariableKey] = useState('')
  function set(index: number, values: Block[]) { update([...blocks.slice(0, index), ...values, ...blocks.slice(index + 1)]) }
  function moduleBlock() {
    const module = modules.find(value => value.id === moduleId)
    if (!module) return
    const revision = currentModule(module)
    const bindings = Object.fromEntries(revision.keys.map(key => [key, variables.find(variable => variable.key === key)?.id ?? '']))
    return { type: 'module', moduleId, moduleRev: revision.rev, bindings } as const
  }
  return <div className="blocks">
    {blocks.map((block, index) => <div className={'block-editor ' + block.type} key={index}>
      <div className="inline spread">
        <span className="block-kind">{block.type === 'text' ? t('文本', 'Text') : block.type === 'module' ? t('模块引用', 'Linked module') : t('条件内容', 'Conditional content')}</span>
        <div className="inline"><OrderButtons index={index} length={blocks.length} move={direction => update(reordered(blocks, index, direction))} />
          <button className="icon-button small" aria-label={t('移除内容块', 'Remove block')} onClick={() => set(index, [])}>×</button></div>
      </div>
      {block.type === 'text' && <textarea aria-label={t('文本', 'Text')} rows={4} value={block.text} onChange={event => set(index, [textBlock(event.target.value)])} />}
      {block.type === 'module' && <>
        <div className="inline spread">
          <strong>{modules.find(module => module.id === block.moduleId)?.title ?? t('缺失模块', 'Missing module')} · v{block.moduleRev}</strong>
          <button className="link" onClick={() => { try { set(index, detachModule(block, modules, variables)) } catch (error) { fail(error) } }}>{t('解除关联并保留内容', 'Detach and keep content')}</button>
        </div>
        {Object.entries(block.bindings).map(([key, id]) => <FieldLabel key={key} title={'{' + key + '}'}>
          <select value={id} onChange={event => set(index, [{ ...block, bindings: { ...block.bindings, [key]: event.target.value } }])}>
            <option value="">{t('绑定模板变量', 'Bind a template field')}</option>
            {variables.map(variable => <option key={variable.id} value={variable.id}>{variable.label}</option>)}
          </select></FieldLabel>)}
      </>}
      {block.type === 'branch' && <>
        {block.branches.map((branch, branchIndex) => <fieldset className="branch" key={branchIndex}>
          <legend>{branchIndex ? 'ELSE IF' : 'IF'}</legend>
          <div className="inline spread"><OrderButtons index={branchIndex} length={block.branches.length} move={direction => set(index, [{ ...block, branches: reordered(block.branches, branchIndex, direction) }])} />
            <button className="link" disabled={block.branches.length === 1} onClick={() => set(index, [{ ...block, branches: block.branches.filter((_, position) => position !== branchIndex) }])}>{t('移除分支', 'Remove branch')}</button></div>
          <RuleEditor rule={branch.when} variables={variables} update={when => set(index, [{ ...block, branches: block.branches.map((entry, position) => position === branchIndex ? { ...entry, when } : entry) }])} />
          <BlocksEditor blocks={branch.blocks} variables={variables} modules={modules} depth={depth + 1}
            update={next => set(index, [{ ...block, branches: block.branches.map((entry, position) => position === branchIndex ? { ...entry, blocks: next } : entry) }])} />
        </fieldset>)}
        <button className="small" disabled={block.branches.length >= 10} onClick={() => set(index, [{ ...block, branches: [...block.branches, { when: basicRule(variables), blocks: [textBlock('')] }] }])}>+ ELSE IF</button>
        <details><summary>ELSE</summary><BlocksEditor blocks={block.otherwise} variables={variables} modules={modules} depth={depth + 1}
          update={otherwise => set(index, [{ ...block, otherwise }])} /></details>
      </>}
    </div>)}
    <div className="inline actions">
      <button className="small" onClick={() => update([...blocks, textBlock('')])}>{t('加文本', 'Add text')}</button>
      {advanced && <button className="small" disabled={!variables.length || depth >= 4} onClick={() => update([...blocks, { type: 'branch', branches: [{ when: basicRule(variables), blocks: [textBlock('')] }], otherwise: [] }])}>{t('加条件内容', 'Add conditional content')}</button>}
      {advanced && !!variables.length && <><select value={variableKey} aria-label={t('插入变量', 'Insert field')} onChange={event => setVariableKey(event.target.value)}>
        <option value="">{t('插入变量', 'Insert field')}</option>{variables.map(variable => <option key={variable.id} value={variable.key}>{variable.label}</option>)}</select>
        <button className="small" disabled={!variableKey} onClick={() => {
          const last = blocks.at(-1)
          const token = '{' + variableKey + '}'
          if (last?.type === 'text') set(blocks.length - 1, [textBlock(last.text + token)])
          else update([...blocks, textBlock(token)])
        }}>{t('加入', 'Add')}</button></>}
      {advanced && !!modules.length && <><select value={moduleId} aria-label={t('选择模块', 'Choose a module')} onChange={event => setModuleId(event.target.value)}>
        <option value="">{t('选择模块', 'Choose a module')}</option>{modules.map(module => <option key={module.id} value={module.id}>{module.title}</option>)}</select>
        <button className="small" disabled={!moduleId} onClick={() => { const link = moduleBlock(); if (link) update([...blocks, link]) }}>{t('关联', 'Link')}</button>
        <button className="small" disabled={!moduleId} onClick={() => {
          const link = moduleBlock()
          if (!link) return
          if (Object.values(link.bindings).some(value => !value)) { fail('MODULE_BINDINGS'); return }
          try { update([...blocks, ...detachModule(link, modules, variables)]) } catch (error) { fail(error) }
        }}>{t('复制模块', 'Copy module')}</button></>}
    </div>
  </div>
}

function VariablesEditor({ variables, update }: { variables: Variable[]; update: (value: Variable[]) => void }) {
  const { t } = useData()
  function set(index: number, value: Variable) { update(variables.map((entry, position) => position === index ? value : entry)) }
  return <div className="variables">
    {variables.map((variable, index) => <details key={variable.id} className="surface variable-box">
      <summary>{variable.label} <code>{'{' + variable.key + '}'}</code></summary>
      <div className="form-grid">
        <FieldLabel title={t('标签', 'Label')}><input value={variable.label} onChange={event => set(index, { ...variable, label: event.target.value })} /></FieldLabel>
        <FieldLabel title={t('变量键', 'Field key')}><input value={variable.key} onChange={event => set(index, { ...variable, key: event.target.value })} /></FieldLabel>
        <FieldLabel title={t('字段类型', 'Field type')}><select value={variable.kind} onChange={event => set(index, {
          ...variable, kind: event.target.value as VariableKind, defaultValue: undefined,
        })}>{KINDS.map(kind => <option value={kind} key={kind}>{kindName(kind, t)}</option>)}</select></FieldLabel>
        <label className="check"><input type="checkbox" checked={variable.required} onChange={event => set(index, { ...variable, required: event.target.checked })} />{t('可见时必填', 'Required when visible')}</label>
      </div>
      {(variable.kind === 'single' || variable.kind === 'multiple') && <OptionEditor variable={variable} update={value => set(index, value)} />}
      {variable.kind === 'number' && <div className="form-grid">{(['min', 'max', 'decimals'] as const).map((key, position) =>
        <FieldLabel key={key} title={[[t('最小值', 'Minimum'), t('最大值', 'Maximum'), t('小数位上限', 'Decimal places')][position]][0]}>
          <input type="number" value={variable[key] ?? ''} onChange={event => set(index, { ...variable, [key]: event.target.value === '' ? undefined : Number(event.target.value) })} />
        </FieldLabel>)}</div>}
      <details><summary>{t('默认值与多语言标签', 'Default value and localized labels')}</summary>
        <VariableInput variable={{ ...variable, id: 'default-' + variable.id, label: t('默认值', 'Default value'), required: false, labels: undefined }} language="en-US"
          value={variable.defaultValue} change={defaultValue => set(index, { ...variable, defaultValue })} />
        <div className="form-grid">{(['en-US', 'es', 'zh-CN'] as const).map(language => <FieldLabel key={language} title={languageName(language, t)}>
          <input value={variable.labels?.[language] ?? ''} onChange={event => set(index, { ...variable, labels: { ...variable.labels, [language]: event.target.value } })} />
        </FieldLabel>)}</div>
      </details>
      <div className="inline spread"><label className="check"><input type="checkbox" checked={!!variable.visibleWhen}
        onChange={event => set(index, { ...variable, visibleWhen: event.target.checked ? basicRule(variables.filter(value => value.id !== variable.id)) : undefined })} />{t('按条件显示', 'Show conditionally')}</label>
        <button className="link" onClick={() => update(variables.filter(value => value.id !== variable.id))}>{t('移除变量', 'Remove variable')}</button></div>
      {variable.visibleWhen && <RuleEditor rule={variable.visibleWhen} variables={variables.filter(value => value.id !== variable.id)}
        update={visibleWhen => set(index, { ...variable, visibleWhen })} />}
    </details>)}
    <button className="small" onClick={() => update([...variables, draftVariable(variables)])}>{t('新增变量', 'New field')}</button>
  </div>
}

function OptionEditor({ variable, update }: { variable: Variable; update: (value: Variable) => void }) {
  const { t } = useData()
  const options = variable.options ?? []
  return <div className="choice-group">
    {options.map((option, position) => <div key={option.id} className="inline">
      <input aria-label={t('选项标签', 'Choice label')} value={option.label} onChange={event => update({ ...variable, options: options.map((entry, index) => index === position ? { ...entry, label: event.target.value } : entry) })} />
      <OrderButtons index={position} length={options.length} move={direction => update({ ...variable, options: reordered(options, position, direction) })} />
      <button className="icon-button small" aria-label={t('移除选项', 'Remove choice')} onClick={() => update({ ...variable, options: options.filter(entry => entry.id !== option.id) })}>×</button>
    </div>)}
    <button className="small" onClick={() => update({ ...variable, options: [...options, { id: uid(), label: '' }] })}>{t('添加选项', 'Add choice')}</button>
  </div>
}

export function Studio({ spec, close }: { spec: EditorState; close: () => void }) {
  const app = useData()
  const { library, t } = app
  const original = library.items.find(item => item.id === spec.item)
  const workspace = library.workspaces.find(entry => entry.id === spec.workspace)
  const [initial] = useState(() => original ?? newItem(spec.workspace, spec.folder, spec.advanced ? workspace?.language ?? 'en-US' : 'en-US', spec.kind))
  const draft = useDraft<Item & { quickShortcut?: string }>(spec.key, initial)
  const { quickShortcut, ...item } = draft.value
  const [advanced, setAdvanced] = useState(spec.advanced || item.kind === 'template')
  const [variantId, setVariantId] = useState('')
  const [field, setField] = useState<Field>('body')
  const [values, setValues] = useState<Values>({})
  const [note, setNote] = useState('')
  const [compare, setCompare] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmTrash, setConfirmTrash] = useState(false)
  const [newVariantKey, setNewVariantKey] = useState(false)
  const variant = item.variants.find(entry => entry.id === variantId) ?? item.variants[0]
  const latest = original?.variants.find(entry => entry.id === variant.id)
  const snapshot = latest?.history.find(entry => entry.id === compare)
  const modules = library.modules.filter(module => module.workspace === item.workspace)
  const rendered = useMemo(() => renderTemplate(item, variant, values, library.modules), [item, variant, values, library.modules])
  const conflict = !!original && original.rev !== item.rev

  function updateVariant(next: Variant) {
    draft.update({ ...draft.value, variants: item.variants.map(entry => entry.id === next.id ? next : entry) })
  }
  async function save(snapshotCurrent = false) {
    setBusy(true)
    try {
      const done = await app.mutate({ kind: 'item', record: { ...item, title: headline(item.title) }, quickShortcut: quickShortcut || undefined,
        note: note || undefined, snapshotVariant: snapshotCurrent ? variant.id : undefined })
      if (done) {
        await draft.clear()
        app.notice(t(snapshotCurrent ? '快照已保存。' : '已保存到话术库。', snapshotCurrent ? 'Snapshot saved.' : 'Saved to your library.'))
        close()
      }
    } finally { setBusy(false) }
  }

  function addVariant(clone: boolean) {
    if (!newVariantKey) { setNewVariantKey(true); return }
    const used = new Set(item.variants.map(value => [value.language, value.platform, value.tone].join('/')))
    const fresh = newVariant(variant.language)
    const choices = [variant.language, ...(['en-US', 'es', 'zh-CN'] as const).filter(language => language !== variant.language)]
      .flatMap(language => PLATFORMS.flatMap(platform => TONES.map(tone => ({ language, platform, tone }))))
    const combination = choices.find(value => !used.has([value.language, value.platform, value.tone].join('/')))
    if (!combination) { app.fail('VARIANT_CONFLICT'); return }
    const next = { ...fresh, ...combination, fields: clone ? structuredClone(variant.fields) : fresh.fields }
    draft.update({ ...draft.value, variants: [...item.variants, next] })
    setVariantId(next.id)
    setCompare('')
    setNewVariantKey(false)
  }

  const ordinary = item.kind === 'ordinary'
  return <Dialog title={advanced ? t('模板工作室', 'Template Studio') : original ? t('编辑话术', 'Edit reply') : t('快速新增', 'Quick Add')} onClose={close} wide={advanced}>
    {!original && !ordinary && draft.loaded && !draft.restored && draft.saveState === 'idle' &&
      <FieldLabel title={t('从商务场景起草', 'Start from a business scenario')}><select value="" onChange={event => {
        const starter = starters[Number(event.target.value)]
        if (event.target.value && starter) draft.update(createStarter(starter, spec.workspace, spec.folder, workspace?.language ?? 'en-US', library.preferences.uiLanguage === 'en'))
      }}>
        <option value="">{t('空白模板', 'Blank template')}</option>
        {starters.map((starter, index) => <option key={index} value={index}>{t(...starter.title)}</option>)}
      </select></FieldLabel>}
    {draft.restored && <p className="hint">{t('已恢复本地草稿', 'Local draft restored')}</p>}
    {conflict && <div className="notice error">{t('正式版本已更新。可以保留草稿，或加载正式版本继续编辑。', 'The published version changed. Keep this draft or load the published version.')}
      <button className="link" onClick={() => original && draft.update(original)}>{t('加载正式版本', 'Load published version')}</button></div>}
    <FieldLabel title={t('标题', 'Title')}><input autoFocus value={item.title} maxLength={160} onChange={event => draft.update({ ...draft.value, title: event.target.value })} /></FieldLabel>
    <FieldLabel title={t('中文参考', 'Chinese reference')}><textarea rows={2} value={item.reference} onChange={event => draft.update({ ...draft.value, reference: event.target.value })} /></FieldLabel>
    {!advanced && <FieldLabel title={!original || variant.language === 'en-US' ? t('英文正文', 'English body') : t('正文', 'Body')}>
      <textarea aria-label={!original || variant.language === 'en-US' ? t('英文正文', 'English body') : t('正文', 'Body')} rows={6} value={blockText(variant.fields.body)} onChange={event => updateVariant({ ...variant, fields: { ...variant.fields, body: [textBlock(event.target.value)] } })} />
    </FieldLabel>}
    <details className="form-details"><summary>{t('标签、目录与版本属性', 'Tags, folder, and version properties')}</summary>
      <div className="form-grid">
        <FieldLabel title={t('文件夹', 'Folder')}><select value={item.folder ?? ''} onChange={event => draft.update({ ...draft.value, folder: event.target.value || null })}>
          <option value="">{t('根目录', 'Root')}</option>{library.folders.filter(folder => folder.workspace === item.workspace).map(folder => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
        </select></FieldLabel>
        <FieldLabel title={t('标签，以逗号分隔', 'Tags, separated by commas')}><input defaultValue={item.tags.join(', ')} key={item.id}
          onBlur={event => draft.update({ ...draft.value, tags: event.target.value.split(/[,，]/u).map(value => value.trim()).filter(Boolean) })} /></FieldLabel>
        {!original && <FieldLabel title={t('快捷指令（可选）', 'Shortcut (optional)')}><div className="inline"><kbd>{library.preferences.prefix}</kbd>
          <input value={quickShortcut ?? ''} onChange={event => draft.update({ ...draft.value, quickShortcut: event.target.value })} /></div></FieldLabel>}
        <label className="check"><input type="checkbox" checked={item.favorite} onChange={event => draft.update({ ...draft.value, favorite: event.target.checked })} />{t('收藏', 'Favorite')}</label>
        <label className="check"><input type="checkbox" checked={item.pin !== null} onChange={event => draft.update({ ...draft.value, pin: event.target.checked ? item.pin ?? Date.now() : null })} />{t('置顶', 'Pin')}</label>
        {(!advanced || ordinary) && <label className="check"><input type="checkbox" checked={item.kind === 'template'} onChange={event => {
          if (event.target.checked) { draft.update({ ...draft.value, kind: 'template' }); setAdvanced(true) }
        }} />{t('动态模板', 'Dynamic template')}</label>}
      </div>
      {!advanced && <VariantMeta variant={variant} update={updateVariant} />}
    </details>
    {!advanced && <button className="link" onClick={() => setAdvanced(true)}>{t('在工作室编辑版本', 'Edit versions in Studio')}</button>}
    {advanced && <>
      {!ordinary && <details open><summary>{t('共享变量', 'Shared fields')}</summary><VariablesEditor variables={item.variables} update={variables => draft.update({ ...draft.value, variables })} /></details>}
      <div className="inline spread version-row">
        <FieldLabel title={t('独立版本', 'Version')}><select value={variant.id} onChange={event => { setVariantId(event.target.value); setCompare(''); setValues({}); setField('body') }}>
          {item.variants.map(value => <option key={value.id} value={value.id}>{[languageName(value.language, t), platformName(value.platform, t), toneName(value.tone, t)].join(' / ')}</option>)}
        </select></FieldLabel>
        <button className="small" onClick={() => setNewVariantKey(!newVariantKey)}>{t('新增版本', 'Add version')}</button>
      </div>
      {newVariantKey && <div className="inline"><button className="small" onClick={() => addVariant(false)}>{t('空白版本', 'Blank version')}</button>
        <button className="small" onClick={() => addVariant(true)}>{t('复制当前版本', 'Duplicate version')}</button></div>}
      <VariantMeta variant={variant} update={updateVariant} />
      <div className="pills">{(['body', 'subject', 'signature'] as const).filter(value => value === 'body' || variant.platform === 'gmail' || !!variant.fields[value].length)
        .map(value => <button key={value} aria-pressed={field === value} onClick={() => setField(value)}><FieldName field={value} /></button>)}</div>
      <div className="studio-grid">
        {ordinary ? <textarea aria-label={t('版本正文', 'Version text')} rows={7} value={blockText(variant.fields[field])}
          onChange={event => updateVariant({ ...variant, fields: { ...variant.fields, [field]: [textBlock(event.target.value)] } })} /> :
          <BlocksEditor blocks={variant.fields[field]} variables={item.variables} modules={modules}
            update={blocks => updateVariant({ ...variant, fields: { ...variant.fields, [field]: blocks } })} />}
        <div className="studio-preview"><strong>{t('试填预览', 'Test preview')}</strong>
          {rendered.visibleFields.map(variable => <VariableInput key={variable.id} variable={variable} value={values[variable.id] ?? variable.defaultValue}
            change={value => setValues({ ...values, [variable.id]: value })} error={rendered.fieldErrors[variable.id]} language={variant.language} />)}
          {rendered.diagnostics.map(issue => <p className="error" key={issue}>{errorText(issue, t)}</p>)}
          <pre>{rendered.fields[field] || '—'}</pre>
        </div>
      </div>
      {!!original && <details><summary>{t('版本历史与快照', 'Version history and snapshots')}</summary>
        <FieldLabel title={t('快照备注', 'Snapshot note')}><input value={note} onChange={event => setNote(event.target.value)} /></FieldLabel>
        <button className="small" disabled={busy || conflict} onClick={() => void save(true)}>{t('保存并创建快照', 'Save and create snapshot')}</button>
        {latest?.history.map(entry => <button key={entry.id} className="list-button" onClick={() => setCompare(entry.id)}>
          {localDate(entry.savedAt, t)} · {entry.note}</button>)}
        {snapshot && latest && <div className="diff">
          <div><strong>{t('历史版本', 'Snapshot')}</strong><pre>{blockText(snapshot.fields[field])}</pre></div>
          <div><strong>{t('当前版本', 'Current version')}</strong><pre>{blockText(latest.fields[field])}</pre></div>
          <button onClick={async () => {
            if (await app.mutate({ kind: 'history', item: original.id, rev: original.rev, variant: latest.id, snapshot: snapshot.id })) { await draft.clear(); close() }
          }}>{t('恢复此版本', 'Restore this version')}</button>
        </div>}
      </details>}
    </>}
    <div className="inline actions dialog-actions">
      <button className="primary" disabled={!draft.loaded || busy || conflict} onClick={() => void save()}>{t('保存话术', 'Save reply')}</button>
      <button onClick={close}>{t('关闭并保留草稿', 'Close and keep draft')}</button>
      {original && <button className="danger link" onClick={() => setConfirmTrash(true)}>{t('移入回收站', 'Move to trash')}</button>}
    </div>
    {confirmTrash && original && <div className="notice inline" role="alert">
      <span>{t('将选中话术移入回收站？', 'Move this reply to the trash?')}</span>
      <button className="danger" onClick={async () => {
        if (await app.mutate({ kind: 'delete', table: 'items', id: original.id, rev: original.rev })) { await draft.clear(); close() }
      }}>{t('确认移入', 'Move to trash')}</button>
      <button onClick={() => setConfirmTrash(false)}>{t('取消', 'Cancel')}</button>
    </div>}
  </Dialog>
}

function VariantMeta({ variant, update }: { variant: Variant; update: (value: Variant) => void }) {
  const { t } = useData()
  return <div className="form-grid">
    <FieldLabel title={t('话术语言', 'Reply language')}><SelectLanguage value={variant.language} onChange={language => update({ ...variant, language })} /></FieldLabel>
    <FieldLabel title={t('平台', 'Platform')}><select value={variant.platform} onChange={event => update({ ...variant, platform: event.target.value as Platform })}>
      {PLATFORMS.map(platform => <option key={platform} value={platform}>{platformName(platform, t)}</option>)}</select></FieldLabel>
    <FieldLabel title={t('语气', 'Tone')}><select value={variant.tone} onChange={event => update({ ...variant, tone: event.target.value as Tone })}>
      {TONES.map(tone => <option key={tone} value={tone}>{toneName(tone, t)}</option>)}</select></FieldLabel>
  </div>
}

export function ModuleEditor({ module, close }: { module?: ReplyModule; close: () => void }) {
  const app = useData()
  const { library, workspace, t } = app
  const initial = { title: module?.title ?? '', keys: module?.versions.at(-1)?.keys.join(', ') ?? '', blocks: module?.versions.at(-1)?.blocks ?? [textBlock('')] }
  const draft = useDraft('module:' + workspace + ':' + (module?.id ?? 'new'), initial)
  const { title, keys, blocks } = draft.value
  const variables: Variable[] = keys.split(/[,，\s]+/).filter(Boolean).map(key => ({ id: key, label: key, key, kind: 'text', required: false }))
  return <Dialog title={module ? t('编辑模块', 'Edit module') : t('新建模块', 'New module')} onClose={close} wide>
    <FieldLabel title={t('名称', 'Name')}><input autoFocus value={title} onChange={event => draft.update({ ...draft.value, title: event.target.value })} /></FieldLabel>
    <FieldLabel title={t('模块变量键，以逗号分隔', 'Module keys, separated by commas')}><input value={keys} onChange={event => draft.update({ ...draft.value, keys: event.target.value })} /></FieldLabel>
    <BlocksEditor blocks={blocks} variables={variables} modules={library.modules.filter(entry => entry.workspace === workspace && entry.id !== module?.id)} update={value => draft.update({ ...draft.value, blocks: value })} />
    <div className="inline actions"><button className="primary" disabled={!draft.loaded} onClick={async () => {
      if (await app.mutate({ kind: 'module', record: {
        id: module?.id ?? uid(), rev: module?.rev ?? 0, workspace, title,
        versions: [{ rev: 0, keys: variables.map(variable => variable.key), blocks, savedAt: Date.now() }],
      } })) { await draft.clear(); close() }
    }}>{t('保存模块版本', 'Save module version')}</button><button onClick={close}>{t('关闭', 'Close')}</button></div>
  </Dialog>
}
