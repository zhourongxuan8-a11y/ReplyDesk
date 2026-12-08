import { platformFor, uid } from '../model.ts'
import { rpc, type HostCommand, type Scope, type ShortcutCandidate } from '../protocol.ts'
import { editorFor, TargetTracker, type Trigger } from './targets.ts'

const initialized = '__replydesk_content_1__'
const isolated = globalThis as typeof globalThis & Record<string, boolean | undefined>
if (!isolated[initialized] && window === window.top) {
  isolated[initialized] = true
  connect()
}

function connect() {
  const tracker = new TargetTracker()
  let scope: Scope | null = null
  let listeners: AbortController | null = null
  let mutations: MutationObserver | null = null
  let chatChanges: MutationObserver | null = null
  let header: Element | null = null
  let composing = false
  let spaceTyped = false
  let candidateNonce = 0
  let shown: { value: ShortcutCandidate; target: string; trigger: Trigger } | null = null
  let buttonHost: HTMLElement | null = null
  let panel: { host: HTMLElement; nonce: string } | null = null
  let route = location.href
  let noticeTimer: number | undefined

  const isOwned = (target: EventTarget | null) => !!target && (target === panel?.host || target === buttonHost)
  const strings = (zh: string, en: string) => scope?.uiLanguage === 'en' ? en : zh
  function hideCandidate() {
    candidateNonce++
    shown = null
    buttonHost?.remove()
    buttonHost = null
    window.clearTimeout(noticeTimer)
  }
  function resetTarget() {
    tracker.clear()
    hideCandidate()
    closePanel(false)
  }
  function closePanel(focus = true) {
    const current = panel
    panel = null
    if (!current) return
    current.host.remove()
    void rpc({ kind: 'hostClosed', nonce: current.nonce }).catch(() => {})
    if (focus) tracker.refocus()
  }
  function positionSuggestion(host: HTMLElement) {
    const editor = tracker.selected()
    const editing = editor?.getBoundingClientRect()
    if (!editing || !editor) return
    const selection = document.getSelection()
    const near = selection?.rangeCount && editor.contains(selection.anchorNode)
      ? selection.getRangeAt(0).getBoundingClientRect() : undefined
    const bound = near && near.width + near.height > 0 ? near : editing
    const x = Math.max(8, Math.min(bound.left, innerWidth - 300))
    const y = bound.top < 74 ? bound.bottom + 7 : bound.top - 43
    host.style.setProperty('left', x + 'px', 'important')
    host.style.setProperty('top', Math.max(8, y) + 'px', 'important')
  }
  function shell(kind: 'suggestion' | 'panel') {
    const el = document.createElement('div')
    el.dataset.replydeskSurface = kind
    const guarded: Record<string, string> = {
      all: 'initial', position: 'fixed', 'z-index': '2147483647',
      display: 'block', 'color-scheme': 'light dark',
    }
    if (kind === 'panel') guarded.inset = '0'
    for (const [key, value] of Object.entries(guarded)) el.style.setProperty(key, value, 'important')
    const shadow = el.attachShadow({ mode: 'closed' })
    return { el, shadow }
  }
  function button(label: string) {
    const control = document.createElement('button')
    control.type = 'button'
    control.textContent = label
    const dark = matchMedia('(prefers-color-scheme: dark)').matches
    control.style.cssText = [
      'font:600 13px system-ui', 'padding:10px 13px', 'border-radius:16px',
      dark ? 'border:1px solid #46556f;color:#e8effc;background:#202c40' : 'border:1px solid #ced9ec;color:#334455;background:#f9fbff',
      'cursor:pointer', 'box-shadow:inset 1px 1px #ffffff18, 5px 12px 32px #253b663d',
      'max-width:min(285px,calc(100vw - 16px))', 'overflow:hidden', 'text-overflow:ellipsis', 'white-space:nowrap',
    ].join(';')
    control.addEventListener('pointerdown', event => event.preventDefault())
    return control
  }
  function announce(message: string, undo = false) {
    hideCandidate()
    const { el, shadow } = shell('suggestion')
    const control = button(message)
    if (undo) control.addEventListener('click', () => {
      announce(tracker.undo() ? strings('已恢复指令', 'Shortcut restored') : strings('请检查输入框并使用网页撤销', 'Check the editor and use its undo'))
    })
    control.setAttribute('aria-live', 'polite')
    shadow.append(control)
    document.documentElement.append(el)
    buttonHost = el
    positionSuggestion(el)
    noticeTimer = window.setTimeout(() => { if (buttonHost === el) hideCandidate() }, undo ? 6000 : 3200)
  }
  function showCandidate(value: ShortcutCandidate, target: string, trigger: Trigger) {
    hideCandidate()
    shown = { value, target, trigger }
    const { el, shadow } = shell('suggestion')
    const control = button(value.title + '  ·  ' + value.brand + '  ·  Tab')
    control.title = strings('展开话术', 'Expand reply')
    control.addEventListener('click', () => { void accept(false) })
    shadow.append(control)
    document.documentElement.append(el)
    buttonHost = el
    positionSuggestion(el)
  }
  async function lookup(automatic: boolean) {
    const trigger = scope?.instructions && !composing ? tracker.trigger(scope.prefix, automatic) : null
    const target = tracker.probe()
    hideCandidate()
    if (!trigger || !target) return
    const revision = candidateNonce
    try {
      const value = await rpc<ShortcutCandidate | null>({ kind: 'hostLookup', name: trigger.name })
      if (!value || revision !== candidateNonce || tracker.probe()?.id !== target.id) return
      if (automatic) {
        shown = { value, target: target.id, trigger }
        await accept(true)
      } else showCandidate(value, target.id, trigger)
    } catch { /* the editor keeps the typed text */ }
  }
  async function accept(space: boolean) {
    const picked = shown
    hideCandidate()
    if (!picked || composing || tracker.probe()?.id !== picked.target) return
    try {
      const result = await rpc<{ status: string; code?: string }>({
        kind: 'hostTrigger', id: uid(), shortcut: picked.value.id, target: picked.target, trigger: picked.trigger, space,
      })
      if (result.status === 'unknown') announce(strings('请先检查编辑框', 'Check the editor before trying again'))
    } catch { announce(strings('指令未展开，原输入已保留', 'Shortcut kept. Open ReplyDesk to try again')) }
  }
  function showPanel(nonce: string) {
    if (!listeners || !scope?.allowed) return false
    closePanel(false)
    hideCandidate()
    const { el, shadow } = shell('panel')
    el.style.setProperty('background', 'rgba(29,45,76,.24)', 'important')
    el.style.setProperty('display', 'grid', 'important')
    el.style.setProperty('place-items', 'center', 'important')
    const frame = document.createElement('iframe')
    const url = chrome.runtime.getURL('palette.html')
    const origin = 'chrome-extension://' + chrome.runtime.id
    frame.src = url
    frame.title = 'ReplyDesk'
    frame.allow = 'clipboard-write ' + origin
    frame.style.cssText = [
      'display:block', 'border:0', 'width:min(720px,calc(100vw - 32px))', 'height:min(660px,calc(100vh - 48px))',
      'border-radius:27px', 'outline:1px solid #ffffff55', 'box-shadow:9px 24px 78px #17254e55', 'background:transparent',
    ].join(';')
    frame.addEventListener('load', event => {
      if (!event.isTrusted || panel?.nonce !== nonce) return
      frame.contentWindow?.postMessage({ kind: 'replydeskActivate', nonce }, origin)
      frame.focus()
    }, { once: true })
    shadow.append(frame)
    el.addEventListener('click', event => { if (!event.composedPath().includes(frame)) closePanel() })
    panel = { host: el, nonce }
    document.documentElement.append(el)
    return true
  }
  function syncConversation() {
    if (location.href !== route) {
      route = location.href
      resetTarget()
    }
    if (platformFor(location.hostname) !== 'whatsapp') return
    const current = document.querySelector('#main header')
    if (current === header) return
    if (header) resetTarget()
    chatChanges?.disconnect()
    header = current
    if (header) {
      chatChanges = new MutationObserver(resetTarget)
      chatChanges.observe(header, { childList: true, characterData: true, subtree: true })
    }
  }
  function disable() {
    listeners?.abort()
    listeners = null
    mutations?.disconnect()
    chatChanges?.disconnect()
    header = null
    scope = null
    resetTarget()
  }
  function listen() {
    if (listeners) return
    listeners = new AbortController()
    const options = { signal: listeners.signal, capture: true }
    document.addEventListener('focusin', event => {
      if (isOwned(event.target)) return
      if (!editorFor(event.target)) { tracker.clear(); hideCandidate(); return }
      if (tracker.selected() && tracker.selected() !== editorFor(event.target)) { tracker.clear(); hideCandidate() }
      tracker.refresh(event.target)
    }, options)
    document.addEventListener('pointerdown', event => {
      if (!isOwned(event.target) && !editorFor(event.target)) { tracker.clear(); hideCandidate() }
    }, options)
    document.addEventListener('pointerup', event => { if (!isOwned(event.target)) tracker.refresh(event.target) }, options)
    document.addEventListener('selectionchange', () => tracker.refresh(), options)
    document.addEventListener('compositionstart', () => { composing = true; hideCandidate() }, options)
    document.addEventListener('compositionend', () => { composing = false; hideCandidate() }, options)
    document.addEventListener('input', event => {
      const input = event as InputEvent
      tracker.refresh(input.target)
      const specialSpace = spaceTyped && input.data === ' '
      spaceTyped = false
      if (composing || input.isComposing || !input.isTrusted || input.inputType !== 'insertText' || !editorFor(input.target)) hideCandidate()
      else void lookup(specialSpace)
    }, options)
    document.addEventListener('keydown', event => {
      if (event.isComposing || composing || !event.isTrusted) return
      if (panel && event.key === 'Escape') { closePanel(); return }
      if (event.key === 'Escape') { hideCandidate(); return }
      if (!editorFor(event.target)) return
      if (event.key === ' ' && !event.ctrlKey && !event.altKey && !event.metaKey && scope?.trigger === 'space') spaceTyped = true
      if (event.key === 'Tab' && shown && !event.shiftKey && tracker.probe()?.id === shown.target) {
        event.preventDefault()
        event.stopImmediatePropagation()
        void accept(false)
      }
    }, options)
    window.addEventListener('popstate', syncConversation, options)
    window.addEventListener('hashchange', syncConversation, options)
    window.addEventListener('resize', () => { if (buttonHost) positionSuggestion(buttonHost) }, options)
    mutations = new MutationObserver(syncConversation)
    mutations.observe(document.documentElement, { childList: true, subtree: true })
    syncConversation()
    tracker.refresh()
  }
  async function init() {
    try {
      const next = await rpc<Scope>({ kind: 'hostHello' })
      if (!next.allowed) { disable(); return }
      scope = next
      listen()
    } catch { disable() }
  }
  const writes = new Map<string, ReturnType<TargetTracker['apply']>>()
  chrome.runtime.onMessage.addListener((incoming: HostCommand, sender, reply) => {
    if (sender.id !== chrome.runtime.id || !incoming?.hostCommand) return
    switch (incoming.hostCommand) {
      case 'reload': void init().then(() => reply(!!scope)); return true
      case 'stop': disable(); reply(true); break
      case 'probe': reply(scope?.allowed ? tracker.probe() : null); break
      case 'choose': reply(scope?.allowed ? tracker.chooseGeneric() : null); break
      case 'closePalette': closePanel(); reply(true); break
      case 'showPalette': reply(showPanel(incoming.nonce)); break
      case 'capture': reply(scope?.allowed ? tracker.capture(incoming.target) : undefined); break
      case 'write': {
        if (!scope?.allowed) { reply({ status: 'refused', code: 'PERMISSION_REQUIRED' }); break }
        let result = writes.get(incoming.id)
        if (!result) {
          result = tracker.apply(incoming.target, incoming.mode, incoming.output, incoming.trigger)
          writes.set(incoming.id, result)
          if (writes.size > 100) writes.delete(writes.keys().next().value!)
          if (result.status === 'written' && incoming.mode === 'expand') announce(strings('已展开 · 撤销', 'Expanded · Undo'), true)
        }
        reply(result)
        break
      }
    }
  })
  void init()
}
