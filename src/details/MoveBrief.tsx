import { useId, useRef, useState } from 'react'
import { decisionWaitReason } from '../../server/decision-gates.mjs'
import { brief, briefReceipt } from '../../server/project-brief.mjs'
import type { Attempt, DecisionRef, Project, Task } from '../types'
import { unique } from '../records'
import { validReceipt } from './BriefReceipt'
import { compareBrief } from './MoveBriefAudit'
import { usePanel } from './context'
import { decisionById } from './decisionHistory'
import { date } from './format'
import './move-brief.css'

type Receipt = NonNullable<Attempt['brief']>
type Preview = { receipt: Receipt | null; pause?: string }
type HoldChoice = { checked: boolean; disabled: boolean; change: (checked: boolean) => void }

export function taskBrief(p: Project, task: Task, to: string): Receipt | null {
  if (
    p.activityStale ||
    p.storageHold ||
    unique(p.tasks, task.id) !== task ||
    !unique(p.workers, task.worker) ||
    !unique(p.workers, to) ||
    !Array.isArray(p.notes) ||
    p.notes.some((note) => !note) ||
    !p.brief ||
    typeof p.brief !== 'object' ||
    Array.isArray(p.brief) ||
    [p.brief.goals, p.brief.constraints, p.brief.conventions].some(
      (field) => field !== undefined && typeof field !== 'string',
    )
  )
    return null
  const receipt = briefReceipt(p)
  return validReceipt(receipt) ? receipt : null
}

// Keep the opened versions in the form, independent of disclosure state.
// Switching recipients cannot transfer a guard or erase it on a round trip.
export function useMoveBrief(
  task?: Task,
  to?: string,
  required = task?.decisionRefs ?? [],
  hold?: HoldChoice,
) {
  const { p } = usePanel()
  const [seen, setSeen] = useState(() => new Map<string, Preview>())
  if (!task && seen.size) setSeen(new Map())
  if (!task || !to || task.worker === to || p.demo) return { blocked: false }
  const scope = JSON.stringify([p.id, task.id, task.worker, to])
  const issue =
    ['failed', 'interrupted'].includes(task.status) &&
    p.issues.find(
      (i) => !i.closed && i.stop?.reviewBrief === true && i.task === task.id && i.worker === task.worker,
    )
  // A preview from before the interruption cannot clear this pause, even
  // if the versions match. Keep ordinary refresh checks after it closes.
  const pause = issue
    ? JSON.stringify([issue.id, task.attempts?.at(-1)?.id, unique(p.workers, to)?.missionVersion])
    : undefined
  const preview = seen.get(scope)
  const saved = pause && preview?.pause !== pause ? undefined : preview?.receipt
  const latest = saved === undefined ? undefined : taskBrief(p, task, to)
  const blocked =
    saved === undefined
      ? !!pause || !!hold?.checked
      : !latest || JSON.stringify(saved) !== JSON.stringify(latest)
  function remember(receipt: Receipt | null) {
    setSeen((prior) => new Map(prior).set(scope, { receipt, pause }))
  }
  return {
    blocked,
    fields: saved && !blocked ? { expectedMoveBrief: saved } : undefined,
    panel: (
      <MoveBrief
        key={JSON.stringify([scope, pause])}
        required={required}
        hold={hold}
        latest={latest}
        blocked={blocked}
        saved={saved}
        onOpen={() => {
          if (saved === undefined || (pause && !saved)) remember(taskBrief(p, task, to))
        }}
        confirm={() => {
          if (latest) remember(latest)
        }}
      />
    ),
  }
}

type Props = { required: DecisionRef[]; receipt: Receipt }

