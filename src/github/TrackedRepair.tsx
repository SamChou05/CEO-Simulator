import { useState } from 'react'
import { failedIdentities, trackedInstructions } from '../../server/github/tracked-repairs.mjs'
import type { Action, DetailProps, Project } from '../types'
import { useIntentKey } from '../useIntentKey'
import type { Detail } from './model'

type Props = {
  p: Project
  repo: string
  item: Detail
  act: Action
  open: DetailProps['open']
  failed?: string[]
  inactive: boolean
  separate: boolean
  scope: string
  synchronized: () => boolean
}

export function TrackedRepair({
  p,
  repo,
  item,
  act,
  open,
  failed,
  inactive,
  separate,
  scope,
  synchronized,
}: Props) {
  const [choice, choose] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const { keyFor, clear } = useIntentKey()
  if (p.demo || item.kind !== 'pr') return null
  const rows = (p.trackedRepairs ?? []).filter(
    (r) => r.repo.toLowerCase() === repo.toLowerCase() && r.number === item.number,
  )
  const people = p.workers.filter(
    (w) => !w.archived && !w.lead && (w.provider ?? 'codex') === 'codex' && w.missionVersion,
  )
  const selected = people.find((w) => w.missionVersion === choice)
  const existing = rows.find((r) => r.oid === item.oid)
  const disabled = pending || inactive || !!p.activityStale || !!p.storageHold
  async function submit(type: string, fields: Record<string, unknown>) {
    if (disabled) return
    setPending(true)
    setError('')
    try {
      if (type !== 'discardTrackedRepair' && !synchronized())
        throw new Error('Tracking changed. Refresh this PR before continuing.')
      const result = await act(type, { ...fields, key: keyFor({ type, ...fields }) })
      if (type === 'discardTrackedRepair') clear()
      if (type === 'launchTrackedRepair') open({ kind: 'task', id: result })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Check the repair draft before trying again.')
    } finally {
      setPending(false)
    }
  }
  const offer = !existing && failed && item.oid
  if (!offer && !rows.some((r) => !r.task)) return null
  return (
    <section className="gh-repair" aria-label="Tracked CI repair">
      {offer && (
        <>
          <strong>Draft a one-turn repair</strong>
          <p>
            Choose a Codex agent with a clean checkout at {item.oid?.slice(0, 8)}. Saving the draft verifies
            the PR and starts no work.
          </p>
          <label>
            Repair owner
            <select
              aria-label="Repair owner"
              value={selected ? choice : ''}
              disabled={disabled}
              onChange={(e) => choose(e.target.value)}
            >
              <option value="">{people.length ? 'Choose an agent' : 'No eligible agent'}</option>
              {people.map((w) => (
                <option key={w.id} value={w.missionVersion}>
                  {w.name} · {w.branch || p.branch} · {w.accountId || 'default'}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="btn"
            disabled={disabled || !selected}
            onClick={() =>
              void submit('saveTrackedRepair', {
                repo,
                number: item.number,
                oid: item.oid,
                failed,
                owner: selected?.id,
                profile: selected?.missionVersion,
              })
            }
          >
            Save repair draft
          </button>
        </>
      )}
      {rows
        .filter((r) => !r.task)
        .map((r) => {
          const owner = people.find((w) => w.id === r.owner && w.missionVersion === r.profile)
          const current = owner && item.oid === r.oid && failedIdentities(item)
          const prompt = trackedInstructions(r.number, r.oid)
          return (
            <div key={r.id}>
              <strong>
                Saved repair · {r.count} failed {r.count === 1 ? 'check' : 'checks'}
              </strong>
              <p>
                {owner?.name || 'Owner changed'} · {r.account} · {r.branch}
              </p>
              <code>{r.cwd}</code>
              <p>{prompt.title}</p>
              <p>{prompt.context}</p>
              <p>{prompt.expected}</p>
              <p>
                One Codex turn with result review. No automatic retest or publishing. Relay rechecks GitHub
                and the checkout before dispatch.
              </p>
              {!current ? (
                <p role="status">
                  The owner, head or failures changed. Inspect the PR and discard this draft if it no longer
                  applies.
                </p>
              ) : (
                separate && (
                  <p className="gh-partial">Review the linked work before starting a separate repair.</p>
                )
              )}
              <div>
                <button
                  type="button"
                  className="btn"
                  disabled={disabled}
                  onClick={() => void submit('discardTrackedRepair', { draft: r.id })}
                >
                  Discard draft
                </button>
                <button
                  type="button"
                  className="btn primary"
                  disabled={disabled || !current || p.paused || owner?.queuePaused}
                  onClick={() =>
                    void submit('launchTrackedRepair', {
                      draft: r.id,
                      event: r.event,
                      profile: r.profile,
                      expectedGitHub: scope,
                    })
                  }
                >
                  {separate ? 'Start separate repair' : 'Start one-turn repair'}
                </button>
              </div>
            </div>
          )
        })}
      {pending && <span role="status">Checking the repair…</span>}
      {error && <span role="alert">{error}</span>}
    </section>
  )
}
