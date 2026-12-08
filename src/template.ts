import {
  FIELDS, KINDS, LANGUAGES, MAX_OUTPUT, PLATFORMS, TONES, ReplyError, requireValue, safeKey,
  textLines, uid, variantKey,
  type Block, type Comparator, type Field, type Item, type Language, type Library,
  type Platform, type ReplyModule, type Rule, type RuleGroup, type SitePreference, type Snapshot,
  type Tone, type Values, type Variable, type VariableKind, type VariableValue, type Variant,
} from './model.ts'

const comparisons: Comparator[] = ['filled', 'empty', 'eq', 'neq', 'contains', 'gt', 'gte', 'lt', 'lte', 'anyOf', 'allOf', 'noneOf']
const groupTypes = ['all', 'any', 'and', 'or']
const braces = /\{\{|\}\}|\{([a-z_][a-z0-9_]*)\}/gi
const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/u

export interface RenderResult {
  visibleFields: Variable[]
  fieldErrors: Record<string, string>
  diagnostics: string[]
  fields: Record<Field, string>
  outputReady: boolean
  renderRevision: number
}

export function operators(kind: VariableKind): Comparator[] {
  if (kind === 'multiple') return ['filled', 'empty', 'anyOf', 'allOf', 'noneOf']
  if (kind === 'date' || kind === 'number') return ['filled', 'empty', 'eq', 'neq', 'gt', 'gte', 'lt', 'lte']
  if (kind === 'boolean' || kind === 'single') return ['filled', 'empty', 'eq', 'neq']
  return ['filled', 'empty', 'eq', 'neq', 'contains']
}

export function filled(value: unknown): value is VariableValue {
  if (typeof value === 'string') return !!value.trim()
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value === 'boolean') return true
  return Array.isArray(value) && value.length > 0
}

function readValue(variable: Variable, value: unknown): VariableValue {
  const kind = variable.kind
  if (kind === 'boolean') {
    requireValue(typeof value === 'boolean', 'INVALID_VALUE')
    return value
  }
  if (kind === 'number') {
    const number = typeof value === 'number' ? value : typeof value === 'string' && decimal.test(value.trim()) ? Number(value) : NaN
    requireValue(Number.isFinite(number), 'INVALID_VALUE')
    requireValue((variable.min === undefined || number >= variable.min) && (variable.max === undefined || number <= variable.max), 'NUMBER_RANGE')
    if (variable.decimals !== undefined) {
      const factor = 10 ** variable.decimals
      requireValue(Math.abs(number - Math.round(number * factor) / factor) <= Number.EPSILON * Math.max(1, Math.abs(number)), 'NUMBER_PRECISION')
    }
    return number
  }
  if (kind === 'multiple') {
    requireValue(Array.isArray(value) && value.every(id => typeof id === 'string' && variable.options?.some(option => option.id === id)), 'INVALID_VALUE')
    return [...new Set(value)] as string[]
  }
  requireValue(typeof value === 'string', 'INVALID_VALUE')
  requireValue(value.length <= MAX_OUTPUT, 'OUTPUT_LIMIT')
  if (kind === 'single') requireValue(variable.options?.some(option => option.id === value), 'INVALID_VALUE')
  if (kind === 'date') {
    requireValue(/^\d{4}-\d\d-\d\d$/.test(value), 'INVALID_VALUE')
    const timestamp = Date.parse(value + 'T00:00:00.000Z')
    requireValue(Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value, 'INVALID_VALUE')
  }
  if (kind === 'email') requireValue(email.test(value.trim()), 'INVALID_VALUE')
  if (kind === 'phone') requireValue(/^\+?[\d().\s-]{5,33}$/.test(value) && (value.match(/\d/g) ?? []).length >= 5, 'INVALID_VALUE')
  if (kind === 'url') {
    let protocol = ''
    try { protocol = new URL(value).protocol } catch { /* reported below */ }
    requireValue(protocol === 'https:' || protocol === 'http:', 'INVALID_VALUE')
  }
  if (kind !== 'multiline') requireValue(!/[\r\n]/.test(value), 'INVALID_VALUE')
  return textLines(value)
}

function dependencies(rule?: Rule): string[] {
  if (!rule) return []
  return 'logic' in rule ? rule.rules.flatMap(dependencies) : [rule.varId]
}

