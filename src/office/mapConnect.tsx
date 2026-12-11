import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { ArrowDownLeft, ArrowRight, Check, Link2, X } from 'lucide-react'
import { uniqueById } from '../records'
import type { Worker } from '../types'
import { dropTarget, drawWire, placePair, sizePorts } from './mapConnectPreview'
import './map-connect.css'

type Options = {
  workers: Worker[]
  viewport: RefObject<HTMLDivElement | null>
  visitKey: string
  onConnect: (from: string, to: string) => void
}

type Press = { pointer: number; x: number; y: number; moved: boolean }
type PortEvent = ReactPointerEvent<HTMLButtonElement>

export function useMapConnect({ workers, viewport, visitKey, onConnect }: Options) {
  const marker = useId()
  const path = useRef<SVGPathElement>(null)
  const press = useRef<Press | null>(null)
  const pair = useRef<HTMLDivElement>(null)
  const [draft, setDraft] = useState<{ from?: string; toolbar?: boolean; dragging?: boolean }>()
  const [hover, setHover] = useState<string>()
  const pendingFocus = useRef<'choose' | 'toolbar' | null>(null)
  const from = draft?.from
  const eligible = new Map(
    uniqueById(workers)
      .filter((w) => !w.archived && w.provider !== 'claude')
      .map((w) => [w.id, w.name]),
  )
  const available = eligible.size >= 2
  function cancel() {
    press.current = null
    path.current?.removeAttribute('d')
    setHover(undefined)
    setDraft(undefined)
  }
  // Only explicit cancellation should return to the toolbar. A completed
  // connection, new modal or incoming snapshot must keep its own focus.
  function dismiss() {
    if (draft?.toolbar || document.activeElement?.matches('.map-wire-cancel'))
      pendingFocus.current = 'toolbar'
    cancel()
  }
  useLayoutEffect(() => {
    const request = pendingFocus.current
    pendingFocus.current = null
    const map = viewport.current?.closest('.team-map')
    const active = document.activeElement
    if (!request || !map || (active !== document.body && !map.contains(active))) return
    if (active?.closest('dialog,[role="dialog"]')) return
    if (request === 'toolbar') map.querySelector<HTMLButtonElement>('.map-wire-start')?.focus()
    else if (from)
      map
        .querySelector<HTMLButtonElement>(
          '.team-map-node:has(.map-connect-port[data-mode="target"]) .map-card-focus',
        )
        ?.focus()
    else map.querySelector<HTMLButtonElement>('.map-connect-port')?.focus()
  }, [draft, viewport])
  // A receipt or activity update can arrive mid-gesture. Only retain the
  // selection if the map and displayed addresses still mean the same thing.
  const roster = JSON.stringify(
    workers.map((w) => [w.id, w.name, w.role, w.archived, w.provider, w.accountId, w.cwd, w.codex]),
  )
  useLayoutEffect(() => {
    // A card becomes an inspector button again on cancellation. Releasing
    // Space after a roster change must not select it as the next sender.
    const active = document.activeElement
    if (draft && active?.matches('.map-card-focus') && viewport.current?.contains(active))
      viewport.current.focus({ preventScroll: true })
    cancel()
  }, [visitKey, roster])
  useLayoutEffect(() => {
    if (!available) return
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.isComposing || (!draft && !press.current)) return
      if (event.target instanceof Element && event.target.closest('dialog,[role="dialog"]')) return
      if (
        !press.current &&
        event.target instanceof Node &&
        event.target !== document.body &&
        !viewport.current?.closest('.team-map')?.contains(event.target)
      )
        return
      event.preventDefault()
      dismiss()
    }
    window.addEventListener('blur', cancel)
    window.addEventListener('keydown', escape, true)
    return () => {
      window.removeEventListener('blur', cancel)
      window.removeEventListener('keydown', escape, true)
    }
  }, [viewport, draft, available])

  function start(sender?: string) {
    if (!available) return
    if (document.activeElement?.matches(':focus-visible')) pendingFocus.current = 'choose'
    setDraft({ toolbar: true, from: sender && eligible.has(sender) ? sender : undefined })
  }
  function pick(id: string) {
    if (!available || !eligible.has(id) || press.current) return
    if (!from) return setDraft({ ...draft, from: id })
    if (from === id) return dismiss()
    cancel()
    if (eligible.has(from)) onConnect(from, id)
  }
  // A recipient is also previewable after choosing a sender with a tap or
  // the keyboard. Chat buttons and move handles keep their own actions.
  useLayoutEffect(() => {
    const view = viewport.current
    if (!view || !from || draft?.dragging) return
    function inspect(target: EventTarget | null) {
      const card = target instanceof Element && target.closest('.map-card-focus,.map-connect-port')
      const node = card && card.closest<HTMLElement>('.team-map-node')
      setHover(
        node && view?.contains(node) && node.querySelector('.map-connect-port[data-mode="target"]')
          ? node.dataset.worker
          : undefined,
      )
    }
    function enter(event: PointerEvent | FocusEvent) {
      inspect(event.target)
    }
    function leave(event: PointerEvent | FocusEvent) {
      inspect(event.relatedTarget)
    }
    inspect(document.activeElement)
    view.addEventListener('pointerover', enter)
    view.addEventListener('pointerout', leave)
    view.addEventListener('focusin', enter)
    view.addEventListener('focusout', leave)
    return () => {
      view.removeEventListener('pointerover', enter)
      view.removeEventListener('pointerout', leave)
      view.removeEventListener('focusin', enter)
      view.removeEventListener('focusout', leave)
    }
  }, [from, draft?.dragging, viewport])

  useLayoutEffect(() => {
    const view = viewport.current
    if (!from || !view) return
    const source = view.querySelector<HTMLElement>('.map-connect-port[data-mode="source"]')
    const target = view.querySelector<HTMLElement>('.map-connect-port[data-hover="true"]')
    if (!source) return
    function refresh() {
      if (!view || !source || !path.current) return
      const point = press.current
      if (point?.moved) {
        const id = dropTarget(view, point, from)
        if (id !== hover) return setHover(id)
      }
      drawWire(path.current, source, target, point?.moved ? point : undefined)
      if (target && pair.current) placePair(view, target, pair.current)
    }
    refresh()
    const resize = new ResizeObserver(refresh)
    resize.observe(view)
    if (view.firstElementChild) resize.observe(view.firstElementChild)
    view.addEventListener('scroll', refresh)
    return () => {
      resize.disconnect()
      view.removeEventListener('scroll', refresh)
    }
  }, [draft, from, hover, viewport])

  function move(event: PortEvent, id: string) {
    const p = press.current
    if (!p || p.pointer !== event.pointerId || (from && from !== id)) return
    if (!p.moved) {
      if (Math.hypot(event.clientX - p.x, event.clientY - p.y) < 5) return
      p.moved = true
      setDraft({ from: id, dragging: true })
    }
    p.x = event.clientX
    p.y = event.clientY
    const target = dropTarget(viewport.current, p, id)
    setHover(target)
    // While travelling between cards update only the loose end of the wire.
    if (!target && path.current) drawWire(path.current, event.currentTarget, null, p)
  }
  function release(event: PortEvent, id: string) {
    const p = press.current
    if (!p || p.pointer !== event.pointerId) return
    press.current = null
    const at = { x: event.clientX, y: event.clientY }
    const target = dropTarget(viewport.current, at, p.moved ? id : undefined)
    if (!p.moved && target === id) return pick(id)
    cancel()
    // Never silently switch recipients if the canvas shifted at release.
    if (p.moved && target && target === hover && target !== id && eligible.has(id) && eligible.has(target))
      onConnect(id, target)
  }
  function port(id: string) {
    if (!available || !eligible.has(id)) return null
    const source = from === id
    const label =
      (source ? 'Cancel connection from ' : from ? 'Connect to ' : 'Connect from ') + eligible.get(id)
    const Icon = source ? (draft?.dragging ? Link2 : X) : hover === id ? Check : from ? ArrowDownLeft : Link2
    return (
      <button
        type="button"
        className="map-connect-port"
        data-mode={source ? 'source' : from ? 'target' : draft ? 'pick' : undefined}
        data-hover={hover === id}
        aria-label={label}
        title={draft ? label : label + ' · Drag or select two agents'}
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0 || press.current) return
          event.currentTarget.setPointerCapture(event.pointerId)
          press.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, moved: false }
        }}
        onPointerMove={(event) => move(event, id)}
        onPointerUp={(event) => release(event, id)}
        onPointerCancel={(event) => {
          if (press.current?.pointer === event.pointerId) cancel()
        }}
        onLostPointerCapture={(event) => {
          if (press.current?.pointer === event.pointerId) cancel()
        }}
        onClick={(event) => {
          // Pointer releases already handled both taps and drags.
          if (event.detail === 0) pick(id)
        }}
      >
        <Icon size={15} aria-hidden />
      </button>
    )
  }
  const overlay = available && (
    <>
      <svg
        ref={sizePorts}
        className="map-connect-preview"
        data-dragging={draft?.dragging}
        data-snapped={!!hover}
        width="100%"
        height="100%"
        aria-hidden
      >
        <defs>
          <marker
            id={marker}
            viewBox="0 0 12 12"
            refX="11"
            refY="6"
            markerWidth="5"
            markerHeight="5"
            orient="auto"
          >
            <path d="M0 0 L12 6 L0 12 L3 6 Z" fill="currentColor" />
          </marker>
        </defs>
        <path ref={path} fill="none" stroke="currentColor" markerEnd={'url(#' + marker + ')'} />
      </svg>
      {from &&
        hover &&
        viewport.current &&
        createPortal(
          <div ref={pair} className="map-connect-pair" role="status" aria-atomic="true">
            <bdi>{eligible.get(from)}</bdi>
            <ArrowRight size={16} aria-label="to" role="img" />
            <bdi>{eligible.get(hover)}</bdi>
          </div>,
          viewport.current,
        )}
    </>
  )
  function cardAction(id: string) {
    if (!draft) return
    if (!eligible.has(id)) return 'unavailable'
    return from === id ? 'cancel' : from ? 'recipient' : 'sender'
  }
  return { port, overlay, start, cancel, dismiss, available, connecting: !!draft, pick, from, cardAction }
}
