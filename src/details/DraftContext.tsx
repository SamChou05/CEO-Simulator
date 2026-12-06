import { BookOpen, Scissors, Undo2 } from 'lucide-react'
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { decisionRevision, readableDecision } from '../../server/decision-gates.mjs'
import { uniqueById } from '../records'
import { usePanel } from './context'
import './draft-context.css'

type Decision = { id: string; at: number; revision: number; text: string }

const quote = (d: Decision) => '[Project decision · v' + d.revision + ']\n' + d.text
const same = (a: Decision, b: Decision) =>
  a.id === b.id && a.at === b.at && a.revision === b.revision && a.text === b.text

// Copies are plain editable text. Keep their provenance local to this composer
// so both the editor and the recipient preview can warn about later changes.
export function useDraftDecisions(available: boolean) {
  const { p } = usePanel()
  const [copies, setCopies] = useState<Decision[]>([])
  const choices = useMemo(
    () =>
      available
        ? uniqueById(p.notes)
            .filter((n) => !n.withdrawn && readableDecision(n))
            .map((n) => ({ id: n.id, at: n.at, revision: decisionRevision(n), text: n.text }))
        : [],
    [available, p.notes],
  )
  function warning(text: string) {
    const stale = copies.find((d) => text.includes(quote(d)) && !choices.some((n) => same(n, d)))
    if (stale)
      return (
        <p role="alert" className="rd-box rd-callout">
          Check the copied v{stale.revision} decision before sending. It changed or is unavailable in the
          brief.
        </p>
      )
  }
  function remember(d: Decision) {
    setCopies((prior) => [...prior.filter((item) => !same(item, d)), d])
  }
  return { choices, warning, remember }
}

const omission = '[… middle omitted …]'

// Keep both ends verbatim. Prefer sentence or line boundaries, then spaces.
// Never split a long identifier or turn a quoted decision into a partial rule.
function excerpt(text: string) {
  if (text.length < 700 || text.includes(omission) || text.includes('[Project decision ·')) return
  const edge = Math.min(320, Math.floor(text.length / 4))
  const first = text.slice(0, edge)
  const last = text.slice(-edge)
  const breaks = /\n|[.!?](?=\s)|[。！？]/g
  const left = Array.from(first.matchAll(breaks)).at(-1)?.index ?? first.search(/\s\S*$/)
  const right = last.slice(0, -1).search(breaks)
  const end = right < 0 ? last.search(/\s/) : right
  if (left < 0 || end < 0) return
  const head = first.slice(0, left + 1).trimEnd()
  const tail = last.slice(end + 1).trimStart()
  if (!head || !tail) return
  return [head, omission, tail].join('\n\n')
}

type Props = {
  decisions: ReturnType<typeof useDraftDecisions>
  text: string
  change: (value: string) => void
  undo?: () => void
}

