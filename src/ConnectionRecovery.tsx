import { loginChange } from './work/loginChange.mjs'
import { ArrowUpRight } from 'lucide-react'
import { uniqueById } from './records'
import type { Project, Snapshot, Worker } from './types'

export function connectionState(profile: Pick<Snapshot, 'online' | 'signedIn' | 'accountChanged'>) {
  if (profile.accountChanged === true) return 'Sign-in changed'
  if (profile.online === false) return 'Offline'
  if (profile.online !== true) return 'Unknown'
  if (profile.signedIn === false) return 'Signed out or unconfirmed'
  return profile.signedIn === true ? 'Online' : 'Unknown'
}

const recovery = {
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
  return groups
}

export function ConnectionRecovery({
  snapshot,
  current,
  openThread,
  openProjectThread,
}: {
  snapshot: Snapshot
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
      {Array.from(groups, ([id, group]) => (
        <div className="pref-recovery-card" key={id}>
          <strong>
            <bdi>{group.name}</bdi> · {group.state}
          </strong>
          <p>{recovery[group.state]}</p>
          {Array.from(group.projects, ([project, agents], index) => (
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
        </div>
      ))}
    </section>
  )
}
