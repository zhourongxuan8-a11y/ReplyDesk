import { platformFor, textLines, uid, type Operation, type Target } from '../model.ts'

const routePattern = {
  instagram: /^\/direct\/(?:t\/[^/]+|new|inbox)(?:\/|$)/,
  tiktok: /^\/(?:messages?|inbox)(?:\/|$)/,
}
const restricted = '[role="search"], [role="searchbox"], [role="combobox"], [contenteditable="false"], code, pre, .CodeMirror, .monaco-editor, [data-testid*="search" i]'
const gmailProtected = '.gmail_signature, .gmail_quote, .gmail_extra, [data-smartmail="gmail_signature"], blockquote[type="cite"]'
type Editor = HTMLElement | HTMLTextAreaElement | HTMLInputElement
type SelectionState = { kind: 'plain'; start: number; end: number } | { kind: 'rich'; range: Range; start: number; end: number }

function isPlain(editor: Element): editor is HTMLTextAreaElement | HTMLInputElement {
  return editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement
}

function blocked(editor: HTMLElement) {
  if (editor.closest(restricted + ', [aria-readonly="true"], [aria-disabled="true"]')) return true
  if (editor instanceof HTMLInputElement && editor.type !== 'text') return true
  if (isPlain(editor) && (editor.disabled || editor.readOnly || editor.autocomplete.includes('password'))) return true
  const descriptor = [editor.getAttribute('name') ?? '', editor.getAttribute('aria-label') ?? '', editor.getAttribute('placeholder') ?? '',
    editor.getAttribute('autocomplete') ?? ''].join(' ')
  return /(?:\b(search|buscar|búsqueda|password|contraseña|address bar|url|one-time-code|credit card|comment|comentario)\b|搜索|搜尋|密码|驗證碼|验证码|评论|評論|附件说明)/iu.test(descriptor)
}

export function editorFor(node: EventTarget | Element | null): Editor | null {
  if (!(node instanceof HTMLElement)) return null
  const editor = node.closest<HTMLElement>('textarea,input,[contenteditable="true"],[contenteditable="plaintext-only"]')
  if (!editor || blocked(editor) || !editor.isConnected || !editor.getClientRects().length) return null
  if (editor.getAttribute('aria-hidden') === 'true' || editor.closest('[inert],[aria-hidden="true"]')) return null
  if (!isPlain(editor) && !editor.isContentEditable) return null
  const platform = platformFor(location.hostname)
  if (platform === 'instagram') {
    if (!routePattern.instagram.test(location.pathname) || !editor.closest('main, [role="main"], [data-pagelet*="Direct" i]')) return null
    if (editor.closest('article') || (!editor.matches('[role="textbox"],textarea,[data-lexical-editor="true"]') && !editor.closest('form'))) return null
  }
  if (platform === 'whatsapp' && (!editor.closest('#main footer, #main [data-testid="conversation-compose-box-input"]') || editor.closest('[role="dialog"]'))) return null
  if (platform === 'gmail') {
    if (!editor.matches('[contenteditable="true"][g_editable="true"], .Am.Al.editable[contenteditable="true"], [role="textbox"][contenteditable="true"][aria-label*="Message Body" i], [role="textbox"][contenteditable="true"][aria-label*="正文"]')) return null
    if (node.closest(gmailProtected)) return null
  }
  if (platform === 'tiktok' && (!routePattern.tiktok.test(location.pathname) ||
    !editor.matches('textarea,[role="textbox"],[data-e2e*="message" i]') && !editor.closest('[data-e2e*="message" i],[class*="DivMessageInput"]'))) return null
  if (platform === 'general' && editor instanceof HTMLInputElement) return null
  return editor
}

// In Gmail, the active reply ends at the first signature or quoted message.
function replyPrefix(editor: Editor) {
  if (platformFor(location.hostname) !== 'gmail') return null
  const boundary = editor.querySelector(gmailProtected)
  if (!boundary) return null
  const prefix = document.createRange()
  prefix.selectNodeContents(editor)
  prefix.setEndBefore(boundary)
  return prefix
}

function visual(editor: Editor) {
  if (isPlain(editor)) return textLines(editor.value)
  const prefix = replyPrefix(editor)
  if (!prefix) return textLines(editor.innerText)
  const body = prefix.cloneContents()
  for (const br of body.querySelectorAll('br')) br.replaceWith('\n')
  for (const block of body.querySelectorAll('div,p,li')) if (block.previousSibling) block.prepend('\n')
  return textLines(body.textContent ?? '')
}
function flat(editor: Editor) {
  if (isPlain(editor)) return editor.value
  return replyPrefix(editor)?.toString() ?? editor.textContent ?? ''
}
const scrub = (value: string) => textLines(value).replace(/\u00a0/g, ' ')
const comparable = (value: string) => scrub(value).replace(/\n/g, '')

function offsets(editor: Editor, range: Range) {
  const before = document.createRange()
  before.selectNodeContents(editor)
  before.setEnd(range.startContainer, range.startOffset)
  return { start: before.toString().length, end: before.toString().length + range.toString().length }
}