function assertRule(rule: Rule, vars: Map<string, Variable>) {
  let leaves = 0
  function walk(node: Rule, depth: number) {
    requireValue(node && typeof node === 'object', 'RULE_SHAPE')
    if ('logic' in node) {
      requireValue(groupTypes.includes(node.logic) && depth <= 4 && Array.isArray(node.rules) && node.rules.length > 0 && node.rules.length <= 100, 'RULE_LIMIT')
      for (const child of node.rules) walk(child, depth + 1)
      return
    }
    requireValue(++leaves <= 100, 'RULE_LIMIT')
    const variable = vars.get(node.varId)
    requireValue(variable, 'MISSING_VARIABLE', node.varId)
    requireValue(comparisons.includes(node.op) && operators(variable.kind).includes(node.op), 'RULE_COMPARATOR')
    if (node.op === 'filled' || node.op === 'empty') return
    requireValue(filled(node.value), 'RULE_VALUE')
    if (variable.kind === 'number') requireValue(typeof node.value === 'number', 'RULE_VALUE')
    readValue(variable, node.value)
  }
  walk(rule, 1)
}

export function evaluate(rule: Rule, values: Values): boolean {
  if ('logic' in rule) {
    return rule.logic === 'all' || rule.logic === 'and'
      ? rule.rules.every(child => evaluate(child, values))
      : rule.rules.some(child => evaluate(child, values))
  }
  const value = Object.hasOwn(values, rule.varId) ? values[rule.varId] : undefined
  if (rule.op === 'filled') return filled(value)
  if (rule.op === 'empty') return !filled(value)
  if (!filled(value) || !filled(rule.value)) return false
  if (Array.isArray(value) && Array.isArray(rule.value)) {
    if (rule.op === 'anyOf') return rule.value.some(entry => value.includes(entry))
    if (rule.op === 'allOf') return rule.value.every(entry => value.includes(entry))
    if (rule.op === 'noneOf') return rule.value.every(entry => !value.includes(entry))
    return false
  }
  const left = typeof value === 'string' ? value.normalize('NFC') : value
  const right = typeof rule.value === 'string' ? rule.value.normalize('NFC') : rule.value
  if (rule.op === 'eq') return left === right
  if (rule.op === 'neq') return left !== right
  if (rule.op === 'contains') return typeof left === 'string' && typeof right === 'string' && left.includes(right)
  if (!(typeof left === 'number' && typeof right === 'number') && !(typeof left === 'string' && typeof right === 'string')) return false
  if (rule.op === 'gt') return left > right
  if (rule.op === 'gte') return left >= right
  if (rule.op === 'lt') return left < right
  if (rule.op === 'lte') return left <= right
  return false
}

function orderVariables(variables: Variable[]) {
  requireValue(Array.isArray(variables) && variables.length <= 100, 'VARIABLE_LIMIT')
  const vars = new Map<string, Variable>()
  const keys = new Set<string>()
  for (const variable of variables) {
    requireValue(variable && typeof variable.id === 'string' && variable.id && typeof variable.key === 'string' && safeKey(variable.key) &&
      typeof variable.label === 'string' && variable.label.trim() && typeof variable.required === 'boolean' &&
      KINDS.includes(variable.kind) && !vars.has(variable.id) && !keys.has(variable.key), 'VARIABLE_SHAPE', variable?.key)
    for (const limit of [variable.min, variable.max]) requireValue(limit === undefined || Number.isFinite(limit), 'NUMBER_RANGE', variable.key)
    requireValue(variable.min === undefined || variable.max === undefined || variable.min <= variable.max, 'NUMBER_RANGE', variable.key)
    requireValue(variable.decimals === undefined || (Number.isInteger(variable.decimals) && variable.decimals >= 0 && variable.decimals <= 12), 'NUMBER_PRECISION', variable.key)
    if (variable.kind === 'single' || variable.kind === 'multiple') {
      requireValue(Array.isArray(variable.options) && variable.options.length > 0 && variable.options.length <= 100 &&
        variable.options.every(option => option && typeof option.id === 'string' && !!option.id && typeof option.label === 'string' && !!option.label.trim()) &&
        new Set(variable.options.map(option => option.id)).size === variable.options.length, 'OPTIONS_REQUIRED', variable.key)
    }
    if (filled(variable.defaultValue)) readValue(variable, variable.defaultValue)
    keys.add(variable.key)
    vars.set(variable.id, variable)
  }
  for (const variable of variables) if (variable.visibleWhen) assertRule(variable.visibleWhen, vars)
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const ordered: Variable[] = []
  function visit(id: string) {
    requireValue(!visiting.has(id), 'VISIBLE_CYCLE', id)
    if (visited.has(id)) return
    const variable = vars.get(id)
    requireValue(variable, 'MISSING_VARIABLE', id)
    visiting.add(id)
    for (const dep of dependencies(variable.visibleWhen)) visit(dep)
    visiting.delete(id)
    visited.add(id)
    ordered.push(variable)
  }
  for (const variable of variables) visit(variable.id)
  return { ordered, vars, keys }
}

