import { useLayoutEffect, useRef, useState } from 'react'
import { resolveTurnPlan } from '../../server/turn-settings.mjs'
import { unique } from '../records'
import { loginChange } from '../work/loginChange.mjs'
import { agentLabel } from '../agentLabel'
import type { Account, DetailProps, Project, Worker } from '../types'
import { accountMismatch, missionRestriction } from './capacityPreview.mjs'
import type { Step } from './plan'

type Change = { worker: Worker; previousName: string }
export type OwnerChanges = { changed: Change[]; stamp: string; accept: () => void }

// The review belongs to the open editor. Keep each owner's first version
// across typing and new snapshots, until explicitly accepted or deselected.
// Never write settings or approvals into drafts, templates or workflow JSON.
export function useMissionOwners(p: Project, steps: Step[]) {
  const workers: Worker[] = p.workers
  const ids = new Set(steps.map((s) => s.worker).filter(Boolean))
  const selected = workers.filter((w) => !w.archived && ids.has(w.id))
  const current = new Map(selected.map((w) => [w.id, { name: w.name, version: w.missionVersion }]))
  const [seen, remember] = useState(current)
  useLayoutEffect(() => {
    if ([...seen.keys()].some((id) => !ids.has(id)) || selected.some((w) => !seen.has(w.id))) {
      const next = new Map([...seen].filter(([id]) => ids.has(id)))
      for (const [id, pin] of current) if (!next.has(id)) next.set(id, pin)
      remember(next)
    }
  })

  // Demo and older hosts don't publish owner versions. If a versioned
  // snapshot loses a selected version, never downgrade to an unguarded POST.
  const supported = workers.some((w) => w.missionVersion) || [...seen.values()].some((v) => v.version)
  const missing =
    supported &&
    (current.size !== ids.size || selected.length !== ids.size || selected.some((w) => !w.missionVersion))
  const expectedOwners = supported
    ? selected.map((w) => ({ id: w.id, version: w.missionVersion }))
    : undefined
  const changed = selected.flatMap((worker) => {
    const prior = seen.get(worker.id)
    return prior && prior.version !== worker.missionVersion ? [{ worker, previousName: prior.name }] : []
  })
  return { expectedOwners, missing, changed, accept: () => remember(current) }
}

type Context = Pick<DetailProps, 'p' | 'snapshot'>
// A missing or offline profile may still queue. A different login or
// conflicting thread binding cannot accept a new launch.
function accountConflict(worker: Worker, snapshot: Context['snapshot'], account?: Account) {
  const mismatch = accountMismatch(worker, account)
  if (mismatch) return mismatch
  const single = !snapshot?.accounts?.length && (worker.accountId ?? 'default') === 'default'
  if ((single ? snapshot : account)?.accountChanged === true) return loginChange.label
}

export function launchConflict(p: Project, stages: { owner?: Worker }[], snapshot: Context['snapshot']) {
  if (p.demo) return
  for (const [index, { owner }] of stages.entries()) {
    if (!owner) continue
    const profile = unique(snapshot?.accounts ?? [], owner.accountId ?? 'default')
    const reason = accountConflict(owner, snapshot, profile)
    if (reason) return { stage: index + 1, name: agentLabel(p.workers, owner), reason }
  }
}

const location = (p: Project, w: Worker) =>
  [w.cwd || p.cwd, (w.cwd ? w.branch : p.branch) || 'Branch unknown'].filter(Boolean).join(' · ')

function accountLabel(id: string, accounts: Account[], account?: Account) {
  if (id === 'default' && !accounts.length) return 'Account Default'
  if (!account) return 'Account unavailable (' + id + ')'
  const duplicate = accounts.some((other) => other !== account && other.name === account.name)
  return 'Account ' + (account.name || id) + (duplicate ? ' (' + id + ')' : '')
}

