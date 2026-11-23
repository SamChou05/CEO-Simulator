import { ArrowRight, Check, Copy, GitFork, Pencil, Plus, Trash2, X } from 'lucide-react'
import { useContext, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { MapAccounts } from '../office/MapCard'
import { ruleHold } from '../office/mapRules'
import { newIntentKey } from '../useIntentKey'
import type { Action, Account, Panel, Project } from '../types'
import {
  branchProblem,
  branchRoster,
  changedAddress,
  direction,
  newBranch,
  reviewRows,
  ruleCount,
  useBranchDrafts,
  type Branch,
  type Draft,
  type Person,
} from './branches'
import { BranchCanvas } from './BranchCanvas'
import { BranchReview } from './BranchReview'
import { BranchSettings } from './BranchSettings'
import './branches.css'

type Props = {
  p: Project
  act: Action
  projectConflict?: boolean
  close: () => void
  open: (panel: Panel) => void
}

export default function BranchBuilder(props: Props) {
  // The map may qualify duplicate names for display. Only the unmodified
  // project supplies the role and name the server checks at commit.
  const { project: p = props.p, accounts } = useContext(MapAccounts)
  return <Builder key={JSON.stringify([p.id, p.cwd, !!p.demo])} {...props} p={p} accounts={accounts} />
}

function Builder({ p, act, projectConflict, open, close, accounts }: Props & { accounts?: Account[] }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useId()
  const drafts = useBranchDrafts(p)
  const { current, write } = drafts
  const hold =
    ruleHold(p, projectConflict) ||
    (drafts.invalid ? 'This browser’s branch drafts could not be read. They were left unchanged.' : undefined)
  const [busy, saving] = useState(false)
  const [reviewing, review] = useState<string>()
  const [action, setAction] = useState<'rename' | 'delete' | 'duplicate' | 'new'>()
  const [title, rename] = useState('')
  const [focus, setFocus] = useState<{ sender?: string; key?: string }>({})
  const [test, simulate] = useState('')
  const [attempts] = useState(() => new Map<string, string>())
  const roster = useMemo(() => branchRoster(p, accounts), [p, accounts])
  const { branches } = current
  const selected = branches.find((b) => direction(b) === focus.key)
  const from: Person | undefined =
    roster.people.get(focus.sender ?? branches[0]?.from) ?? roster.people.values().next().value
  // Remember a lost binding even if the original ID reappears while editing.
  const [lost, markLost] = useState(new Set<string>())
  const changed = new Set(
    branches.filter((b) => changedAddress(roster, b) || lost.has(direction(b))).map(direction),
  )
  if (changed.size !== lost.size || [...changed].some((k) => !lost.has(k))) markLost(changed)
  const invalid = branches.find(
    (b) => !roster.existing.has(direction(b)) && (changed.has(direction(b)) || branchProblem(roster, b)),
  )
  const rows = hold || invalid ? [] : reviewRows(roster, branches)
  const remaining = branches.filter((b) => !roster.existing.has(direction(b))).length
  const existing = branches.length - remaining
  const reviewButton = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    const modal = dialog.current!
    modal.showModal()
    return () => modal.close()
  }, [])
  // A collection edited in another tab can lose the active draft. Its
  // deletion prompt and selected direction must never jump to a replacement.
  useLayoutEffect(reset, [current.id])
  function reset() {
    markLost(new Set())
    setFocus({})
    simulate('')
    setAction(undefined)
  }
  function choose(b?: Branch) {
    if (b && b.from !== from?.id) simulate('')
    setFocus(b ? { sender: b.from, key: direction(b) } : { sender: from?.id })
  }
  function inspect(b: Branch) {
    const panel = roster.existing.get(direction(b))?.link?.target
    if (panel) {
      close()
      open(panel)
    }
  }
  function connect(to: Person) {
    if (!from || from === to) return
    const b = newBranch(from, to)
    const draft = branches.find((r) => direction(r) === direction(b))
    if (draft) return choose(draft)
    if (roster.existing.has(direction(b))) return inspect(b)
    write({ ...current, branches: [...branches, b] })
    choose(b)
  }
  function change(b?: Branch) {
    if (!selected) return
    write({ ...current, branches: branches.flatMap((r) => (r !== selected ? [r] : b ? [b] : [])) })
    if (!b) choose()
  }
  function back() {
    review(undefined)
    requestAnimationFrame(() => reviewButton.current?.focus())
  }
  const duplicate = drafts.drafts.some(
    (d) => (d !== current || action !== 'rename') && d.name.toLowerCase() === title.trim().toLowerCase(),
  )
  function editDraft() {
    if (action === 'delete') write()
    else if (!title.trim() || duplicate) return
    else if (action === 'rename') write({ ...current, name: title.trim() })
    else {
      const draft: Draft = {
        id: newIntentKey(),
        name: title.trim(),
        branches: action === 'duplicate' ? branches : [],
      }
      write(draft)
    }
    setAction(undefined)
  }
  return (
    <dialog
      ref={dialog}
      className="bb-dialog"
      aria-labelledby={heading}
      onCancel={(e) => {
        e.preventDefault()
        if (busy) return
        if (action) setAction(undefined)
        else if (reviewing) back()
        else close()
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.repeat && e.key === 'Enter' && e.target instanceof HTMLButtonElement) e.preventDefault()
      }}
    >
      <div className="bb-top">
        <GitFork size={20} aria-hidden />
        <h2 id={heading}>Branch builder</h2>
        <span className="bb-project">
          <bdi>{p.name}</bdi>
        </span>
        <button className="icon-btn" aria-label="Close branch builder" disabled={busy} onClick={close}>
          <X size={18} />
        </button>
      </div>
      {hold && !reviewing ? (
        <div role="alert" className="bb-alert">
          {hold}
        </div>
      ) : reviewing ? (
        <BranchReview
          rows={reviewing === JSON.stringify(current) ? rows : []}
          unchanged={drafts.unchanged}
          act={act}
          attempts={attempts}
          back={back}
          close={close}
          busy={busy}
          saving={saving}
        />
      ) : (
        <>
          <div className="bb-drafts">
            {action ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  editDraft()
                }}
              >
                {action === 'delete' ? (
                  <span>
                    Delete “<bdi>{current.name}</bdi>” from this browser? Saved rules stay active.
                  </span>
                ) : (
                  <>
                    <input
                      autoFocus
                      aria-label="Draft name"
                      type="text"
                      maxLength={60}
                      value={title}
                      onChange={(e) => rename(e.target.value)}
                      onFocus={(e) => e.target.select()}
                      placeholder="Draft name"
                    />
                    {duplicate && (
                      <small role="alert" className="bb-warn">
                        Name in use
                      </small>
                    )}
                  </>
                )}
                <button
                  type="submit"
                  className="btn"
                  disabled={action !== 'delete' && (!title.trim() || duplicate)}
                >
                  {action === 'delete' ? (
                    'Delete'
                  ) : (
                    <>
                      <Check size={15} />
                      Save
                    </>
                  )}
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Cancel draft changes"
                  onClick={() => setAction(undefined)}
                >
                  <X size={17} />
                </button>
              </form>
            ) : (
              <>
                <select
                  aria-label="Project drafts"
                  value={current.id}
                  onChange={(e) => {
                    drafts.choose(e.target.value)
                  }}
                >
                  {drafts.drafts.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
                <button
                  className="icon-btn"
                  aria-label="Rename draft"
                  title="Rename draft"
                  onClick={() => {
                    rename(current.name)
                    setAction('rename')
                  }}
                >
                  <Pencil size={15} />
                </button>
                <button
                  className="icon-btn"
                  aria-label="Duplicate draft"
                  title="Duplicate draft"
                  onClick={() => {
                    rename(current.name.slice(0, 53) + ' copy')
                    setAction('duplicate')
                  }}
                >
                  <Copy size={15} />
                </button>
                <button
                  className="icon-btn"
                  aria-label="Delete draft"
                  title="Delete draft"
                  onClick={() => setAction('delete')}
                >
                  <Trash2 size={15} />
                </button>
                <button
                  className="bb-link"
                  aria-label="New draft"
                  onClick={() => {
                    rename('')
                    setAction('new')
                  }}
                >
                  <Plus size={15} />
                  New
                </button>
                <span className="bb-spacer" />
                <small className={drafts.temporary ? 'bb-warn' : ''}>
                  {drafts.temporary
                    ? 'Temporary · browser storage unavailable'
                    : 'Drafts stay in this browser'}
                </small>
              </>
            )}
          </div>
          <div className="bb-content" data-editing={!!selected} inert={!!action}>
            {from && roster.people.size >= 2 ? (
              <BranchCanvas
                key={from.id}
                roster={roster}
                from={from}
                pick={(sender) => {
                  setFocus({ sender })
                  simulate('')
                }}
                selected={focus.key}
                branches={branches}
                connect={connect}
                test={test}
                simulate={simulate}
                changed={changed}
              />
            ) : (
              <div className="bb-success">
                <h3>Check agent accounts</h3>
                <p>Branches need two active Codex agents with verified account bindings.</p>
              </div>
            )}
            <BranchSettings
              roster={roster}
              branches={branches}
              selected={selected}
              choose={choose}
              change={change}
              changed={changed}
              test={test}
              inspect={inspect}
            />
          </div>
          <div className="bb-footer">
            {invalid ? (
              <button className="bb-link bb-warn" onClick={() => choose(invalid)}>
                Check branch to {roster.people.get(invalid.to)?.name ?? 'unavailable agent'}
              </button>
            ) : (
              <small>
                {remaining} new {remaining === 1 ? 'branch' : 'branches'}
                {existing > 0 && ' · ' + existing + ' already connected'}
              </small>
            )}
            <span className="bb-spacer" />
            <button
              ref={reviewButton}
              className="btn primary"
              disabled={!rows.length || !!action}
              onClick={() => review(JSON.stringify(current))}
            >
              {rows.length ? 'Review ' + ruleCount(rows.length) : 'Review rules'}
              <ArrowRight size={16} />
            </button>
          </div>
        </>
      )}
    </dialog>
  )
}