export function currentModule(module: ReplyModule) {
  const version = module.versions.at(-1)
  requireValue(version, 'MODULE_REVISION', module.title)
  return version
}

function moduleVariables(keys: string[]): Variable[] {
  return keys.map(key => ({ id: key, key, label: key, kind: 'text', required: false }))
}

function inspectBlocks(
  blocks: Block[], vars: Map<string, Variable>, keys: Set<string>, modules: Map<string, ReplyModule>,
  workspace: string, path: string[], depth: number, count: { blocks: number }, interpolate: boolean,
) {
  requireValue(Array.isArray(blocks), 'BLOCK_SHAPE')
  for (const block of blocks) {
    requireValue(++count.blocks <= 2500 && block && typeof block === 'object', 'BLOCK_LIMIT')
    switch (block.type) {
      case 'text':
        requireValue(typeof block.text === 'string' && block.text.length <= MAX_OUTPUT, 'OUTPUT_LIMIT')
        if (interpolate) {
          for (const match of block.text.matchAll(braces)) if (match[1]) requireValue(keys.has(match[1]), 'MISSING_VARIABLE', match[1])
        }
        break
      case 'branch':
        requireValue(interpolate && depth < 4 && Array.isArray(block.branches) && block.branches.length > 0 && block.branches.length <= 10, 'BRANCH_LIMIT')
        for (const branch of block.branches) {
          assertRule(branch.when, vars)
          inspectBlocks(branch.blocks, vars, keys, modules, workspace, path, depth + 1, count, interpolate)
        }
        inspectBlocks(block.otherwise, vars, keys, modules, workspace, path, depth + 1, count, interpolate)
        break
      case 'module': {
        const module = modules.get(block.moduleId)
        requireValue(interpolate && module && module.workspace === workspace, 'MODULE_MISSING', block.moduleId)
        requireValue(path.length < 4 && !path.includes(module.id), 'MODULE_CYCLE', [...path, module.title].join(' / '))
        const revision = module.versions.find(entry => entry.rev === block.moduleRev)
        requireValue(revision, 'MODULE_REVISION', module.title)
        requireValue(block.bindings && typeof block.bindings === 'object' &&
          Object.keys(block.bindings).every(key => revision.keys.includes(key)) &&
          revision.keys.every(key => Object.hasOwn(block.bindings, key) && vars.has(block.bindings[key])), 'MODULE_BINDINGS', module.title)
        const scoped = orderVariables(moduleVariables(revision.keys))
        inspectBlocks(revision.blocks, scoped.vars, scoped.keys, modules, workspace, [...path, module.id], depth, count, true)
        break
      }
      default: throw new ReplyError('BLOCK_SHAPE')
    }
  }
}

export function validateModule(module: ReplyModule, modules: ReplyModule[]) {
  requireValue(module.title.trim() && module.versions.length, 'MODULE_REQUIRED')
  const byId = new Map(modules.map(value => [value.id, value]))
  byId.set(module.id, module)
  for (const version of module.versions) {
    requireValue(Array.isArray(version.keys), 'MODULE_BINDINGS', module.title)
    const scoped = orderVariables(moduleVariables(version.keys))
    inspectBlocks(version.blocks, scoped.vars, scoped.keys, byId, module.workspace, [module.id], 0, { blocks: 0 }, true)
  }
}

export function validateItem(item: Item, modules: ReplyModule[]) {
  requireValue(typeof item.title === 'string' && item.title.trim() && item.title.length <= 240, 'TITLE_REQUIRED')
  requireValue(Array.isArray(item.variants) && item.variants.length > 0 && item.variants.length <= 60, 'VARIANT_REQUIRED')
  requireValue(item.kind === 'ordinary' || item.kind === 'template', 'ITEM_KIND')
  const combinations = new Set<string>()
  const ids = new Set<string>()
  const byId = new Map(modules.map(value => [value.id, value]))
  const { vars, keys } = orderVariables(item.variables)
  for (const variant of item.variants) {
    requireValue(typeof variant.id === 'string' && !ids.has(variant.id) && LANGUAGES.includes(variant.language) &&
      PLATFORMS.includes(variant.platform) && TONES.includes(variant.tone) && !combinations.has(variantKey(variant)), 'VARIANT_CONFLICT')
    requireValue(variant.fields && Array.isArray(variant.fields.body) && variant.fields.body.some(block => block.type !== 'text' || block.text.trim()), 'BODY_REQUIRED')
    ids.add(variant.id)
    combinations.add(variantKey(variant))
    for (const field of FIELDS) inspectBlocks(variant.fields[field], vars, keys, byId, item.workspace, [], 0, { blocks: 0 }, item.kind === 'template')
  }
}

