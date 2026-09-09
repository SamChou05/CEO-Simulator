import { useLayoutEffect, useRef, useState } from 'react'
import { resolveTurnSettings } from '../../server/turn-settings.mjs'
import type { DetailProps, Project, TurnSettings, Worker } from '../types'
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
const location = (p: Project, w: Worker) =>
  [w.cwd || p.cwd, (w.cwd ? w.branch : p.branch) || 'Branch unknown'].filter(Boolean).join(' · ')
const settings = (turn?: TurnSettings) =>
  [turn?.model || 'Model unknown', turn?.effort ? turn.effort + ' reasoning' : 'Reasoning unknown'].join(
    ' · ',
  )

function accountLabel(w: Worker, snapshot: Context['snapshot']) {
  const id = w.accountId ?? 'default'
  if (id === 'default' && !snapshot?.accounts?.length) return ''
  const account = snapshot?.accounts?.find((a) => a.id === id)
  return account ? ' · Account ' + (account.name || id) : ' · Account unavailable (' + id + ')'
}

function Delegation({ p, worker, snapshot }: Context & { worker: Worker }) {
  const active = p.workers.filter((w) => !w.archived)
  const recipients = active.filter(
    (w) => w.id !== worker.id && (w.receiveDelegation === undefined || w.receiveDelegation === true),
  )
  const slots = Math.max(0, (p.workerLimit ?? 0) - active.length)
  return (
    <>
      <p>
        {recipients.length
          ? 'Can delegate to ' +
            recipients
              .map((w) => w.name + ' (' + w.role + ', ' + location(p, w) + accountLabel(w, snapshot) + ')')
              .join(', ') +
            '.'
          : 'No teammates currently accept delegation.'}
      </p>
      <p>
        {slots
          ? 'Up to ' +
            slots +
            ' new ' +
            (p.isolated ? 'isolated ' : '') +
            (slots === 1 ? 'agent' : 'agents') +
            ' · ' +
            settings(resolveTurnSettings(p, { accountId: worker.accountId }, snapshot)) +
            accountLabel(worker, snapshot)
          : 'No new agent slots.'}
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
        {settings(w.nextSettings)}
        {accountLabel(w, snapshot)}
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
          <strong>{worker.name}</strong>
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
