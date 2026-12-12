import type { Log, Project, Worker } from '../types'
import { isPermission } from '../attention/signals.mjs'

// A start event can outlive the tool or even its turn. Only report turn state
// from the current snapshot, independently of the thread's recorded events.
export function turnPhase(p: Project, w: Worker) {
  if (p.demo) return 'Simulated agent'
  const r = w.run
  if (!r) return 'No active turn reported'
  if (r.finishing) return 'Recording results'
  if (r.checkingStop) return 'Checking stop request'
  if (r.stopIssue) return 'Stop unconfirmed'
  if (r.stop) return 'Stop requested'
  if (r.checking) return 'Checking prerequisites'
  if (!r.turn) return 'Preparing turn'
  const issues = p.issues.filter(
    (i) => !i.closed && i.worker === w.id && (!i.turn || i.turn === r.turn) && (!i.task || i.task === r.task),
  )
  if (issues.some(isPermission)) return 'Awaiting permission'
  if (issues.some((i) => i.kind === 'input')) return 'Awaiting input'
  if (r.planning) return 'Planning turn active'
  if (r.task) return 'Assignment turn active'
  if (r.delivery) return 'Message turn active'
  return 'Turn active'
}

// Never forward log text, detail, references or paths to the Office preview.
function observation(p: Project, e: Log) {
  switch (e.kind) {
    case 'command':
      switch (e.text) {
        case 'Running command':
          return 'Command started'
        case 'Command finished':
        case 'Command completed':
          return 'Command finished'
        case 'Command failed':
          return 'Command failed'
        case 'Command declined':
          return 'Command declined'
        default:
          return 'Command event'
      }
    case 'file':
      switch (e.text) {
        case 'Editing files':
          return 'File edit started'
        case 'File change completed':
          return 'File edit completed'
        case 'File change failed':
          return 'File edit failed'
        case 'File change declined':
          return 'File edit declined'
        default:
          return 'File change event'
      }
    case 'reply':
      // The coordinator also logs a delivery turn ending as a 'reply'.
      if (
        e.text === 'Finished reviewing message' &&
        e.ref &&
        p.messages.some((m) => m.id === e.ref && m.to === e.worker)
      )
        return 'Message review ended'
      return 'Reply recorded'
    case 'note':
      if (e.text === 'Saved a finding') return 'Finding saved'
      break
    case 'steer':
      if (e.text === 'Updated direction') return 'Direction updated'
      break
    case 'message': {
      const m = e.ref && p.messages.find((m) => m.id === e.ref)
      if (m && m.to === e.worker && m.receivedAt === e.at && (m.state === 'received' || m.state === 'acted'))
        return m.kind === 'handoff' ? 'Handoff received' : 'Message received'
    }
  }
}

export function recentEvents(p: Project, worker: string) {
  return p.events
    .filter(
      (e) =>
        e.worker === worker &&
        Number.isSafeInteger(e.at) &&
        e.at > 0 &&
        Number.isFinite(new Date(e.at).valueOf()),
    )
    .sort((a, b) => b.at - a.at)
    .flatMap((e) => {
      const label = observation(p, e)
      return label ? [{ label, at: e.at, kind: e.kind }] : []
    })
    .slice(0, 5)
}