export function SharedContext({ required, receipt }: Props) {
  const { p } = usePanel()
  const current = brief(p)
  const fields = [
    ['Goals', current.goals],
    ['Constraints', current.constraints],
    ['Conventions', current.conventions],
  ]
  const hold = decisionWaitReason(p, { decisionRefs: required })
  const recent: DecisionRef[] = receipt.decisions
  const additional = hold ? [] : required.filter((ref) => !recent.some((d) => d.id === ref.id))
  return (
    <>
      <div>
        <strong>
          <bdi>{p.name}</bdi> · Brief v{receipt.revision}
        </strong>
        <p className="rd-muted" dir="ltr">
          {p.cwd}
        </p>
      </div>
      <p className="rd-muted">
        The brief and up to ten recent decisions can change before work starts. Relay checks required versions
        separately.
      </p>
      {hold && <p className="rd-warn">Work will wait. {hold} Showing the current brief only.</p>}
      {fields.map(
        ([label, text]) =>
          text && (
            <div key={label}>
              <strong>{label}</strong>
              <p className="rd-copy" dir="auto">
                {text}
              </p>
            </div>
          ),
      )}
      {!fields.some(([, text]) => text) && <p className="rd-muted">No brief text yet.</p>}
      <strong>Recent decisions ({recent.length})</strong>
      {[...recent, ...additional].map(({ id, revision }, index) => {
        const note = decisionById(p.notes, id)
        const at = note?.updatedAt ?? note?.at
        const extra = index >= recent.length
        const pinned = !hold && required.some((ref) => ref.id === id && ref.revision === revision)
        return (
          <div key={id}>
            <span className="rd-muted">
              {extra ? 'Required separately' : pinned ? 'Also required' : 'Decision'} · v{revision}
              {at && Number.isFinite(at) ? ' · ' + date(at) : ''}
            </span>
            <p className="rd-copy" dir="auto">
              {extra ? note?.text : current.decisions[index]}
            </p>
          </div>
        )
      })}
    </>
  )
}

export function changeSummary(saved: Receipt, latest: Receipt) {
  const diff = compareBrief(saved, latest)
  if (!diff) return ''
  const { before, after, changes, reordered } = diff
  return [
    before !== after && 'Brief v' + before + ' → v' + after,
    changes.length > 0 && changes.length + (changes.length === 1 ? ' decision update' : ' decision updates'),
    reordered && 'Decision order changed',
  ]
    .filter(Boolean)
    .join(' · ')
}

function MoveBrief({
  required,
  hold,
  latest,
  blocked,
  saved,
  onOpen,
  confirm,
}: {
  required: DecisionRef[]
  hold?: HoldChoice
  latest?: Receipt | null
  blocked: boolean
  saved?: Receipt | null
  onOpen: () => void
  confirm: () => void
}) {
  const [expanded, setExpanded] = useState(false)
  const section = useRef<HTMLElement>(null)
  const hint = useId()
  return (
    <div className="rd-move-brief">
      {blocked && (
        <p role="alert" className="rd-warn">
          {saved === undefined
            ? 'Open the preview to check the latest guidance.'
            : !latest
              ? 'Shared context unverified. Wait for a fresh project snapshot.'
              : saved
                ? 'Shared context changed. Review before saving. ' + changeSummary(saved, latest)
                : 'Review the shared context before saving.'}
        </p>
      )}
      <details open={expanded}>
        <summary
          onClick={(event) => {
            // Capture in the activation event, before a subsequent save can
            // run. The native toggle notification arrives on a later task.
            event.preventDefault()
            if (!expanded) onOpen()
            setExpanded(!expanded)
          }}
        >
          Preview shared brief and decisions
        </summary>
        {expanded && (
          <section
            ref={section}
            className="rd-stack rd-tight"
            aria-label="Shared project context"
            aria-live="off"
            tabIndex={0}
          >
            {latest ? (
              <SharedContext required={required} receipt={latest} />
            ) : (
              <p className="rd-warn">Shared context unverified.</p>
            )}
          </section>
        )}
        {blocked && latest && (
          <button
            key={JSON.stringify(latest)}
            type="button"
            className="rd-btn rd-mini"
            onClick={() => {
              confirm()
              section.current?.focus()
            }}
          >
            Use latest context
          </button>
        )}
      </details>
      {hold && (hold.checked || (expanded && saved && !blocked)) && (
        <label className="rd-check">
          <input
            type="checkbox"
            aria-label="Pause if shared guidance changes"
            aria-describedby={hint}
            checked={hold.checked}
            disabled={blocked || hold.disabled}
            onChange={(event) => hold.change(event.target.checked)}
          />
          <span className="rd-fill rd-stack rd-tight">
            Pause if shared guidance changes
            <span id={hint} className="rd-muted">
              If the brief or recent decisions change before the new agent’s first attempt, Relay will wait
              for your review.
            </span>
          </span>
        </label>
      )}
    </div>
  )
}
