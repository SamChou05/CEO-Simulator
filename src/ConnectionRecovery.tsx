import { useRef, useState } from 'react'
import { accountPattern } from '../server/accounts/routing.mjs'
import { loginChange } from './work/loginChange.mjs'
import { ArrowUpRight } from 'lucide-react'
import { uniqueById } from './records'
import type { Project, Snapshot, Worker } from './types'

export function connectionState(
  profile: Pick<Snapshot, 'online' | 'signedIn' | 'accountChanged' | 'defaultHomeChanged'>,
) {
  if (profile.accountChanged && profile.defaultHomeChanged) return 'Default home changed'
  if (profile.accountChanged === true) return 'Sign-in changed'
  if (profile.online === false) return 'Offline'
  if (profile.online !== true) return 'Unknown'
  if (profile.signedIn === false) return 'Signed out or unconfirmed'
  return profile.signedIn === true ? 'Online' : 'Unknown'
}

export function reviewHelp(profile: Pick<Snapshot, 'defaultHomeChanged'>) {
  return profile.defaultHomeChanged
    ? 'Restore the original CODEX_HOME and restart Relay. If you moved the same ChatGPT account, review its sign-in below.'
    : 'Relay restarted with a sign-in change on hold. Reconnecting alone won’t release it.'
}

const recovery = {
  'Default home changed': 'Restore the original CODEX_HOME and restart Relay.',
  'Sign-in changed': loginChange.help,
  Offline:
    'Check that Relay can access the Codex CLI and the original Codex home, then retry the connection.',
  'Signed out or unconfirmed':
    'Check sign-in in the original Codex home. If needed, run codex login there, then retry the connection.',
  Unknown: 'Check the original account configuration. Retry the connection to confirm its status.',
  'Missing profile':
    'Restore the original Codex home path in RELAY_CODEX_ACCOUNTS and restart Relay. Reusing the name alone won’t reconnect these agents.',
}

type Agent = {
  worker: Worker
  queued: number
  waiting: number
  messages: number
  duplicateName: boolean
  unique: boolean
}

type Group = {
  name: string
  state: keyof typeof recovery
  projects: Map<Project, Agent[]>
  review?: { token: string; scope: string } | null
}

function affectedProfiles(snapshot: Snapshot) {
  const accounts = new Map(uniqueById(snapshot.accounts ?? []).map((a) => [a.id, a]))
  const configured = new Set(snapshot.accounts?.map((a) => a.id))
  const groups = new Map<string, Group>()
  for (const project of snapshot.projects) {
    if (project.demo) continue
    const affected = new Map<string, Agent>()
    const workers = new Set(uniqueById(project.workers))
    const names = new Map<string, number>()
    for (const w of project.workers) names.set(w.name, (names.get(w.name) ?? 0) + 1)
    for (const worker of project.workers) {
      const { accountId: id = 'default' } = worker
      const account = accounts.get(id)
      // The top-level flags are aggregate values whenever a pool is configured.
      const profile = account ?? (!snapshot.accounts && id === 'default' ? snapshot : undefined)
      const state = profile
        ? connectionState(profile)
        : configured.has(id) || !id || id === 'default'
          ? 'Unknown'
          : 'Missing profile'
      if (state === 'Online') continue
      let group = groups.get(id)
      if (!group) {
        group = {
          name: account?.name || (id === 'default' ? 'Default' : id || 'Unknown profile'),
          state,
          projects: new Map(),
        }
        groups.set(id, group)
      }
      const agent = {
        worker,
        queued: 0,
        waiting: 0,
        messages: 0,
        duplicateName: (names.get(worker.name) ?? 0) > 1,
        unique: workers.has(worker),
      }
      if (agent.unique) affected.set(worker.id, agent)
      const rows = group.projects.get(project) ?? []
      rows.push(agent)
      group.projects.set(project, rows)
    }
    if (!affected.size) continue
    for (const t of project.tasks) {
      const row = affected.get(t.worker)
      if (row && t.id !== row.worker.run?.task && (t.status === 'queued' || t.status === 'waiting'))
        row[t.status]++
    }
    for (const m of project.messages) {
      const row = affected.get(m.to)
      if (row && m.state === 'sent' && !m.attempt && !m.defer && !m.failed && !m.dismissed) row.messages++
    }
  }
  // A held profile can have no active agents. A pooled snapshot's aggregate
  // flags never authorize a review for Default.
  const roster = snapshot.accounts ?? [{ ...snapshot, id: 'default', name: 'Default', provider: 'codex' }]
  for (const [index, profile] of roster.entries()) {
    const { id, name, loginReview } = profile
    if (profile.accountChanged !== true || loginReview === undefined) continue
    const group: Group = groups.get(id) ?? {
      name,
      state: profile.defaultHomeChanged ? 'Default home changed' : 'Sign-in changed',
      projects: new Map(),
    }
    groups.set(id, group)
    group.review = null
    if (
      profile.provider !== 'codex' ||
      typeof id !== 'string' ||
      !accountPattern.test(id) ||
      typeof name !== 'string' ||
      !name.trim() ||
      typeof loginReview !== 'string' ||
      !loginReview.trim() ||
      roster.some(
        (other, position) =>
          position !== index &&
          (other.id === id ||
            other.loginReview === loginReview ||
            (typeof other.name === 'string' &&
              other.name.trim().toLowerCase() === name.trim().toLowerCase())),
      )
    )
      continue
    // Refresh consent when the reviewed account or its visible queues change.
    const queues = Array.from(group.projects, ([project, agents]) => [
      project.id,
      project.name,
      project.paused,
      agents.map(({ worker, queued, waiting, messages }) => [
        worker.id,
        worker.name,
        worker.queuePaused,
        worker.archived,
        queued,
        waiting,
        messages,
      ]),
    ])
    group.review = {
      token: loginReview,
      scope: JSON.stringify([
        !!snapshot.accounts,
        !!snapshot.loginReviewError,
        !!profile.defaultHomeChanged,
        id,
        name,
        loginReview,
        profile.online,
        profile.signedIn,
        queues,
      ]),
    }
  }
  return groups
}

