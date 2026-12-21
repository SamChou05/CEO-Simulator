import { useLayoutEffect, useRef, type SyntheticEvent } from 'react'
import { agentLabel } from './agentLabel'
import type { Panel, Project } from './types'

const names: Record<string, string> = {
  splitChats: 'Split chats',
  tools: 'Project tools',
  discover: 'Find Codex threads',
  incoming: 'Incoming context',
  shareNote: 'Share note with another project',
  sendResult: 'Assign result to another project',
  repo: 'Open repository',
  choose: 'Choose a project',
  event: 'Activity',
  git: 'Git changes',
  settings: 'Settings',
  brief: 'Project brief',
  issue: 'Review decision',
  terminal: 'Terminal',
  preview: 'App preview',
  teams: 'Team templates',
  templateRule: 'Review template rule',
  missions: 'Missions',
  usage: 'Usage and limits',
  attention: 'Attention center',
  github: 'GitHub',
  files: 'Project files',
}

export function panelLabel(panel: Panel, project: Project) {
  if (panel.kind === 'thread') {
    const worker = project.workers.find((w) => w.id === panel.id)
    return worker ? 'Thread with ' + agentLabel(project.workers, worker) : 'Agent thread'
  }
  if (panel.kind === 'worker' && panel.parentThread) return 'New subthread'
  if (panel.kind === 'worker' && panel.replyFork) return 'Fork from this reply'
  if (panel.kind === 'worker' && panel.importThread) return 'Import a thread'
  if (panel.kind === 'worker') return panel.id ? 'Edit agent' : 'Add agent'
  if (panel.kind === 'codeReview')
    return panel.tab === 'producer' ? 'Code destinations' : 'Code prerequisites'
  if (panel.kind === 'brief' && panel.lookupEvent) return 'Brief lookup'
  if (panel.kind === 'task') return panel.id ? 'Task details' : 'New task'
  if (panel.kind === 'message') {
    if (panel.id) return 'Message details'
    // Name the lazy-loading panel before its active heading is mounted.
    if (panel.tab === 'rule')
      return project.completionRules?.some((r) => r.from === panel.worker && r.to === panel.source)
        ? 'Edit rule'
        : 'New rule'
    if (panel.tab === 'question' || panel.tab === 'handoff') return 'New ' + panel.tab
    return 'New message'
  }
  return names[panel.kind] || panel.kind
}

const targets = 'a[href],button,input,select,textarea,summary,iframe,[tabindex],[contenteditable="true"]'
function tabbable(container: HTMLElement) {
  return Array.from(container.querySelectorAll<HTMLElement>(targets)).filter(
    (el) =>
      el.tabIndex >= 0 &&
      !el.matches(':disabled') &&
      !el.closest('[inert]') &&
      el.getClientRects().length &&
      getComputedStyle(el).visibility !== 'hidden',
  )
}

// Keep the backdrop clickable, but remove everything underneath it from both
// the tab sequence and the accessibility tree. Preserve any pre-existing inert.
function isolate(dialog: HTMLElement, root: HTMLElement) {
  const blocked = new Map<HTMLElement, string | null>()
  for (let el = dialog; el !== root && el.parentElement; el = el.parentElement) {
    for (const sibling of el.parentElement.children) {
      if (
        sibling === el ||
        !(sibling instanceof HTMLElement) ||
        sibling.inert ||
        sibling.matches('.nav-shade,.toast')
      )
        continue
      blocked.set(sibling, sibling.getAttribute('aria-hidden'))
      sibling.inert = true
      sibling.setAttribute('aria-hidden', 'true')
    }
  }
  return () => {
    for (const [el, hidden] of blocked) {
      el.inert = false
      if (hidden === null) el.removeAttribute('aria-hidden')
      else el.setAttribute('aria-hidden', hidden)
    }
  }
}

type Layer = 'search' | 'departure' | 'panel' | 'dock' | 'sidebar' | 'feed' | null

