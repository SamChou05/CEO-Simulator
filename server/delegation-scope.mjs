import { blockedByQuestion, nextDelivery } from './delivery.mjs'
import { owner, terminal } from './scheduling.mjs'
import { uniqueWorker } from './worker-location.mjs'
import { checkout } from './turn-context.mjs'

export const pathList = (s) =>
  String(s || '')
    .split(/[,\n]/)
    .map((v) => v.trim().replace(/^\.\//, '').replace(/\/$/, ''))
    .filter(Boolean)

const sharesFiles = (files, targets) =>
  pathList(files).some((a) => targets.some((b) => a === b || a.startsWith(b + '/') || b.startsWith(a + '/')))
const pair = (a, b) => a.parent === b.id || b.parent === a.id

// A lead already waits for child reports. A reverse dependency would make
// that wait circular. Hold only while the other turn owns the checkout.
export function delegatedWait(p, w, t, candidates = p.tasks) {
  if (!t?.files) return
  const targets = pathList(t.files)
  // Older workspaces may have an explicit exception for this pair.
  const allowed =
    t.allowOverlap &&
    p.issues.find((i) => i.kind === 'overlap' && i.task === t.id && i.closed === 'Proceed')?.other
  for (const other of candidates) {
    if (other.worker === w.id || !other.files || other.id === allowed || !pair(t, other)) continue
    const peer = p.workers.find((x) => x.id === other.worker)
    if (!peer || checkout(p, peer) !== checkout(p, w)) continue
    // A live request, check or pending stop still reserves the files. A
    // completed turn awaiting review is governed by the normal task graph.
    const question =
      p.demo &&
      other.status === 'blocked' &&
      p.issues.some((i) => !i.closed && i.task === other.id && i.kind === 'question')
    if (other.status !== 'working' && peer.run?.task !== other.id && !question) continue
    if (sharesFiles(other.files, targets)) return { task: other.id, worker: other.worker }
  }
}

export function overlapOwner(p, w, t) {
  if (t.allowOverlap) return
  const targets = pathList(t.files)
  return p.tasks.find((x) => {
    if (x.worker === w.id || pair(t, x) || !x.files) return false
    const peer = owner(p, x.worker)
    const checking = peer.run?.checking && peer.run.task === x.id
    if (!checking && !['working', 'blocked'].includes(x.status)) return false
    return checkout(p, peer) === checkout(p, w) && sharesFiles(x.files, targets)
  })
}

// A connecting delegate rechecks ownership before turn/start. A warning
// sent sooner could launch a separate delivery instead of parking the task.
export function editingPeer(p, w, t, targets, accepting) {
  let uncertain
  for (const x of p.tasks) {
    if (x.worker === w.id || x.status !== 'working' || !sharesFiles(x.files, targets)) continue
    const peer = uniqueWorker(p, x.worker)
    if (!peer) {
      // Warn locally about these paths only if no shared checkout is confirmed.
      uncertain ??= x
      continue
    }
    if (checkout(p, peer) !== checkout(p, w)) continue
    if (pair(t, x) && !peer.run?.turn && !accepting.has(peer.run)) continue
    return x
  }
  return uncertain
}

// Project only actual candidates. A reply can select a different assignment
// than the queue head. An ordinary delivery owns no assignment files.
export function delegatedWaits(p, available = () => true) {
  const waits = new Map()
  if (p.paused || !p.tasks.some((t) => t.parent && t.files && !terminal(t))) return waits
  const tasks = new Map(p.tasks.map((t) => [t.id, t]))
  const heads = new Map()
  const stuck = new Set()
  const busy = new Set(p.issues.filter((i) => !i.closed).map((i) => i.worker))
  const runs = new Set(p.workers.map((w) => w.run?.task))
  const candidates = []
  for (const t of p.tasks) {
    const active = t.status === 'working' || t.status === 'blocked'
    if (active) busy.add(t.worker)
    if (t.files && (active || runs.has(t.id))) candidates.push(t)
    if (t.status === 'queued' && !heads.has(t.worker)) heads.set(t.worker, t)
    if (cancelledPrerequisite(t, (id) => tasks.get(id))) stuck.add(t.worker)
  }
  if (!candidates.length || !heads.size) return waits
  // Avoid rescanning completed conversations for every idle worker. The
  // delivery helpers still decide eligibility and priority on the full queue.
  const incoming = new Set()
  const asking = new Set()
  for (const m of p.messages) {
    if (m.state === 'sent') incoming.add(m.to)
    if (m.kind === 'question' && m.state !== 'acted') asking.add(m.from)
  }
  for (const w of p.workers) {
    if (!heads.has(w.id) || w.queuePaused || w.archived || w.run || busy.has(w.id) || !available(w)) continue
    const m = !p.demo && incoming.has(w.id) && nextDelivery(p, w.id)
    const t = m ? m.resume && tasks.get(m.resume) : heads.get(w.id)
    if (!t || (!m && (stuck.has(w.id) || (asking.has(w.id) && blockedByQuestion(p, t))))) continue
    const wait = delegatedWait(p, w, t, candidates)
    if (wait) waits.set(t, wait)
  }
  return waits
}

export function cancelledPrerequisite(t, lookup) {
  return (
    t.status === 'waiting' &&
    t.deps?.some((id) => {
      const dep = lookup(id)
      return dep?.status === 'cancelled' && dep.parent !== t.id
    })
  )
}
