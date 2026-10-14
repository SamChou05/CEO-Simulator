import { loginChange } from '../work/loginChange.mjs'
import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronUp, Gauge, TriangleAlert } from 'lucide-react'
import { agentLabel } from '../agentLabel'
import type { DetailProps } from '../types'
import type { Plan, Step } from './plan'
import { OwnerReview, OwnerSettings, type OwnerChanges, type launchConflict } from './OwnerReview'
import { firstTurns, forecastInputs, launchProject } from './firstTurns.mjs'
import { StageForecast } from './StageForecast'
import type { AdviceControls } from './AccountAdvice'
import { AccountReadiness } from './AccountReadiness'
import { capacityPreview } from './capacityPreview.mjs'
import { scopePreview } from './scopePreview.mjs'
import { measureFooter } from './measureFooter'
import './preflight.css'

type Props = Pick<DetailProps, 'p' | 'snapshot' | 'open'> & {
  steps: Step[]
  accountPins?: Omit<AdviceControls, 'steps' | 'turnLimit'>
  decisions?: 'required' | 'stale'
  turnLimit?: Plan['turnLimit']
  proposal?: DetailProps['panel']['proposal']
  edit: (id: string, field: string) => void
  ready: boolean
  busy: boolean
  ownerChanges?: OwnerChanges
  conflict?: ReturnType<typeof launchConflict>
  launchButton: ReactNode
  children: ReactNode
}
type Capacity = ReturnType<typeof capacityPreview>
type Jump = (stage: number, field: 'files' | 'worker' | 'title') => void

const stages = (ids: number[]) => (ids.length === 1 ? 'Stage ' : 'Stages ') + ids.join(', ')
const cap = (n?: number) => (n === undefined ? 'unknown' : n || 'no cap')
const connection = {
  demo: 'Demo tasks use no model calls.',
  changed: loginChange.label + '. ' + loginChange.help,
  online: 'Live tasks can use Codex credits.',
  offline: 'Codex offline. All owners wait for reconnection.',
  'signed-out': 'Codex signed out. All owners wait for sign-in.',
  unknown: 'Codex connection unknown. Live tasks can use credits.',
}

function slots({ free, limit, workspace }: Capacity) {
  if (workspace === null) return 'Workspace slots unknown'
  const projectFree = limit === 0 ? Infinity : (free ?? 0)
  if (workspace?.free !== undefined && workspace.free <= projectFree)
    return (
      workspace.free +
      ' of ' +
      workspace.limit +
      ' workspace ' +
      (workspace.limit === 1 ? 'slot free' : 'slots free')
    )
  if (limit === 0) return 'No project slot cap'
  if (free === undefined) return 'Free slots unknown'
  return free + ' of ' + limit + (limit === 1 ? ' slot free' : ' slots free')
}

