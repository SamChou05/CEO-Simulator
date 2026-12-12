import { useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronUp, Gauge, TriangleAlert } from 'lucide-react'
import type { DetailProps } from '../types'
import type { Step } from './plan'
import { capacityPreview } from './capacityPreview.mjs'
import { scopePreview } from './scopePreview.mjs'
import { measureFooter } from './measureFooter'
import './preflight.css'

type Props = Pick<DetailProps, 'p' | 'snapshot' | 'open'> & {
  steps: Step[]
  edit: (id: string, field: string) => void
  busy: boolean
  launchButton: ReactNode
  children: ReactNode
}
type Capacity = ReturnType<typeof capacityPreview>
type Jump = (stage: number, field: 'files' | 'worker') => void

const stages = (ids: number[]) => (ids.length === 1 ? 'Stage ' : 'Stages ') + ids.join(', ')
const cap = (n?: number) => (n === undefined ? 'unknown' : n || 'no cap')
const connection = {
  demo: 'Demo tasks use no model calls.',
  online: 'Live tasks can use Codex credits.',
  offline: 'Codex offline. All owners wait for reconnection.',
  'signed-out': 'Codex signed out. All owners wait for sign-in.',
  unknown: 'Codex connection unknown. Live tasks can use credits.',
}

function slots({ free, limit }: Capacity) {
  if (limit === 0) return 'No project slot cap'
  if (free === undefined) return 'Free slots unknown'
  return free + ' of ' + limit + (limit === 1 ? ' slot free' : ' slots free')
}

// This comparison is intentionally local. It has no path to settings or launch.
function SlotComparison({ active, limit }: Pick<Capacity, 'active' | 'limit'>) {
  const [input, setInput] = useState('')
  const n = Number(input)
  const valid = /^\d+$/.test(input) && Number.isSafeInteger(n)
  return (
    <>
      <label className="ms-row">
        Try a turn cap
        <input
          type="text"
          aria-label="Try a concurrent turn cap"
          inputMode="numeric"
          placeholder={String(cap(limit))}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          aria-invalid={!!input && !valid}
        />
      </label>
      <p className="ms-muted" role="status">
        {!input
          ? 'Preview only. Enter 0 for no cap.'
          : !valid
            ? 'Use a whole number of 0 or more.'
            : 'Preview only · ' +
              (!n
                ? 'no slot cap'
                : active === undefined
                  ? 'free slots unknown'
                  : Math.max(0, n - active) + (n - active === 1 ? ' free slot' : ' free slots'))}
      </p>
    </>
  )
}

function Owners({ info, jump, open }: { info: Capacity; jump: Jump; open: Props['open'] }) {
  return (
    <div>
      <h3>Owners</h3>
      {info.unassigned.map((i) => (
        <button key={i} className="ms-link" onClick={() => jump(i, 'worker')}>
          Assign stage {i}
        </button>
      ))}
      {info.owners.map(({ worker, stages: ids, busy, queued, issue, question }) => (
        <div key={worker.id} className="ms-owner-line">
          <button className="ms-link" onClick={() => open({ kind: 'thread', id: worker.id })}>
            {worker.name}
          </button>
          {busy && ' · Busy'}
          {!!queued && ' · ' + queued + ' queued'}
          {ids.length > 1 && ' · One at a time'}
          <div className="ms-owner-stages">
            {ids.map((i) => (
              <button
                key={i}
                className="ms-link"
                aria-label={'Change owner for stage ' + i}
                onClick={() => jump(i, 'worker')}
              >
                Stage {i}
              </button>
            ))}
          </div>
          {issue && (
            <button className="ms-link ms-caution" onClick={() => open({ kind: 'issue', id: issue.id })}>
              {issue.title}
            </button>
          )}
          {question && (
            <button className="ms-link ms-caution" onClick={() => open({ kind: 'message', id: question.id })}>
              Waiting for a reply
            </button>
          )}
        </div>
      ))}
    </div>
  )
}

function Scopes({
  scope,
  jump,
  open,
  demo,
}: {
  scope: ReturnType<typeof scopePreview>
  jump: Jump
  open: Props['open']
  demo?: boolean
}) {
  const [shown, show] = useState(4)
  const { conflicts, unknown } = scope
  return (
    <div>
      <h3>{demo ? 'Demo file scopes' : 'Same checkout'}</h3>
      {!!conflicts.length && <p>Possible overlaps. Narrow the paths or order the stages.</p>}
      {conflicts.slice(0, shown).map(({ stage, otherStage, task, path, otherPath, checking }) => (
        <p key={stage + ':' + (task ? 'task:' + task.id : otherStage)} className="ms-overlap">
          <button className="ms-link" onClick={() => jump(stage, 'files')}>
            Stage {stage} · {path}
          </button>
          {' and '}
          {task ? (
            <button className="ms-link" onClick={() => open({ kind: 'task', id: task.id })}>
              {task.title} · {otherPath} ({checking ? 'checking' : task.status})
            </button>
          ) : (
            otherStage && (
              <button className="ms-link" onClick={() => jump(otherStage, 'files')}>
                Stage {otherStage} · {otherPath}
              </button>
            )
          )}
        </p>
      ))}
      {conflicts.length > shown && (
        <button className="ms-link" onClick={() => show(shown + 10)}>
          More overlaps ({conflicts.length - shown})
        </button>
      )}
      {unknown.length > 0 && <p>{stages(unknown)} · Scope or checkout unknown.</p>}
      {!conflicts.length && !unknown.length && <p>No overlaps found among declared paths.</p>}
      <p className="ms-muted">Estimate based on parallel stages and current work by other owners.</p>
    </div>
  )
}

