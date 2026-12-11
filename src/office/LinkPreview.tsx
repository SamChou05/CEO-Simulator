import { useId, useLayoutEffect, useMemo, useRef, useState, type ButtonHTMLAttributes } from 'react'
import { createPortal } from 'react-dom'
import { ArrowDown, MessagesSquare } from 'lucide-react'
import { completionLabel } from '../messageDelivery'
import { chatClock } from '../details/format'
import type { MissionScope } from '../missions/scope'
import type { Panel, Project } from '../types'
import type { Pair } from './connections'
import { history } from './mapReplayHistory'
import { ConversationHistory } from './PairConversation'
import './link-preview.css'

type Anchor = { element: HTMLButtonElement; key: string; project: string; expanded?: boolean }

export function useLinkPreview(
  p: Project,
  routes: Pair[],
  enabled: boolean,
  scope?: MissionScope,
  open?: (panel: Panel) => void,
) {
  const [target, show] = useState<Anchor>()
  const popup = useRef<HTMLDivElement>(null)
  const timer = useRef<number>(undefined)
  const id = useId()
  const project = JSON.stringify([p.id, !!p.demo, scope?.mission.id, scope?.mission.at])
  const pair = enabled && target?.project === project && routes.find((row) => row.key === target.key)
  // Only offer messages that Replay can verify on this layer, in this mission.
  // Keep the same order and receipt identities when the preview expands.
  const rows = useMemo(() => {
    if (!pair) return []
    return history(p, [pair], scope)
      .filter(
        ({ message, link }) =>
          typeof message.text === 'string' &&
          link.receipt &&
          link.target.kind === 'message' &&
          link.target.id === message.id &&
          link.a === message.from &&
          link.b === message.to,
      )
      .map(({ message, link, token }) => ({ m: message, link, key: token }))
  }, [p, pair, scope])
  const latest = rows.at(-1)
  let previous
  if (latest && !target?.expanded)
    for (let i = rows.length - 2; i >= 0; i--)
      if (rows[i].link.a !== latest.link.a) {
        previous = rows[i]
        break
      }
  const peers = latest && p.workers.filter((w) => w.id === latest.link.a || w.id === latest.link.b)
  const expanded = target?.expanded
  function close() {
    window.clearTimeout(timer.current)
    show(undefined)
  }
  function restore() {
    target?.element.focus({ preventScroll: true })
    close()
  }
  function schedule(element: HTMLButtonElement, key: string) {
    if (expanded) return
    close()
    timer.current = window.setTimeout(() => {
      if (element.isConnected && element.matches(':hover, :focus-visible') && !element.closest('[inert]'))
        show({ element, key, project })
    }, 280)
  }
  function leave() {
    window.clearTimeout(timer.current)
    if (!expanded) timer.current = window.setTimeout(close, 180)
  }
  function expand(element: HTMLButtonElement, key: string) {
    window.clearTimeout(timer.current)
    show({ element, key, project, expanded: true })
  }
  useLayoutEffect(() => () => window.clearTimeout(timer.current), [project, enabled])
  useLayoutEffect(() => {
    if (!target) return
    const card = popup.current
    const trigger = target.element
    if (!card || !trigger.isConnected || trigger.closest('[inert]')) return close()
    const place = () => {
      const box = trigger.getBoundingClientRect()
      const margin = 8
      const left = Math.min(
        innerWidth - card.offsetWidth - margin,
        Math.max(margin, box.left + (box.width - card.offsetWidth) / 2),
      )
      const above = box.top - 2 * margin
      const below = innerHeight - box.bottom - 2 * margin
      // Hover never covers the badge. Once opened, leave room for reading
      // even when the window is too short to fit on either side.
      card.style.maxHeight =
        Math.min(innerHeight - 2 * margin, Math.max(above, below, expanded ? 320 : 0)) + 'px'
      const top =
        card.offsetHeight <= below || below > above
          ? box.bottom + margin
          : box.top - card.offsetHeight - margin
      card.style.left = left + 'px'
      card.style.top = Math.max(margin, Math.min(innerHeight - card.offsetHeight - margin, top)) + 'px'
    }
    place()
    const key = (event: KeyboardEvent) => {
      if (event.isComposing || expanded) return
      if (event.key === 'Escape') event.preventDefault()
      close()
    }
    const dismiss = (event: Event) => {
      if (event.target instanceof Node && card.contains(event.target)) return
      close()
    }
    window.addEventListener('keydown', key, true)
    window.addEventListener('pointerdown', dismiss, true)
    window.addEventListener('scroll', dismiss, true)
    window.addEventListener('blur', close)
    window.addEventListener('resize', expanded ? place : close)
    return () => {
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('pointerdown', dismiss, true)
      window.removeEventListener('scroll', dismiss, true)
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', expanded ? place : close)
    }
  }, [target, rows])
  function trigger(row: Pair, hint: string, freeze?: () => void): ButtonHTMLAttributes<HTMLButtonElement> {
    if (!enabled || !row.links.some((link) => link.receipt && link.message))
      return { title: hint, onFocus: freeze }
    return {
      'aria-describedby': pair && pair.key === row.key && latest && !expanded ? id : undefined,
      ...(open && {
        'aria-keyshortcuts': 'ArrowDown',
        'aria-description': 'Down arrow opens messages. Enter opens connection details. Escape returns here.',
      }),
      onPointerEnter: (event) => {
        if (event.pointerType === 'mouse' && !event.buttons) schedule(event.currentTarget, row.key)
      },
      onPointerLeave: leave,
      onFocus: (event) => {
        if (expanded) {
          // Prevent the canvas focus handler from panning a partially visible badge.
          event.stopPropagation()
          return
        }
        freeze?.()
        if (event.currentTarget.matches(':focus-visible')) schedule(event.currentTarget, row.key)
      },
      onBlur: (event) => {
        if (!expanded && !popup.current?.contains(event.relatedTarget)) close()
      },
      onPointerDown: close,
      onKeyDown: (event) => {
        if (
          open &&
          event.key === 'ArrowDown' &&
          !event.nativeEvent.isComposing &&
          !event.altKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.shiftKey
        ) {
          event.preventDefault()
          expand(event.currentTarget, row.key)
        }
      },
    }
  }
  const clock = useMemo(() => (enabled ? chatClock() : undefined), [enabled])
  const preview =
    clock &&
    target &&
    latest &&
    peers?.length === 2 &&
    createPortal(
      <div
        ref={popup}
        className={expanded ? 'map-link-preview map-inspector' : 'map-link-preview'}
        role={expanded ? 'dialog' : undefined}
        aria-label={expanded ? 'Messages between ' + peers[0].name + ' and ' + peers[1].name : undefined}
        onPointerEnter={() => window.clearTimeout(timer.current)}
        onPointerLeave={leave}
        onFocus={(event) => event.stopPropagation()}
        onBlur={(event) => {
          if (expanded && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) close()
        }}
        onKeyDown={(event) => {
          // Portal events would otherwise pan the canvas or clear the selection.
          event.stopPropagation()
          if (
            expanded &&
            event.key === 'Escape' &&
            !event.nativeEvent.isComposing &&
            !event.defaultPrevented
          ) {
            event.preventDefault()
            restore()
          }
        }}
      >
        {expanded && open ? (
          <ConversationHistory
            p={p}
            rows={rows}
            peers={peers}
            reviews={[]}
            preview
            clear={restore}
            open={(panel) => {
              restore()
              open(panel)
            }}
          />
        ) : (
          <>
            <div role="tooltip" id={id}>
              {(previous ? [previous, latest] : [latest]).map(({ m: message, link, key }) => (
                <div key={key} data-side={peers[0].id === link.a ? 'left' : 'right'}>
                  <div>
                    <strong>{link.heading}</strong>
                    <time>{clock(message.at).label}</time>
                  </div>
                  <p dir="auto">{message.text.slice(0, 500)}</p>
                  <small>
                    {[
                      message.completionRule && completionLabel(message),
                      link.state,
                      link.pending,
                      link.accountWait,
                      link.receipt?.state === 'reply' && link.receipt.text,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                </div>
              ))}
            </div>
            {open && (
              <button
                type="button"
                className="map-link-expand"
                tabIndex={-1}
                onClick={() => expand(target.element, target.key)}
              >
                <MessagesSquare size={15} aria-hidden />
                {rows.length > 1 ? 'View all ' + rows.length + ' messages' : 'View message'}
                <kbd aria-hidden>
                  <ArrowDown size={13} />
                </kbd>
              </button>
            )}
          </>
        )}
      </div>,
      document.body,
    )
  return { trigger, preview }
}