export function DraftContext({ decisions, text, change, undo }: Props) {
  const { busy } = usePanel()
  const id = useId()
  const [mode, setMode] = useState<'shorten' | 'decision'>()
  const [picked, pick] = useState<Decision>()
  const [query, setQuery] = useState('')
  const trigger = useRef<HTMLButtonElement | null>(null)
  const panel = useRef<HTMLDivElement>(null)
  const shorter = useMemo(() => excerpt(text.trim()), [text])
  const { choices } = decisions
  const term = query.trim().toLowerCase()
  const matches = term ? choices.filter((d) => d.text.toLowerCase().includes(term)) : choices
  const stale = picked && !choices.some((d) => same(d, picked))
  const duplicate = picked && text.includes(quote(picked))
  const shortening = mode === 'shorten'
  const preview = shortening ? shorter : picked && quote(picked)
  useLayoutEffect(() => {
    if (!mode) return
    const el = panel.current
    el?.querySelector<HTMLElement>('input, select, [tabindex="0"]')?.focus({ preventScroll: true })
    el?.scrollIntoView({ block: 'nearest' })
  }, [mode])
  function close() {
    setMode(undefined)
    trigger.current?.focus()
  }
  function toggle(button: HTMLButtonElement, next: typeof mode) {
    trigger.current = button
    pick(undefined)
    setQuery('')
    setMode(next === mode ? undefined : next)
  }
  if (!choices.length && !shorter && !undo && !mode) return null
  return (
    <div
      className="draft-context rd-stack rd-tight"
      onKeyDown={(e) => {
        if (mode && e.key === 'Escape' && !e.nativeEvent.isComposing) {
          e.preventDefault()
          e.stopPropagation()
          close()
        }
      }}
    >
      <div className="rd-inline rd-wrap">
        {(shorter || shortening) && (
          <button
            type="button"
            className="rd-link"
            aria-expanded={shortening}
            aria-controls={shortening ? id : undefined}
            onClick={(e) => toggle(e.currentTarget, 'shorten')}
          >
            <Scissors size={14} aria-hidden /> <span>Shorten</span>
          </button>
        )}
        {(!!choices.length || mode === 'decision') && (
          <button
            type="button"
            className="rd-link"
            aria-expanded={mode === 'decision'}
            aria-controls={mode === 'decision' ? id : undefined}
            onClick={(e) => toggle(e.currentTarget, 'decision')}
          >
            <BookOpen size={14} aria-hidden /> <span>Decisions</span>
          </button>
        )}
        {undo && (
          <button
            type="button"
            className="rd-link"
            onClick={() => {
              setMode(undefined)
              undo()
            }}
          >
            <Undo2 size={14} aria-hidden /> Undo
          </button>
        )}
      </div>
      {mode && (
        <div
          className="rd-box rd-outline"
          ref={panel}
          role="group"
          id={id}
          aria-label={shortening ? 'Shorter draft' : 'Project decisions'}
        >
          {shortening ? (
            shorter ? (
              <>
                <strong>
                  {Array.from(text.trim()).length} → {Array.from(shorter).length} characters
                </strong>
                <p className="rd-muted">Review the excerpt for missing details. The middle is omitted.</p>
              </>
            ) : (
              <p className="rd-muted">No shorter excerpt available.</p>
            )
          ) : (
            <>
              {(choices.length > 6 || query) && (
                <input
                  type="search"
                  aria-label="Filter decisions"
                  placeholder="Find a decision by text…"
                  autoComplete="off"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value)
                    pick(undefined)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.preventDefault()
                  }}
                />
              )}
              <select
                aria-label="Project decision"
                value={stale ? '' : (picked?.id ?? '')}
                onChange={(e) => pick(choices.find((d) => d.id === e.target.value))}
              >
                <option value="" disabled>
                  {matches.length ? 'Choose a decision…' : 'No decisions found'}
                </option>
                {matches.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.text.slice(0, 100)}
                    {d.text.length > 100 && '…'} · v{d.revision}
                  </option>
                ))}
              </select>
              <p className="rd-muted">
                The recipient will see this copy. Later edits to the brief won’t update it.
              </p>
            </>
          )}
          {preview && (
            <p className="rd-copy" tabIndex={0} dir="auto" key={picked?.id}>
              {preview}
            </p>
          )}
          {stale && (
            <p role="alert" className="rd-warn">
              Decision changed. Choose again to review.
            </p>
          )}
          {duplicate && !stale && <p role="status">Already in this draft.</p>}
          <div className="rd-inline rd-wrap">
            <button className="rd-btn rd-mini" type="button" onClick={close}>
              Close preview
            </button>
            <button
              type="button"
              className="rd-primary rd-mini"
              disabled={busy || !preview || stale || duplicate}
              onClick={() => {
                if (!preview || busy || stale || duplicate) return
                if (picked) decisions.remember(picked)
                setMode(undefined)
                change(picked && text ? text + '\n\n' + preview : preview)
              }}
            >
              {shortening ? 'Use excerpt' : 'Insert decision'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