function protectedSelection(editor: Editor, range: Range) {
  const prefix = replyPrefix(editor)
  return !!prefix && (prefix.comparePoint(range.startContainer, range.startOffset) !== 0 ||
    prefix.comparePoint(range.endContainer, range.endOffset) !== 0)
}

function readSelection(editor: Editor): SelectionState | null {
  if (isPlain(editor)) {
    if (editor.selectionStart === null || editor.selectionEnd === null) return null
    return { kind: 'plain', start: editor.selectionStart, end: editor.selectionEnd }
  }
  const selection = document.getSelection()
  if (!selection?.rangeCount) return null
  const range = selection.getRangeAt(0).cloneRange()
  if (!editor.contains(range.startContainer) || !editor.contains(range.endContainer) || protectedSelection(editor, range)) return null
  return { kind: 'rich', range, ...offsets(editor, range) }
}

interface Bound {
  id: string
  editor: Editor
  route: string
  context: Element | null
  selection: SelectionState
  baseline: string
  originalRange?: string
}
export interface Trigger { name: string; text: string; start: number; end: number }
export interface WriteResult { status: 'written' | 'refused' | 'unknown'; code?: string }
const currentRoute = () => location.origin + location.pathname + location.hash

export class TargetTracker {
  private bound: Bound | null = null
  private generic: Editor | null = null
  private lastUndo: { editor: Editor; route: string; expected: string; before: string; caret: SelectionState } | null = null
  private modifying = false

  clear() { this.bound = null; this.generic = null; this.lastUndo = null }

  refresh(eventTarget: EventTarget | null = document.activeElement) {
    if (this.modifying) return
    const editor = editorFor(eventTarget)
    if (!editor) return
    const selection = readSelection(editor)
    if (!selection) {
      if (this.bound?.editor === editor) this.bound = null
      return
    }
    const baseline = flat(editor)
    const route = currentRoute()
    const previous = this.bound
    if (previous && previous.editor === editor && previous.route === route && previous.baseline === baseline &&
        previous.selection.start === selection.start && previous.selection.end === selection.end) return
    if (this.lastUndo?.editor !== editor || this.lastUndo?.expected !== baseline) this.lastUndo = null
    this.bound = {
      editor, selection, route, baseline, id: uid(),
      context: editor.closest('#main, [role="dialog"], form, main'),
      originalRange: selection.kind === 'rich' ? selection.range.toString() : undefined,
    }
  }

  selected() { return this.bound?.editor ?? null }

  refocus() {
    const target = this.live()
    if (!target) return
    target.editor.focus({ preventScroll: true })
    if (target.selection.kind === 'plain' && isPlain(target.editor)) target.editor.setSelectionRange(target.selection.start, target.selection.end)
    if (target.selection.kind === 'rich') {
      const selection = document.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(target.selection.range.cloneRange())
    }
  }

  private live(id?: string) {
    const bound = this.bound
    if (!bound || id && id !== bound.id || currentRoute() !== bound.route ||
        !bound.editor.isConnected || bound.context && !bound.context.contains(bound.editor) ||
        editorFor(bound.editor) !== bound.editor || flat(bound.editor) !== bound.baseline) return null
    const selection = bound.selection
    if (selection.kind === 'rich' && (!bound.editor.contains(selection.range.startContainer) ||
        !bound.editor.contains(selection.range.endContainer) || protectedSelection(bound.editor, selection.range) ||
        selection.range.toString() !== bound.originalRange)) return null
    return bound
  }

  chooseGeneric() {
    const live = this.live()
    if (live && platformFor(location.hostname) === 'general') this.generic = live.editor
    return this.probe()
  }

  probe(): Target | null {
    const valid = this.live()
    if (!valid) return null
    const platform = platformFor(location.hostname)
    const requiresChoice = platform === 'general' && valid.editor !== this.generic
    return {
      id: valid.id, platform, insert: !requiresChoice, replace: !requiresChoice && valid.selection.end > valid.selection.start,
      capture: !requiresChoice && valid.selection.end > valid.selection.start, requiresChoice,
    }
  }

  capture(id: string) {
    const valid = this.live(id)
    if (!valid || !this.probe()?.capture) return undefined
    const selection = valid.selection
    if (selection.kind === 'plain') return textLines(valid.baseline.slice(selection.start, selection.end))
    return textLines(selection.range.toString())
  }