function label(value: { label: string; labels?: Partial<Record<Language, string>> }, language: Language) {
  return value.labels?.[language] || value.label
}

function interpolateValue(variable: Variable, value: VariableValue, language: Language): string {
  if (variable.kind === 'boolean') {
    if (language === 'zh-CN') return value ? '是' : '否'
    if (language === 'es') return value ? 'Sí' : 'No'
    return value ? 'Yes' : 'No'
  }
  if (variable.kind === 'single') {
    const option = variable.options?.find(entry => entry.id === value)
    return option ? label(option, language) : ''
  }
  if (Array.isArray(value)) return (variable.options ?? []).filter(option => value.includes(option.id)).map(option => label(option, language)).join(', ')
  if (typeof value === 'number' && variable.kind === 'number') return new Intl.NumberFormat(language, { maximumFractionDigits: variable.decimals ?? 12, useGrouping: false }).format(value)
  return String(value)
}

export function renderTemplate(item: Item, variant: Variant, submitted: Values, modules: ReplyModule[]): RenderResult {
  const result: RenderResult = { visibleFields: [], fieldErrors: {}, diagnostics: [], fields: { body: '', subject: '', signature: '' }, outputReady: false, renderRevision: variant.rev }
  try {
    const variables = orderVariables(item.variables)
    const available: Values = Object.create(null)
    const visible = new Set<string>()
    if (item.kind === 'template') {
      for (const variable of variables.ordered) {
        if (variable.visibleWhen && !evaluate(variable.visibleWhen, available)) continue
        visible.add(variable.id)
        const value = Object.hasOwn(submitted, variable.id) ? submitted[variable.id] : variable.defaultValue
        if (!filled(value)) {
          if (variable.required) result.fieldErrors[variable.id] = 'FIELD_REQUIRED'
          continue
        }
        try { available[variable.id] = readValue(variable, value) } catch (error) {
          result.fieldErrors[variable.id] = error instanceof ReplyError ? error.code : 'INVALID_VALUE'
        }
      }
      result.visibleFields = item.variables.filter(variable => visible.has(variable.id))
    }
    const byId = new Map(modules.map(value => [value.id, value]))
    for (const field of FIELDS) inspectBlocks(variant.fields[field], variables.vars, variables.keys, byId, item.workspace, [], 0, { blocks: 0 }, item.kind === 'template')
    const outputSize = { bytes: 0 }
    const encoder = new TextEncoder()
    function emit(blocks: Block[], scope: Variable[], values: Values, allowed: Set<string>, bindings?: ReadonlyMap<string, string>): string {
      const accumulated: string[] = []
      const byKey = new Map(scope.map(variable => [variable.key, variable]))
      for (const block of blocks) {
        if (block.type === 'text') {
          const value = item.kind === 'ordinary' ? block.text : block.text.replace(braces, (token, key?: string) => {
            if (!key) return token[0]
            const variable = byKey.get(key)
            requireValue(variable, 'MISSING_VARIABLE', key)
            requireValue(allowed.has(variable.id), 'HIDDEN_VARIABLE', key)
            if (Object.hasOwn(values, variable.id)) return bindings?.get(variable.id) ?? interpolateValue(variable, values[variable.id], variant.language)
            return variable.required ? '{' + key + '}' : ''
          })
          outputSize.bytes += encoder.encode(value).length
          requireValue(outputSize.bytes <= MAX_OUTPUT, 'OUTPUT_LIMIT')
          accumulated.push(value)
        } else if (block.type === 'branch') {
          const match = block.branches.find(branch => evaluate(branch.when, values))
          accumulated.push(emit(match?.blocks ?? block.otherwise, scope, values, allowed, bindings))
        } else {
          const module = byId.get(block.moduleId)!
          const revision = module.versions.find(entry => entry.rev === block.moduleRev)!
          const locals = moduleVariables(revision.keys)
          const moduleValues: Values = Object.create(null)
          const formatted = new Map<string, string>()
          const enabled = new Set<string>()
          for (const key of revision.keys) {
            const target = block.bindings[key]
            const source = scope.find(variable => variable.id === target)!
            if (!allowed.has(target)) continue
            enabled.add(key)
            if (Object.hasOwn(values, target)) {
              moduleValues[key] = values[target]
              formatted.set(key, bindings?.get(target) ?? interpolateValue(source, values[target], variant.language))
            }
          }
          accumulated.push(emit(revision.blocks, locals, moduleValues, enabled, formatted))
        }
      }
      return accumulated.join('')
    }
    for (const field of FIELDS) result.fields[field] = textLines(emit(variant.fields[field], item.variables, available, visible))
    result.outputReady = !Object.keys(result.fieldErrors).length && FIELDS.some(field => !!result.fields[field].trim())
  } catch (error) {
    result.diagnostics.push(error instanceof ReplyError ? [error.code, error.detail].filter(Boolean).join(' · ') : 'TEMPLATE_INVALID')
  }
  return result
}

