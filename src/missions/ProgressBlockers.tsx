import { useId, useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, CircleAlert } from 'lucide-react'
import type { DetailProps } from '../types'
import type { missionStalls } from './ProgressStalls.mjs'
import './ProgressBlockers.css'

type Props = Pick<DetailProps, 'open'> & {
  summary: ReturnType<typeof missionStalls>
}

const impact = (n: number) => (n === 1 ? '1 stage affected' : n + ' stages affected')

export default function ProgressBlockers({ summary, open }: Props) {
  const { items, affected } = summary
  const [expanded, expand] = useState(false)
  const id = useId()
  const button = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLElement>(null)
  const focusHere = useRef(false)
  const visible = expanded && !!items.length
  useLayoutEffect(() => {
    if (visible) panel.current?.focus()
    else if (expanded) expand(false)
  }, [visible, expanded])
  const root = useRef<HTMLDivElement>(null)
  // A live decision may clear while it has keyboard focus. Keep the next
  // action reachable, without moving focus out of another open panel.
  useLayoutEffect(() => {
    if (focusHere.current && document.activeElement === document.body) {
      const fallback = root.current
        ?.closest('.ms-workflow')
        ?.querySelector<HTMLButtonElement>('.ms-switch button')
      ;(panel.current ?? button.current ?? fallback)?.focus()
    }
  })
  return (
    <div
      className="ms-blockers"
      ref={root}
      onFocus={() => {
        focusHere.current = true
      }}
      onBlur={() => {
        focusHere.current = false
      }}
      onKeyDown={(event) => {
        if (!visible || event.key !== 'Escape') return
        event.preventDefault()
        expand(false)
        button.current?.focus()
      }}
    >
      {!!items.length && (
        <button
          className="ms-blocker-toggle"
          aria-label={'Review blockers (' + items.length + ')'}
          aria-describedby={id + '-impact ' + id + '-causes'}
          aria-expanded={visible}
          aria-controls={visible ? id : undefined}
          ref={button}
          onClick={() => expand(!visible)}
        >
          <CircleAlert size={15} aria-hidden="true" />
          <strong>Review blockers ({items.length})</strong>
          <span id={id + '-impact'}>{impact(affected)}</span>
          <ChevronDown size={15} aria-hidden="true" />
          <span id={id + '-causes'} className="ms-blocker-breakdown">
            {summary.breakdown}
          </span>
        </button>
      )}
      {visible && (
        <section aria-label="Mission blockers" id={id} ref={panel} tabIndex={0}>
          <p className="ms-muted">The total includes dependent stages and counts each stage once.</p>
          {items.map((item) => (
            <button
              key={item.key}
              className="ms-blocker-action"
              onClick={() => open(item.panel)}
              title={(item.stages.length === 1 ? 'Stage ' : 'Stages ') + item.stages.join(', ')}
            >
              <span className="ms-blocker-cause">
                <strong>{item.label}</strong>
                {item.owner && ' · ' + item.owner}
              </span>
              <span className="ms-muted">{impact(item.stages.length)}</span>
              <span className="ms-blocker-title" title={item.title}>
                {item.title}
              </span>
              <ChevronRight size={14} aria-hidden="true" />
            </button>
          ))}
        </section>
      )}
    </div>
  )
}