  trigger(prefix: string, space = false): Trigger | null {
    const valid = this.live()
    if (!valid || !this.probe()?.insert || valid.selection.start !== valid.selection.end) return null
    const caret = valid.selection.end
    const end = space && /[ \u00a0]/u.test(valid.baseline[caret - 1] ?? '') ? caret - 1 : caret
    const recent = valid.baseline.slice(Math.max(0, end - 45), end)
    const mark = recent.lastIndexOf(prefix)
    if (mark < 0) return null
    const token = recent.slice(mark + prefix.length)
    const start = end - recent.length + mark
    const before = valid.baseline[start - 1]
    if (!/^[\p{L}\p{N}_-]{1,40}$/u.test(token) || before && !/[\s([\u3000]/u.test(before)) return null
    const selection = valid.selection
    if (selection.kind === 'rich' && (selection.range.endContainer.nodeType !== Node.TEXT_NODE ||
        selection.range.endOffset < caret - start)) return null
    return { name: token, text: valid.baseline.slice(start, caret), start, end: caret }
  }

  apply(id: string, mode: Operation, output: string, trigger?: Trigger): WriteResult {
    const answer = (status: WriteResult['status'], code?: string): WriteResult => ({ status, code })
    const bound = this.live(id)
    if (!bound || !this.probe()?.insert) return answer('refused', 'TARGET_STALE')
    if (mode === 'replace' && !this.probe()?.replace) return answer('refused', 'SELECT_TEXT')
    const { editor, selection, baseline } = bound
    if (!output.trim() || output.length > 64 * 1024 || (platformFor(location.hostname) === 'tiktok' && output.length > 5000)) return answer('refused', 'OUTPUT_LIMIT')
    const original = selection.kind === 'rich' ? { ...selection, range: selection.range.cloneRange() } : { ...selection }
    let start = mode === 'insert' ? selection.end : selection.start
    let end = selection.end
    if (mode === 'expand') {
      if (!trigger || baseline.slice(trigger.start, trigger.end) !== trigger.text || trigger.end !== selection.end || selection.start !== selection.end) return answer('refused', 'TARGET_STALE')
      start = trigger.start
      end = trigger.end
    }
    if (isPlain(editor) && editor.maxLength >= 0 && baseline.length + output.length - (end - start) > editor.maxLength) return answer('refused', 'OUTPUT_LIMIT')
    const beforeVisual = visual(editor)
    const protectedNodes = platformFor(location.hostname) === 'gmail' ? [...editor.querySelectorAll(gmailProtected)] : []
    const guard = protectedNodes.length ? new MutationObserver(() => {}) : null
    for (const node of protectedNodes) guard?.observe(node, { childList: true, characterData: true, attributes: true, subtree: true })
    const expected = baseline.slice(0, start) + output + baseline.slice(end)
    this.modifying = true
    try {
      editor.focus({ preventScroll: true })
      if (selection.kind === 'plain' && isPlain(editor)) editor.setSelectionRange(start, end)
      if (selection.kind === 'rich') {
        const range = selection.range.cloneRange()
        if (mode === 'insert') range.collapse(false)
        if (mode === 'expand') range.setStart(range.endContainer, range.endOffset - (end - start))
        if (protectedSelection(editor, range)) return answer('refused', 'TARGET_STALE')
        const view = document.getSelection()
        if (!view) return answer('refused', 'TARGET_STALE')
        view.removeAllRanges()
        view.addRange(range)
      }
      const command = document.execCommand('insertText', false, output)
      if (!command && isPlain(editor) && flat(editor) === baseline) {
        editor.setRangeText(output, start, end, 'end')
        editor.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: output }))
      }
      const result = flat(editor)
      const intact = !guard || (!guard.takeRecords().length && protectedNodes.every((node, index) => editor.querySelectorAll(gmailProtected)[index] === node))
      const correct = isPlain(editor) ? scrub(result) === scrub(expected)
        : comparable(result) === comparable(expected) && (scrub(visual(editor)).includes(scrub(output)) || visual(editor) === beforeVisual && expected === baseline)
      if (!intact || !editor.isConnected || bound.route !== currentRoute()) return answer('unknown', 'WRITE_UNKNOWN')
      if (!correct) return answer(result === baseline && !command ? 'refused' : 'unknown', result === baseline && !command ? 'EDITOR_REFUSED' : 'WRITE_UNKNOWN')
      if (mode === 'expand') this.lastUndo = { editor, route: bound.route, expected: result, before: baseline, caret: original }
      return answer('written')
    } catch {
      return answer('unknown', 'WRITE_UNKNOWN')
    } finally {
      guard?.disconnect()
      this.modifying = false
      this.refresh(editor)
    }
  }

  undo() {
    const undo = this.lastUndo
    if (!undo || this.bound?.editor !== undo.editor || flat(undo.editor) !== undo.expected || currentRoute() !== undo.route) return false
    this.lastUndo = null
    const { editor, caret } = undo
    this.modifying = true
    try {
      editor.focus({ preventScroll: true })
      if (!document.execCommand('undo') || flat(editor) !== undo.before) return false
      if (isPlain(editor) && caret.kind === 'plain') editor.setSelectionRange(caret.start, caret.end)
      if (caret.kind === 'rich') {
        const range = document.createRange()
        const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT)
        let remaining = caret.end
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (remaining <= (node.textContent?.length ?? 0)) {
            range.setStart(node, remaining)
            range.collapse(true)
            document.getSelection()?.removeAllRanges()
            document.getSelection()?.addRange(range)
            break
          }
          remaining -= node.textContent?.length ?? 0
        }
      }
      return true
    } catch { return false } finally { this.modifying = false; this.refresh(editor) }
  }
}
