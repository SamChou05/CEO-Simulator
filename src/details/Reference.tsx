import { useEffect, useId, useState } from 'react'
import {
  resolveReplySource,
  taskEvidence,
  type ReplyEvidence,
  type CheckEvidence,
  type TaskEvidence,
} from '../../server/evidence.mjs'
import { originalCheck } from '../../server/checks/repair.mjs'
import { replyDigest } from '../digest'
import { HandoffCitation } from './HandoffAssignment'
import { FindingCitation, type FindingStatus } from './FindingReference'
import { usePanel } from './context'

type Props = { evidence?: TaskEvidence | null }

export function referenceError(evidence?: TaskEvidence | null): string | undefined {
  try {
    taskEvidence(evidence)
  } catch (error) {
    return error instanceof Error ? error.message : 'Review or remove the attached reference.'
  }
}

const sources = {
  files: 'Files',
  github: 'GitHub',
  terminal: 'Terminal',
  review: 'Git review',
  preview: 'Preview',
  reply: 'Reply',
  finding: 'Finding',
  result: 'Project result',
  handoff: 'Handoff',
  check: 'Check failure',
}

function Source({ evidence: { kind, edited } }: { evidence: TaskEvidence }) {
  const name = typeof kind === 'string' && Object.hasOwn(sources, kind) ? sources[kind] : 'Unknown source'
  return (
    <span className="rd-muted">
      {name} · Untrusted{edited === true && ' · Edited'}
    </span>
  )
}

function CheckCitation({ evidence }: { evidence: CheckEvidence }) {
  const panel = usePanel()
  const origin = panel?.p && originalCheck(panel.p, evidence)
  if (!origin)
    return (
      <p className="rd-muted" role="status">
        Original check unavailable. The recorded failure is preserved.
      </p>
    )
  const { run, task } = origin
  return (
    <div className="rd-stack rd-tight">
      <button
        type="button"
        className="rd-link"
        style={{ alignSelf: 'flex-start' }}
        onClick={() => panel.open({ kind: 'task', id: task.id, tab: 'checks', source: run.id })}
      >
        Open original check
      </button>
      <span className="rd-muted">
        <bdi>{run.name}</bdi> · {run.revision.slice(0, 8)}
        {task.checkRuns?.at(-1)?.id !== run.id ? ' · Earlier run' : ''} · <bdi>{task.title}</bdi>
      </span>
    </div>
  )
}

function ReplyCitation({ evidence }: { evidence: ReplyEvidence }) {
  const panel = usePanel()
  const p = panel?.p
  const { project, worker, item, start, end, digest } = evidence.source
  const agents = p?.id === project ? p.workers.filter((w) => w.id === worker) : []
  const agent = agents.length === 1 ? agents[0] : undefined
  const original = resolveReplySource(p, evidence)?.text

  // A previous digest must never enable navigation while a new snapshot
  // is being checked. Compare the full reply, including unselected text.
  const [proof, setProof] = useState<{ text: string; hash?: string }>()
  useEffect(() => {
    if (original === undefined) return
    let current = true
    const finish = (hash?: string) => {
      if (current) setProof({ text: original, hash })
    }
    replyDigest(original).then(finish, () => finish())
    return () => {
      current = false
    }
  }, [original])
  const checking = original !== undefined && proof?.text !== original
  const verified = original !== undefined && proof?.text === original && proof.hash === digest

  return (
    <div className="rd-stack rd-tight rd-muted" style={{ marginTop: 6 }}>
      <span>
        <bdi title={worker}>{agent?.name || worker}</bdi>
        {agent?.archived && ' · Archived'} · Item <bdi>{item}</bdi> ·{' '}
        <span title="Zero-based UTF-16 offsets, end exclusive">
          UTF-16 [{start}, {end})
        </span>
      </span>
      {verified ? (
        <button
          className="rd-link"
          type="button"
          style={{ alignSelf: 'flex-start' }}
          onClick={() => panel.open({ kind: 'thread', id: worker, source: item })}
        >
          Open original reply
        </button>
      ) : (
        <span role="status">
          {checking
            ? 'Checking original reply…'
            : 'Historical reference · Original reply changed or unavailable.'}
        </span>
      )}
    </div>
  )
}

export function ReferenceEditor({
  evidence,
  onChange,
  findingStatus,
  disabled = false,
}: Props & {
  onChange: (value: TaskEvidence | null) => void
  disabled?: boolean
  findingStatus?: FindingStatus
}) {
  const id = useId()
  if (evidence == null) return null
  const error = referenceError(evidence)
  const reply = evidence.kind === 'reply'
  const handoff = evidence.kind === 'handoff'
  const result = evidence.kind === 'result'
  const check = evidence.kind === 'check'
  const finding = evidence.kind === 'finding'
  const fixed = result || handoff || check
  const readOnly = reply || finding || fixed
  return (
    <div className="rd-output rd-stack rd-tight">
      <div className="rd-inline rd-wrap">
        <label className="rd-name" htmlFor={id}>
          Reference
        </label>
        <span className="rd-fill" id={id + '-source'}>
          <Source evidence={evidence} />
        </span>
        {!fixed && (
          <button
            type="button"
            className="rd-link"
            aria-label="Remove reference"
            disabled={disabled}
            onClick={() => onChange(null)}
          >
            Remove
          </button>
        )}
      </div>
      <textarea
        id={id}
        name="evidence"
        rows={4}
        spellCheck={false}
        disabled={disabled}
        readOnly={readOnly}
        aria-describedby={id + '-source ' + id + '-hint' + (error ? ' ' + id + '-error' : '')}
        aria-invalid={!!error}
        value={typeof evidence.text === 'string' ? evidence.text : ''}
        onChange={
          readOnly ? undefined : (e) => onChange({ kind: evidence.kind, text: e.target.value, edited: true })
        }
      />
      {reply && !error && <ReplyCitation evidence={evidence} />}
      {check && !error && <CheckCitation evidence={evidence} />}
      {handoff && !error && <HandoffCitation evidence={evidence} />}
      {finding && !error && <FindingCitation evidence={evidence} status={findingStatus} />}
      <p className="rd-muted" id={id + '-hint'}>
        {check && 'This failure and its recipient are fixed. '}
        {handoff && 'This handoff and its recipient are fixed. '}
        {result && 'Read-only. To change the excerpt or recipient, assign again from the original task. '}
        {(reply || finding) && 'Read-only. '}Sent separately from Context. Templates omit references.
      </p>
      {error && (
        <p className="rd-warn" id={id + '-error'} role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

export function Reference({ evidence }: Props) {
  if (evidence == null) return null
  const error = referenceError(evidence)
  return (
    <>
      <details className="rd-output">
        <summary>
          <span className="rd-name">Reference</span> · <Source evidence={evidence} />
        </summary>
        {error ? (
          <p className="rd-warn">{error}</p>
        ) : evidence.kind === 'handoff' ? (
          <HandoffCitation evidence={evidence} showText />
        ) : (
          <code className="rd-copy" style={{ maxHeight: '32vh', overflow: 'auto' }}>
            {evidence.text}
          </code>
        )}
        {evidence.kind === 'reply' && !error && <ReplyCitation evidence={evidence} />}
        {evidence.kind === 'finding' && !error && <FindingCitation evidence={evidence} />}
      </details>
      {evidence.kind === 'check' && !error && <CheckCitation evidence={evidence} />}
    </>
  )
}
