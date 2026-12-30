import { blockedPaneText } from '../../server/pane-sharing.mjs'
import type { Kind } from './model'

// The host supplies only the fields displayed in its row. Never scrape a
// pane's textContent, which might include notes, file paths or draft fields.
const views = {
  app: ['visible records', '.app-pane-records button.lk-item'],
  coding: ['visible tasks', '.coding-tasks article > button'],
  dashboard: ['dashboard counts', '.pane-tool-summary dl > div'],
} as const

export function toolLabel(kind?: Kind) {
  return kind && Object.hasOwn(views, kind) ? views[kind as keyof typeof views][0] : undefined
}

function read(tab: string, kind: Kind) {
  if (!toolLabel(kind)) return
  const host = document.querySelector('[data-tool-slot="' + tab + '"]')
  if (!host || host.querySelector('[role=alert],[data-pane-offline]')) return
  const [title, selector] = views[kind as keyof typeof views]
  const rows = [...host.querySelectorAll<HTMLElement>(selector + '[data-pane-source]')].filter(
    (row) => row.getClientRects().length,
  )
  if (!rows.length) return
  const lines = rows.map((row) => row.dataset.paneSource!)
  const text = lines.join('\n')
  if (text.length > 47000 || blockedPaneText(text)) return
  const identity = JSON.stringify([
    host.querySelector<HTMLElement>('[data-pane-owner]')?.dataset.paneOwner,
    rows.map((row) => row.dataset.recordId),
    lines,
  ])
  return { rows, lines, text, identity, title }
}

export type Snapshot = { kind: Kind; identity: string; title: string; text: string; revision: number }
export function captureTool(tab: string, kind: Kind): Snapshot | undefined {
  const value = read(tab, kind)
  if (!value) return
  const { identity, title, text } = value
  return { kind, identity, title, text, revision: Date.now() }
}

export function currentTools(snapshots: Map<string, Snapshot>) {
  for (const [tab, snapshot] of snapshots)
    if (read(tab, snapshot.kind)?.identity !== snapshot.identity) return false
  return true
}

export function revealTool(tab: string, snapshot: Snapshot, start: number, end: number) {
  const value = read(tab, snapshot.kind)
  if (!value || value.identity !== snapshot.identity) return false
  let offset = 0
  const matches = value.rows.filter((_, i) => {
    const begin = offset
    offset += value.lines[i].length + 1
    return begin < end && offset - 1 > start
  })
  if (!matches.length) return false
  matches[0].focus({ preventScroll: true })
  matches[0].scrollIntoView({ block: 'center' })
  for (const row of matches)
    row.animate?.([{ backgroundColor: 'rgba(230,175,47,.4)' }, { backgroundColor: 'transparent' }], 1500)
  return true
}