export default function LaunchPreview({
  p,
  snapshot,
  steps,
  edit,
  open,
  busy,
  launchButton,
  children,
}: Props) {
  const [expanded, expand] = useState(false)
  const toggle = useRef<HTMLButtonElement>(null)
  const id = useId()
  const info = useMemo(() => capacityPreview(p, steps, snapshot), [p, steps, snapshot])
  const scope = useMemo(() => scopePreview(p, steps), [p, steps])
  const reviews = steps.flatMap((s, i) => (s.review ? [i + 1] : []))
  const code = steps.flatMap((s, i) => (s.codeDeps.length ? [i + 1] : []))
  const busyOwners = info.owners.filter((o) => o.busy).length
  const waiting = info.owners.filter((o) => !o.busy && (o.issue || o.question || o.queued)).length
  const shared = info.owners.filter((o) => o.stages.length > 1).length
  const count = scope.conflicts.length
  const warnings = [
    count && count + (count === 1 ? ' overlap' : ' overlaps'),
    busyOwners && busyOwners + ' busy',
    waiting && waiting + ' waiting',
    shared && shared + ' shared',
    reviews.length && reviews.length + (reviews.length === 1 ? ' review' : ' reviews'),
  ]
    .filter(Boolean)
    .join(' · ')
  const jump: Jump = (stage, field) => {
    expand(false)
    edit(steps[stage - 1].id, field)
  }
  return (
    <div
      ref={measureFooter}
      className="ms-footer ms-preflight"
      inert={busy}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && expanded) {
          e.preventDefault()
          expand(false)
          toggle.current?.focus()
        }
      }}
    >
      <button
        className="ms-row ms-preview-toggle"
        ref={toggle}
        aria-label="Launch preview"
        aria-expanded={expanded}
        aria-controls={expanded ? id : undefined}
        aria-describedby={id + '-summary'}
        onClick={() => expand(!expanded)}
      >
        <Gauge size={15} /> Preview {expanded ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
      </button>
      <div id={id + '-summary'} className="ms-preview-summary ms-row ms-wrap">
        <strong>
          {steps.length === 1 ? '1 stage' : info.roots.length + ' independent'} · {slots(info)}
        </strong>
        {!!warnings && (
          <span className="ms-row ms-caution">
            <TriangleAlert size={13} />
            {warnings}
          </span>
        )}
      </div>
      {expanded && (
        <section id={id} className="ms-preview-details" aria-label="Launch details" tabIndex={0}>
          <div>
            <h3>Project capacity</h3>
            <p>
              {info.active === undefined ? 'Active turns unknown' : info.active + ' active'} ·{' '}
              {info.limit === 0 ? 'No slot cap' : 'Slot cap ' + cap(info.limit)}
            </p>
            <p>
              Limits per root task
              <br />
              Turns {cap(info.turns)} · Peer turns {cap(info.peer)}
            </p>
            <SlotComparison active={info.active} limit={info.limit} />
            <button className="ms-link" onClick={() => open({ kind: 'usage' })}>
              Usage &amp; limits
            </button>
          </div>
          <div>
            <h3>Prerequisites &amp; review</h3>
            <p>{stages(info.roots)} · No prerequisites</p>
            {info.roots.length < steps.length && <p>Other stages wait for results and required reviews.</p>}
            {!!reviews.length && <p>{stages(reviews)} · Your review is required before completion.</p>}
            {!!code.length && <p>{stages(code)} · Requires a verified commit in the receiving checkout.</p>}
            {!p.demo && <p className="ms-muted">Codex may request approval. Quota is unknown here.</p>}
            <p className="ms-muted">Start times are unknown.</p>
          </div>
          <Owners info={info} jump={jump} open={open} />
          <Scopes scope={scope} jump={jump} open={open} demo={p.demo} />
        </section>
      )}
      <div className="ms-preview-notice ms-muted">
        {children}
        <span>
          {p.paused && <strong className="ms-caution">Project paused. Tasks wait for resume. </strong>}
          {connection[info.connection]}
        </span>
      </div>
      {launchButton}
    </div>
  )
}