export function useModalFocus(layer: Layer, panel?: Panel) {
  const root = useRef<HTMLDivElement>(null)
  const previous = useRef<Layer>(null)
  const remembered = useRef(new WeakMap<HTMLElement, HTMLElement>())
  const beforeSearch = useRef<HTMLElement | null>(null)
  const searchedFrom = useRef<Panel | undefined>(undefined)

  // Remember each level independently, before React hides or removes it. Some
  // browsers don't focus a button on pointer activation, so record clicks too.
  const remember = (event: SyntheticEvent<HTMLDivElement>) => {
    if (!(event.target instanceof Element)) return
    const target = event.target.closest<HTMLElement>(targets)
    if (!target || target.closest('.palette,.toast')) return
    const scope = target.closest<HTMLElement>('[role="dialog"]') || event.currentTarget
    remembered.current.set(scope, target)
    beforeSearch.current = target
  }
  useLayoutEffect(() => {
    const app = root.current
    if (!app) return
    const prior = previous.current
    previous.current = layer
    if (!layer && !prior) return
    const scope = layer ? app.querySelector<HTMLElement>('[data-active-layer="' + layer + '"]') : app
    if (!scope) return
    const trap = layer && layer !== 'dock'
    // Cancelling a search should restore the exact opener, even outside a
    // docked thread. Choosing a new thread should move focus into that thread.
    if (layer === 'search' && prior !== 'search') searchedFrom.current = panel
    const preferred = prior === 'search' && searchedFrom.current === panel ? beforeSearch.current : null
    const focused = document.activeElement
    if (!scope.contains(focused)) {
      if (preferred?.isConnected && (!trap || scope.contains(preferred))) {
        preferred.focus({ preventScroll: true })
      }
      if (
        !scope.contains(document.activeElement) &&
        !(layer === 'dock' && preferred === document.activeElement)
      ) {
        const trigger = remembered.current.get(scope)
        // The empty-office action disappears when the first desk replaces it.
        const desk =
          !layer && trigger?.closest('.empty-office') && !trigger.isConnected
            ? scope.querySelector<HTMLElement>('.office .select-agent')
            : null
        ;(desk || trigger)?.focus({ preventScroll: true })
        if (!scope.contains(document.activeElement)) {
          const initial = scope.querySelector<HTMLElement>('.tl-heading select, .quick-input input')
          const fallback = initial || (layer ? scope : tabbable(scope)[0])
          fallback?.focus({ preventScroll: true })
        }
      }
    }
    if (!trap) return
    const release = isolate(scope, app)

    const cycle = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || event.defaultPrevented || event.isComposing) return
      const items = tabbable(scope)
      const i = items.findIndex((el) => el === document.activeElement)
      if (i < 0 || (event.shiftKey ? i === 0 : i === items.length - 1)) {
        event.preventDefault()
        const next = (event.shiftKey ? items.at(-1) : items[0]) || scope
        next.focus()
      }
    }
    // xterm consumes Tab and Escape for the shell. Offer a way out without
    // forwarding a keystroke to the running program.
    const leaveTerminal = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        !event.shiftKey ||
        !(event.target instanceof Element) ||
        !event.target.closest('.term-host')
      )
        return
      event.preventDefault()
      event.stopPropagation()
      scope.querySelector<HTMLElement>('.term-heading .icon-btn')?.focus()
    }
    window.addEventListener('keydown', cycle)
    window.addEventListener('keydown', leaveTerminal, true)
    return () => {
      window.removeEventListener('keydown', cycle)
      window.removeEventListener('keydown', leaveTerminal, true)
      release()
    }
  }, [layer, panel])
  // An inline tool can keep the text field focused on pointer activation.
  // Record the actual keyboard target before a shortcut covers that field.
  return { ref: root, onFocusCapture: remember, onClickCapture: remember, onKeyDownCapture: remember }
}