export function blockText(blocks: Block[]): string {
  return blocks.map(block => block.type === 'text' ? block.text : block.type === 'branch'
    ? [...block.branches.map(branch => blockText(branch.blocks)), blockText(block.otherwise)].join('\n')
    : '').join('')
}

export function hasConditions(item: Item, variant: Variant) {
  return item.variables.some(variable => !!variable.visibleWhen) || FIELDS.some(field => variant.fields[field].some(block => block.type === 'branch' || block.type === 'module'))
}

export function recommendedVariant(item: Pick<Item, 'id' | 'variants'>, platform: Platform, language: Language, tone: Tone,
  preferred = true, recent: Library['recent'] = []) {
  const localized = item.variants.filter(variant => variant.language === language)
  if (!preferred) return localized.length === 1 ? localized[0] : undefined
  const exact = localized.find(variant => variant.platform === platform && variant.tone === tone)
  const neutral = localized.find(variant => variant.platform === 'general' && variant.tone === tone)
  if (exact ?? neutral) return exact ?? neutral
  const onPlatform = localized.filter(variant => variant.platform === platform)
  const compatible = onPlatform.length ? onPlatform : localized.filter(variant => variant.platform === 'general')
  if (compatible.length > 1) {
    for (const event of recent) {
      if (event.item !== item.id || event.platform !== platform) continue
      const used = compatible.find(variant => variant.id === event.variant)
      if (used) return used
    }
    return undefined
  }
  return compatible[0] ?? (localized.length === 1 ? localized[0] : undefined)
}

export function variantPreference(library: Library, item: Item, site?: SitePreference) {
  return {
    language: site?.language ?? library.workspaces.find(workspace => workspace.id === item.workspace)?.language ?? 'en-US',
    tone: site?.tone ?? 'Friendly',
  } as const
}

export function appendSnapshot(variant: Variant, variables: Variable[], note: string): Snapshot {
  return { id: uid(), savedAt: Date.now(), note, fields: structuredClone(variant.fields), variables: structuredClone(variables) }
}

export function mapBlocks(blocks: Block[], transform: (block: Block) => Block[]): Block[] {
  return blocks.flatMap(block => {
    if (block.type !== 'branch') return transform(block)
    return transform({
      ...block,
      branches: block.branches.map(branch => ({ ...branch, blocks: mapBlocks(branch.blocks, transform) })),
      otherwise: mapBlocks(block.otherwise, transform),
    })
  })
}

export function detachModule(block: Extract<Block, { type: 'module' }>, modules: ReplyModule[], variables: Variable[]): Block[] {
  const revision = modules.find(module => module.id === block.moduleId)?.versions.find(entry => entry.rev === block.moduleRev)
  requireValue(revision, 'MODULE_REVISION')
  const targets = new Map(Object.entries(block.bindings).map(([key, id]) => [key, variables.find(variable => variable.id === id)]))
  function mapRule(rule: Rule): Rule {
    return 'logic' in rule ? { ...rule, rules: rule.rules.map(mapRule) } as RuleGroup : { ...rule, varId: targets.get(rule.varId)?.id ?? rule.varId }
  }
  return mapBlocks(revision.blocks, node => {
    if (node.type === 'text') return [{ ...node, text: node.text.replace(braces, (token, key?: string) =>
      key && targets.get(key) ? '{' + targets.get(key)!.key + '}' : token) }]
    if (node.type === 'module') return [{ ...node, bindings: Object.fromEntries(Object.entries(node.bindings).map(([key, id]) => [key, targets.get(id)?.id ?? id])) }]
    return [{ ...node, branches: node.branches.map(branch => ({ ...branch, when: mapRule(branch.when) })) }]
  })
}