function Owners({
  p,
  snapshot,
  info,
  jump,
  open,
}: Pick<Props, 'p' | 'snapshot' | 'open'> & { info: Capacity; jump: Jump }) {
  return (
    <div>
      <h3>Owners</h3>
      {info.unassigned.map((i) => (
        <button key={i} className="ms-link" onClick={() => jump(i, 'worker')}>
          Assign stage {i}
        </button>
      ))}
      {info.owners.map(({ worker, stages: ids, busy, slot, queued, issue, question }) => (
        <div key={worker.id} className="ms-owner-line">
          <button className="ms-link" onClick={() => open({ kind: 'thread', id: worker.id })}>
            {worker.queuePaused && 'Open '}
            {agentLabel(p.workers, worker)}
            {worker.queuePaused && ' to resume'}
          </button>
          {worker.lead && ' · Team lead'}
          {busy && ' · Busy'}
          {worker.run &&
            slot === false &&
            (info.workspace ? ' · Workspace slot only' : ' · No slot held now')}
          {!!queued && ' · ' + queued + ' queued'}
          {ids.length > 1 && ' · One at a time'}
          {info.accountHolds.has(worker.id) && (
            <p className="ms-caution">{info.accountHolds.get(worker.id)}</p>
          )}
          {worker.queuePaused && (
            <p className="ms-caution">
              Queue paused. New stages and messages wait.
              {worker.run && slot && ' The current turn keeps its slot.'}
            </p>
          )}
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
          {!p.demo && (
            <details>
              <summary>Owner settings</summary>
              <OwnerSettings p={p} worker={worker} snapshot={snapshot} />
            </details>
          )}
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
  accountPins,
  p,
  snapshot,
  steps,
  turnLimit,
  decisions,
  proposal,
  edit,
  open,
  ready,
  busy,
  ownerChanges,
  conflict,
  launchButton,
  children,
}: Props) {
  const [expanded, expand] = useState(false)
  // Standalone previews have no draft to save to.
  const [pinned, pin] = useState<string[]>([])
  const toggle = useRef<HTMLButtonElement>(null)
  const [review, setReview] = useState<string>()
  const reviewing = ownerChanges && ownerChanges.stamp === review
  useLayoutEffect(() => {
    if (review && !reviewing) {
      setReview(undefined)
      if (document.activeElement === document.body) toggle.current?.focus()
    }
  }, [review, reviewing])
  const id = useId()
  const project = useMemo(() => launchProject(p, proposal), [p, proposal])
  const info = useMemo(() => capacityPreview(project, steps, snapshot), [project, steps, snapshot])
  const scope = useMemo(() => scopePreview(project, steps), [project, steps])
  const summarize = !expanded && steps.length > 1 && ready && !ownerChanges && !busy
  const estimate = useMemo(() => {
    if (decisions === 'stale' || (!expanded && !summarize)) return
    const inputs = forecastInputs(project, steps, scope, snapshot?.projects)
    return { ...inputs, current: firstTurns(inputs.queue, steps, info, inputs.scope, info.limit, turnLimit) }
  }, [project, steps, scope, snapshot, info, turnLimit, expanded, summarize, decisions])
  const current = summarize ? estimate?.current : undefined
  const held = current?.rows.find((row) => row.state === 'wait' && !steps[row.stage - 1].deps.length)
  const reviews = steps.flatMap((s, i) => (s.review ? [i + 1] : []))
  const code = steps.flatMap((s, i) => (s.codeDeps.length ? [i + 1] : []))
  const busyOwners = info.owners.filter((o) => o.busy).length
  const paused = info.owners.filter((o) => o.worker.queuePaused).length
  const waiting = info.owners.filter(
    (o) => !o.busy && !o.worker.queuePaused && (o.issue || o.question || o.queued),
  ).length
  const shared = info.owners.filter((o) => o.stages.length > 1).length
  const accountWait = info.owners.find(({ worker }) => info.accountHolds.has(worker.id))
  const count = scope.conflicts.length
  const warnings = [
    !conflict && !current && accountWait && info.accountHolds.get(accountWait.worker.id),
    paused && paused + (paused === 1 ? ' agent queue paused' : ' agent queues paused'),
    count && count + (count === 1 ? ' overlap' : ' overlaps'),
    busyOwners && busyOwners + ' busy',
    !current && waiting && waiting + ' waiting',
    shared && shared + ' shared',
    reviews.length && reviews.length + (reviews.length === 1 ? ' review' : ' reviews'),
  ]
    .filter(Boolean)
    .join(' · ')
  const jump: Jump = (stage, field) => {
    expand(false)
    setReview(undefined)
    edit(steps[stage - 1].id, field)
  }
  return (
    <div
      ref={measureFooter}
      className="ms-footer ms-preflight"
      inert={busy}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && (expanded || reviewing)) {
          setReview(undefined)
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
        title="Preview stages and try a different concurrency limit"
        aria-expanded={expanded}
        aria-controls={expanded ? id : undefined}
        aria-describedby={id + '-summary'}
        onClick={() => {
          setReview(undefined)
          expand(!expanded)
        }}
      >
        <Gauge size={15} /> Preview {expanded ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
      </button>
      <div id={id + '-summary'} className="ms-preview-summary ms-row ms-wrap">
        <strong>
          {steps.length === 1 ? '1 stage' : info.roots.length + ' independent'} · {slots(info)}
          {!p.demo && info.owners.some(({ worker }) => worker.lead) && ' · Team lead assigned'}
        </strong>
        {current && (
          <span>
            {current.possible === undefined
              ? 'First turn estimate unknown'
              : current.possible + ' of ' + steps.length + ' could start'}
            {held && !info.paused && ['demo', 'online'].includes(info.connection) && (
              <span className="ms-caution">
                {' '}
                · Stage {held.stage} · {held.reason}
              </span>
            )}
          </span>
        )}
        {!!warnings && (
          <span className="ms-row ms-caution">
            <TriangleAlert size={13} />
            {warnings}
          </span>
        )}
      </div>
      {reviewing && <OwnerReview id={id} p={p} snapshot={snapshot} changes={ownerChanges} />}
      {expanded && (
        <section id={id} className="ms-preview-details" aria-label="Launch details" tabIndex={0}>
          <AccountReadiness
            p={project}
            snapshot={snapshot}
            info={info}
            steps={steps}
            turnLimit={turnLimit}
            {...(accountPins ?? {
              pinned,
              toggle: (key: string) =>
                pin((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key])),
            })}
          />
          {!estimate ? (
            <p className="ms-caution">Review required decisions to see the first turn estimate.</p>
          ) : (
            <StageForecast
              workers={p.workers}
              key={p.id}
              estimate={estimate}
              steps={steps}
              info={info}
              turnLimit={turnLimit}
              select={(stage) => jump(stage, 'title')}
            />
          )}
          <div>
            <h3>Project capacity</h3>
            <p>
              {info.active === undefined ? 'Active turns unknown' : info.active + ' active'} ·{' '}
              {info.limit === 0 ? 'No project slot cap' : 'Slot cap ' + cap(info.limit)}
            </p>
            {info.workspace !== undefined && (
              <p>
                {info.workspace ? (
                  <>
                    Workspace · {info.workspace.occupied} occupied ({info.workspace.connecting} connecting)
                    {' · '}
                    {info.workspace.limit ? 'Cap ' + info.workspace.limit : 'No workspace cap'}
                    {!!info.workspace.limit &&
                      info.workspace.occupied > info.workspace.limit &&
                      '. Submitted turns keep their slots.'}
                  </>
                ) : (
                  'Workspace capacity unknown'
                )}
                <br />
                Change the workspace limit in Overview.
              </p>
            )}
            <p>
              Limits per root task
              <br />
              Turns {cap(info.turns)} · Peer turns {cap(info.peer)}
            </p>
            <button className="ms-link" onClick={() => open({ kind: 'usage' })}>
              Usage &amp; limits
            </button>
          </div>
          <div>
            <h3>Prerequisites &amp; review</h3>
            <p>
              {stages(info.roots)} · {decisions ? 'No earlier stages' : 'No prerequisites'}
            </p>
            {decisions && <p>Every stage requires the selected decision versions.</p>}
            {info.roots.length < steps.length && <p>Other stages wait for results and required reviews.</p>}
            {!!reviews.length && <p>{stages(reviews)} · Your review is required before completion.</p>}
            {!!code.length && <p>{stages(code)} · Requires a verified commit in the receiving checkout.</p>}
            {!p.demo && <p className="ms-muted">Codex may request approval.</p>}
            <p className="ms-muted">Start times are unknown.</p>
          </div>
          <Owners p={p} snapshot={snapshot} info={info} jump={jump} open={open} />
          <Scopes scope={scope} jump={jump} open={open} demo={p.demo} />
        </section>
      )}
      <div className="ms-preview-notice ms-muted">
        {ownerChanges && (
          <span role="alert" className="ms-caution">
            Owner settings changed. Review before launch.
          </span>
        )}
        {conflict && (
          <>
            <span className="ms-danger" role="alert">
              New launch blocked · Stage {conflict.stage} · <bdi>{conflict.name}</bdi> · {conflict.reason}
            </span>
            <button className="ms-link" onClick={() => jump(conflict.stage, 'worker')}>
              Change stage owner
            </button>
            <button className="ms-link" onClick={() => open({ kind: 'settings', tab: 'account' })}>
              Connection settings
            </button>
          </>
        )}
        {children}
        <span>
          {p.paused && <strong className="ms-caution">Project paused. Tasks wait for resume. </strong>}
          {!p.demo && p.activityStale
            ? 'Reconnecting to Relay. Current capacity is unknown.'
            : !p.demo && p.storageHold
              ? 'Waiting for project changes to be saved. New work is on hold.'
              : !conflict && connection[info.connection]}
        </span>
      </div>
      {ownerChanges ? (
        <button
          className="btn"
          aria-expanded={!!reviewing}
          aria-controls={reviewing ? id : undefined}
          onClick={() => {
            expand(false)
            setReview(reviewing ? undefined : ownerChanges.stamp)
          }}
        >
          {reviewing ? 'Back to plan' : 'Review owner changes'}
        </button>
      ) : (
        launchButton
      )}
    </div>
  )
}
