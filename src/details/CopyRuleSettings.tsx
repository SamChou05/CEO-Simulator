import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Copy, Undo2 } from 'lucide-react'
import { usePanel } from './context'
import { copyRuleSources, settingsOf, type RuleSettings } from './copyRuleSources'
import './copy-rule-settings.css'

type Props = {
  from: string
  to: string
  disabled: boolean
  edited: boolean
  draft: RuleSettings
  update: (draft: RuleSettings) => void
  open: boolean
  toggle: (open: boolean) => void
}
type Selection = { id: string; version: string; draft: RuleSettings }
const limit = 50

export function CopyRuleSettings({ from, to, disabled, edited, draft, update, open, toggle }: Props) {
  const { p, snapshot } = usePanel()
  const sources = useMemo(() => copyRuleSources(p, snapshot, from, to, open), [p, snapshot, from, to, open])
  const [picked, pick] = useState<Selection | 'changed'>()
  const [query, search] = useState('')
  const [page, setPage] = useState(0)
  const [undo, remember] = useState<{ before: RuleSettings; applied: RuleSettings }>()
  const button = useRef<HTMLButtonElement>(null)
  const review = useRef<HTMLElement>(null)
  const reveal = useRef(false)
  const region = useId()
  useLayoutEffect(() => {
    const node = review.current
    if (!reveal.current || !node) return
    reveal.current = false
    if (!picked) node.querySelector<HTMLElement>('input,select')?.focus({ preventScroll: true })
    node.scrollIntoView({ block: 'nearest' })
  }, [open, picked])
  const canUndo = undo && draft === undo.applied
  if (!sources.size && !open && !canUndo) return null

  const selected = picked && picked !== 'changed' ? sources.get(picked.id) : undefined
  // Invalidate the selection even if an agent disappears only briefly.
  // The current note, recipients and settings are never refreshed from it.
  if (picked && picked !== 'changed' && (picked.version !== selected?.version() || picked.draft !== draft))
    pick('changed')

  const words = query.trim().toLowerCase().split(/\s+/)
  const options = open
    ? [...sources.values()].filter((s) => words.every((word) => s.label.toLowerCase().includes(word)))
    : []
  // Keep the selected direction visible if a live roster update changes
  // its position. Choosing another page clears the preview explicitly.
  const last = Math.max(0, Math.ceil(options.length / limit) - 1)
  const current = selected ? Math.floor(options.indexOf(selected) / limit) : Math.min(page, last)
  const visible = options.slice(current * limit, (current + 1) * limit)
  const source = selected?.rule
  const same = source && JSON.stringify(settingsOf(source)) === JSON.stringify(draft)

  function show(index: number) {
    setPage(index)
    pick(undefined)
  }
  function close() {
    show(0)
    search('')
    toggle(false)
    button.current?.focus()
  }
  function apply() {
    if (
      disabled ||
      !selected ||
      !picked ||
      picked === 'changed' ||
      same ||
      picked.draft !== draft ||
      selected.version() !== picked.version
    )
      return
    const applied = settingsOf(selected.rule)
    remember({ before: draft, applied })
    update(applied)
    close()
  }

  return (
    <div
      className="copy-rule"
      onKeyDown={(event) => {
        if (!open || event.key !== 'Escape' || event.nativeEvent.isComposing) return
        event.preventDefault()
        close()
      }}
    >
      <div className="rd-inline rd-wrap rd-space">
        <button
          type="button"
          className="rd-link"
          ref={button}
          disabled={!open && (disabled || !sources.size)}
          aria-expanded={open}
          aria-controls={open ? region : undefined}
          onClick={() => {
            if (open) return close()
            reveal.current = true
            toggle(true)
          }}
        >
          <Copy size={14} /> Copy settings from…
        </button>
        {!open && canUndo && (
          <span className="rd-inline rd-muted" role="status">
            Settings copied
            <button
              type="button"
              className="rd-link"
              disabled={disabled}
              onClick={() => {
                update(undo.before)
                remember(undefined)
                button.current?.focus()
              }}
            >
              <Undo2 size={14} /> Undo
            </button>
          </span>
        )}
      </div>
      {open && (
        <section id={region} ref={review} aria-label="Copy rule settings" className="rd-box">
          {(sources.size > 10 || query) && (
            <input
              type="search"
              aria-label="Filter saved rules"
              placeholder="Filter by agent name…"
              value={query}
              onChange={(event) => {
                search(event.target.value)
                show(0)
              }}
            />
          )}
          <select
            aria-label="Saved direction"
            title={selected?.label}
            value={source?.id ?? ''}
            disabled={disabled || !options.length}
            onChange={(event) => {
              const found = sources.get(event.target.value)
              reveal.current = !!found
              pick(found && { id: found.rule.id, version: found.version(), draft })
            }}
          >
            <option value="">{options.length ? 'Choose a saved rule…' : 'No matching rules'}</option>
            {visible.map((option) => (
              <option key={option.rule.id} value={option.rule.id}>
                {option.label}
              </option>
            ))}
          </select>
          {options.length > limit && (
            <div className="rd-inline rd-space rd-muted">
              <button
                type="button"
                className="rd-link"
                aria-label="Previous saved directions"
                disabled={!current}
                onClick={() => show(current - 1)}
              >
                Previous
              </button>
              <span role="status">
                {current * limit + 1}–{current * limit + visible.length} of {options.length}
              </span>
              <button
                type="button"
                className="rd-link"
                aria-label="Next saved directions"
                disabled={current === last}
                onClick={() => show(current + 1)}
              >
                Next
              </button>
            </div>
          )}
          {picked === 'changed' && (
            <span role="alert">The rule or draft changed. Choose a saved rule again.</span>
          )}
          {source && (
            <div className="copy-rule-preview" role="region" aria-label="Settings preview" aria-live="polite">
              {selected.label.length > 24 && <bdi>{selected.label}</bdi>}
              <strong>
                {source.titleContains ? (
                  <>
                    Titles containing “<bdi>{source.titleContains}</bdi>”
                  </>
                ) : (
                  'All task titles'
                )}
              </strong>
              <span>{source.includeResult ? 'Includes the final report' : 'No final report'}</span>
              <span>
                {source.defer
                  ? 'With the next assignment'
                  : 'As soon as possible · May start or interrupt a turn'}
              </span>
              {source.note ? (
                <div dir="auto" className="copy-rule-note" tabIndex={0}>
                  {source.note}
                </div>
              ) : (
                <span className="rd-muted">No note</span>
              )}
            </div>
          )}
          <span className="rd-muted">
            {same
              ? 'This draft already uses these settings.'
              : edited
                ? 'Replaces your edits below. Agents and pause settings stay unchanged.'
                : 'Only the draft changes. Agents and pause settings stay unchanged.'}
          </span>
          <div className="rd-inline rd-wrap">
            <button type="button" className="rd-btn rd-mini" onClick={close}>
              Cancel copy
            </button>
            <button
              type="button"
              className="rd-primary rd-mini"
              disabled={disabled || !source || same}
              onClick={apply}
            >
              {edited ? 'Replace edited settings' : 'Apply settings'}
            </button>
          </div>
        </section>
      )}
    </div>
  )
}