function LoginReview({ name, confirm }: { name: string; confirm: () => void }) {
  const [open, setOpen] = useState(false)
  const [checked, setChecked] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  return (
    <div className="pref-login-review">
      <button
        type="button"
        className="btn"
        ref={trigger}
        aria-expanded={open}
        aria-label={'Review sign-in for ' + name}
        onClick={() => {
          setChecked(false)
          setOpen(!open)
        }}
      >
        Review sign-in
      </button>
      {open && (
        <div role="group" aria-label={'Confirm sign-in for ' + name}>
          <p>
            Check the original account in native Codex for <bdi>{name}</bdi>. Relay can’t verify the previous
            login after a restart.
          </p>
          <p>
            <strong>
              Queued work may start and messages may be delivered immediately across all projects using this
              account.
            </strong>
          </p>
          <label>
            <input
              type="checkbox"
              autoFocus
              checked={checked}
              onChange={(event) => setChecked(event.target.checked)}
            />
            <span>
              I checked that <bdi>{name}</bdi> uses the original Codex sign-in.
            </span>
          </label>
          <div>
            <button type="button" className="btn primary" disabled={!checked} onClick={confirm}>
              Confirm sign-in
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setOpen(false)
                setChecked(false)
                trigger.current?.focus()
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

export function ConnectionRecovery({
  snapshot,
  blocked,
  confirm,
  current,
  openThread,
  openProjectThread,
}: {
  snapshot: Snapshot
  blocked: boolean
  confirm: (accountId: string, token: string) => void
  current: string
  openThread: (id: string) => void
  openProjectThread?: (projectId: string, workerId: string) => void
}) {
  const groups = affectedProfiles(snapshot)
  if (!groups.size) return null
  const projects = new Set(uniqueById(snapshot.projects))
  return (
    <section className="pref-recovery" aria-label="Affected agents">
      <h4>Affected agents</h4>
      <p>
        Counts show task status and pending messages separately. Other holds can still prevent work from
        starting.
      </p>
      {Array.from(groups, ([id, { name, state, projects: affected, review }]) => (
        <div className="pref-recovery-card" key={id}>
          <strong>
            <bdi>{name}</bdi> · {state}
          </strong>
          {state === 'Default home changed' && review && (
            <p>
              Confirming will use the new folder for all Default agents. For a different account or an API
              key, restore the original Codex home and restart Relay.
            </p>
          )}
          {review === undefined ? (
            <p>{recovery[state]}</p>
          ) : !review ? (
            <p>Sign-in review unavailable. Refresh the account list.</p>
          ) : null}
          {Array.from(affected, ([project, agents], index) => (
            <div
              className="pref-recovery-project"
              key={projects.has(project) ? project.id : 'ambiguous:' + index}
            >
              <strong>
                <bdi>{project.name}</bdi>
                {project.paused && ' · Project paused'}
              </strong>
              <small>
                <bdi>{project.cwd || project.id}</bdi>
              </small>
              {agents.map(({ worker, queued, waiting, messages, duplicateName, unique }, i) => {
                const local = project.id === current
                const name = worker.name + (duplicateName ? ' · ' + worker.id : '')
                return (
                  <div className="pref-recovery-agent" key={unique ? worker.id : 'ambiguous:' + i}>
                    <div>
                      <bdi>{name}</bdi>
                      {worker.archived ? ' · Archived' : worker.queuePaused && ' · Queue paused'}
                      {worker.cwd && worker.cwd !== project.cwd && (
                        <small>
                          <bdi>{worker.cwd}</bdi>
                        </small>
                      )}
                      <small>
                        {unique ? (
                          <>
                            {queued} queued · {waiting} waiting
                            {messages > 0 && (
                              <>
                                {' '}
                                · {messages} pending {messages === 1 ? 'message' : 'messages'}
                              </>
                            )}
                          </>
                        ) : (
                          'Counts unavailable · ambiguous agent'
                        )}
                      </small>
                    </div>
                    {unique && projects.has(project) && (local || openProjectThread) && (
                      <button
                        type="button"
                        className="btn"
                        aria-label={`Open thread for ${name} in ${project.name} · ${project.cwd || project.id}`}
                        onClick={() =>
                          local ? openThread(worker.id) : openProjectThread?.(project.id, worker.id)
                        }
                      >
                        Thread <ArrowUpRight size={13} />
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          ))}
          {review && !blocked && (
            <LoginReview key={review.scope} name={name} confirm={() => confirm(id, review.token)} />
          )}
        </div>
      ))}
    </section>
  )
}