function NextTurn({ p, worker, snapshot, proposed }: Context & { worker: Worker; proposed?: boolean }) {
  const id = worker.accountId ?? 'default'
  const accounts = snapshot?.accounts ?? []
  const account = unique(accounts, id)
  const issue = accountConflict(worker, snapshot, account) || missionRestriction(worker)
  if (issue) return <span className="ms-caution">{issue}</span>
  // A proposed agent inherits only the lead's account. Existing agents already
  // have a server projection, independent of any turn currently in progress.
  const { settings, hold } = proposed
    ? resolveTurnPlan(p, { accountId: worker.accountId }, snapshot)
    : { settings: worker.nextSettings, hold: worker.effortHold }
  return (
    <>
      <bdi>{settings?.model || 'Model unknown'}</bdi>
      {!hold && ' · ' + (settings?.effort ? settings.effort + ' reasoning' : 'Reasoning unknown')}
      {' · '}
      <bdi>{accountLabel(id, accounts, account)}</bdi>
      {hold && (
        <span className="ms-caution">
          {' · '}
          {p.activityStale || p.storageHold ? 'Last reported effort hold' : 'Next turn on hold'} · {hold}
        </span>
      )}
    </>
  )
}

function Delegation({ p, worker, snapshot }: Context & { worker: Worker }) {
  const active = p.workers.filter((w) => !w.archived)
  const recipients = active.filter(
    (w) => w.id !== worker.id && (w.receiveDelegation === undefined || w.receiveDelegation === true),
  )
  const slots = Math.max(0, (p.workerLimit ?? 0) - active.length)
  return (
    <>
      {recipients.length ? (
        <div>
          Can delegate to
          {recipients.map((w) => (
            <p key={w.id}>
              <bdi>{agentLabel(p.workers, w)}</bdi> ({w.role}, {location(p, w)}) ·{' '}
              <NextTurn p={p} worker={w} snapshot={snapshot} />
            </p>
          ))}
        </div>
      ) : (
        <p>No teammates currently accept delegation.</p>
      )}
      <p>
        {slots ? (
          <>
            Up to {slots} new {p.isolated && 'isolated '}
            {slots === 1 ? 'agent' : 'agents'} ·{' '}
            <NextTurn p={p} worker={worker} snapshot={snapshot} proposed />
          </>
        ) : (
          'No new agent slots.'
        )}
      </p>
      {(!!slots || !!recipients.length) && (
        <p>
          {p.defaultReview
            ? 'Delegated tasks require your review.'
            : 'Delegated tasks can finish without your review.'}
        </p>
      )}
    </>
  )
}

export function OwnerSettings({ p, worker: w, snapshot }: Context & { worker: Worker }) {
  return (
    <>
      <p>
        {w.role} · {w.lead ? 'Team lead' : 'No automatic delegation'}
      </p>
      <p>
        <NextTurn p={p} worker={w} snapshot={snapshot} />
      </p>
      <p>{location(p, w)}</p>
      {w.lead && <Delegation p={p} worker={w} snapshot={snapshot} />}
      <p className="ms-setting-copy">
        <strong>Goal</strong> {w.goal?.text || 'None'}
      </p>
      <p className="ms-setting-copy">
        <strong>Instructions</strong> {w.instructions || 'None'}
      </p>
    </>
  )
}

export function OwnerReview({ p, snapshot, changes, id }: Context & { changes: OwnerChanges; id: string }) {
  const section = useRef<HTMLElement>(null)
  useLayoutEffect(() => section.current?.focus(), [])
  return (
    <section
      id={id}
      className="ms-preview-details ms-owner-review"
      aria-label="Changed owner settings"
      tabIndex={-1}
      ref={section}
    >
      <h3>Review owner changes</h3>
      <p>
        These settings changed while you were planning. Queued stages use the settings in effect when they
        start.
      </p>
      {changes.changed.map(({ worker, previousName }) => (
        <article key={worker.id}>
          <strong>{agentLabel(p.workers, worker)}</strong>
          {worker.name !== previousName && ' (previously ' + previousName + ')'}
          <OwnerSettings p={p} worker={worker} snapshot={snapshot} />
        </article>
      ))}
      <button className="btn" onClick={changes.accept}>
        Use current settings
      </button>
    </section>
  )
}
