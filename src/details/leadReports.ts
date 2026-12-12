import { gateAction, workGate } from '../attention/workGate.mjs'
import { workerWait } from '../attention/workerWait'
import { live } from '../model'
import { uniqueById } from '../records'
import type { Panel, Project, Task, Worker } from '../types'

type Gate = NonNullable<ReturnType<typeof workGate>>
type Link = { label: string; panel: Panel; hint?: string }

// waitForChildren links reports through deps. A manual child added during
// the review turn is a separate report, even when it has finished already.
function reportPhase(parent: Task, children: Task[], owner?: Worker) {
  const deps = new Set(parent.deps)
  const linked = children.filter((child) => deps.has(child.id))
  if (!linked.length) return
  const pending = linked.filter(live).length
  if (pending)
    return parent.status === 'waiting'
      ? 'Waiting for ' + pending + (pending === 1 ? ' report' : ' reports')
      : undefined
  if (parent.status === 'queued' || parent.status === 'waiting')
    return linked.length === children.length ? 'Reports ready' : undefined
  const run = owner?.run
  const attempt = parent.attempts?.at(-1)
  if (
    attempt &&
    (attempt.id !== run?.key ||
      attempt.worker !== parent.worker ||
      attempt.endedAt ||
      (attempt.turn && attempt.turn !== run?.turn))
  )
    return
  if (
    parent.status === 'working' &&
    run?.task === parent.id &&
    run.turn &&
    !run.stop &&
    !run.finishing &&
    !run.checking
  )
    return (
      'Review turn in progress' +
      (linked.length === children.length ? '' : ' · More subtasks outside this turn')
    )
}

const labels: Record<string, string> = {
  stop: 'Review stop',
  input: 'Provide input',
  overlap: 'Review file conflict',
  failed: 'Review failure',
  interrupted: 'Review interruption',
}

// A shared budget or a peer request can hold several assignments. Count
// every affected child, then show one link to the underlying request.
export function childRequests(p: Project, parent: Task, children: Task[]) {
  const ids = new Set(children.map((t) => t.id))
  const byTask = new Map<string, Map<string, Gate>>()
  const external = new Set<string>()
  const collect = (g: Gate) => {
    if (!ids.has(g.task)) return
    const gates = byTask.get(g.task) ?? new Map<string, Gate>()
    gates.set(g.issue.id, g)
    byTask.set(g.task, gates)
    // These actions already appear on the parent or its dependency path.
    if (live(parent) && (!g.issue.task || !ids.has(g.issue.task)))
      external.add(JSON.stringify(gateAction(p, g).panel))
  }
  if (live(parent)) workGate(p, parent, collect)
  else for (const t of children) if (live(t)) workGate(p, t, collect)
  return { byTask, external }
}

