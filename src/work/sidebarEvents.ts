import type { Log } from '../types'

// Newest first. Only fold adjacent, confirmed start/finish pairs. A missing
// start, error, handoff or change of owner should always get its own row.
function paired(events: Log[], index: number) {
  const end = events[index]
  const start = events[index + 1]
  return (
    end?.kind === 'command' &&
    end.text === 'Command finished' &&
    end.worker &&
    end.ref &&
    start?.kind === 'command' &&
    start.text === 'Running command' &&
    start.worker === end.worker &&
    start.ref === end.ref &&
    start.at <= end.at
  )
}

export function sidebarEvents(events: Log[]) {
  const rows: Log[] = []
  for (let i = 0; i < events.length && rows.length < 24;) {
    const latest = events[i]
    if (!paired(events, i)) {
      rows.push(latest)
      i++
      continue
    }
    const first = i
    i += 2
    while (
      paired(events, i) &&
      events[i].worker === latest.worker &&
      events[i].at <= latest.at &&
      latest.at - events[i].at < 60_000
    )
      i += 2
    const count = (i - first) / 2
    // Keep the newest real event's ID and destination. Thread activity
    // and the full log still contain every individual command and output.
    rows.push(count === 1 ? latest : { ...latest, text: count + ' commands finished' })
  }
  return rows
}

// Remove a shell wrapper only from the compact one-line preview. This is
// display text, never a reconstructed command for execution.
export function commandPreview(detail: string) {
  const line = detail.split('\n', 1)[0]
  const command = line.match(/^(?:\/[^\s]*\/)?(?:ba|z)?sh -l?c (["'])(.+)\1$/)
  return command?.[2] || line
}