function childState(p: Project, parent: Task, task: Task, owner: Worker | undefined, gates: Gate[]) {
  const links: Link[] = []
  const actions: string[] = []
  const panel: Panel = { kind: 'task', id: task.id }
  const { status, id, worker } = task
  if (status === 'completed')
    return { panel, links, actions, outcome: task.result && 'Result · ' + task.result }
  if (status === 'cancelled') {
    const code = parent.codeDeps?.includes(id) && live(parent)
    if (
      code &&
      ['waiting', 'queued', 'failed', 'interrupted'].includes(parent.status) &&
      parent.checkRuns?.at(-1)?.status !== 'running'
    )
      links.push({ label: 'Edit lead prerequisites', panel: { kind: 'task', id: parent.id, tab: 'edit' } })
    return {
      panel,
      links,
      actions,
      outcome: code
        ? 'No code available. Review this prerequisite and choose Result available or verify a replacement.'
        : 'Cancellation report only',
    }
  }

  let outcome: string | undefined
  for (const gate of gates) {
    const { issue } = gate
    const next = gateAction(p, gate)
    const label = labels[issue.kind] || next.label
    if (next.panel.kind === 'task') {
      actions.push(label)
      if (issue.kind === 'check') panel.tab = 'checks'
    } else {
      const hint = ['question', 'permission', 'input'].includes(issue.kind) ? issue.title : undefined
      links.push({ label, panel: next.panel, hint })
    }
    if (status === 'blocked' && issue.kind === 'review' && issue.task === id && issue.worker === worker)
      outcome = issue.result && 'Pending review · ' + issue.result
  }

  if (!gates.length) {
    if (status === 'failed' || status === 'interrupted') {
      actions.push('Open to resume')
      const last = task.attempts?.at(-1)
      if (last?.worker === worker && last.status === status) outcome = last.reason
    } else if (status === 'blocked') actions.push('Inspect task')
    else if (status === 'waiting' || status === 'queued') {
      const wait = workerWait(p, task, undefined)
      outcome = wait?.text
      if (wait?.target.tab === 'edit' && task.checkRuns?.at(-1)?.status !== 'running')
        links.push({ label: 'Edit prerequisites', panel: wait.target })
      else if (task.waitReason && task.codeDeps?.length && !p.demo)
        links.push({
          label: 'Inspect code prerequisites',
          panel: { kind: 'codeReview', tab: 'consumer', id },
        })
      if (owner?.queuePaused && !owner.archived && owner.run?.task !== id)
        links.push({ label: 'Open paused queue', panel: { kind: 'thread', id: worker } })
    }
  }
  return { panel, links, actions, outcome }
}

export function leadReports(project: Project, parent: Task) {
  const p = {
    ...project,
    tasks: uniqueById(project.tasks),
    workers: uniqueById(project.workers),
    issues: uniqueById(project.issues),
    messages: uniqueById(project.messages),
  }
  const children = p.tasks.includes(parent)
    ? p.tasks.filter((task) => task.parent === parent.id && task.id !== parent.id)
    : []
  const owners = new Map(p.workers.map((w) => [w.id, w]))
  const names = new Map<string, number>()
  for (const w of p.workers) {
    const name = w.name.toLowerCase()
    names.set(name, (names.get(name) ?? 0) + 1)
  }
  const { byTask, external } = childRequests(p, parent, children)
  const rows = children.map((task) => {
    const owner = owners.get(task.worker)
    const duplicate = owner && names.get(owner.name.toLowerCase())! > 1
    const name = owner
      ? owner.name + (duplicate ? ' · ' + owner.id : '') + (owner.archived ? ' · Archived' : '')
      : 'Unavailable agent'
    const gates = Array.from(byTask.get(task.id)?.values() ?? [])
    return { task, owner: name, ...childState(p, parent, task, owner, gates) }
  })
  // Keep unresolved requests at the top and preserve assignment order within each group.
  const priority = (row: (typeof rows)[number]) =>
    row.actions.length || row.links.length ? 0 : live(row.task) ? 1 : 2
  rows.sort((a, b) => priority(a) - priority(b))
  const completed = rows.filter(({ task }) => task.status === 'completed').length
  const cancelled = rows.filter(({ task }) => task.status === 'cancelled').length
  const held = rows.filter(({ actions, links }) => actions.length || links.length).length
  const seen = external
  for (const row of rows) {
    row.links = row.links.filter(({ panel }) => {
      const key = JSON.stringify(panel)
      if (!seen.has(key)) {
        seen.add(key)
        return true
      }
      if (panel.kind === 'thread') row.outcome ??= 'Agent queue paused'
      if (panel.kind === 'usage') row.outcome ??= 'Shared budget hold'
      if (panel.kind === 'issue') row.outcome ??= 'Shared request pending'
      return false
    })
  }
  // An ambiguous task ID must never be counted as a known outcome.
  const exact = children.length === project.tasks.filter((t) => t.parent === parent.id).length
  const phase = exact
    ? reportPhase(parent, children, p.demo ? undefined : owners.get(parent.worker))
    : 'Some task links are unavailable'
  return { rows, completed, cancelled, held, phase }
}
