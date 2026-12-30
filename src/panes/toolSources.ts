import { blockedPaneText } from '../../server/pane-sharing.mjs'
import type { Kind } from './model'

// The host supplies only the fields displayed in its row. Never scrape a
// pane's textContent, which might include notes, file paths or draft fields.
const views = {
  connected: ['app result', 'pre.mcp-result'],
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
  const receipt = kind === 'connected' ? rows[0].dataset.paneOwner : undefined
  if (kind === 'connected' && (!receipt || rows.length !== 1)) return
  return { rows, lines, text, identity, title, receipt }
}

export type Snapshot = {
  receipt?: string
  kind: Kind
  identity: string
  title: string
  text: string
  revision: number
}
// Snapshot revisions live only for this window. Short sequential IDs
// keep citations easy to copy. Identity and receipts enforce freshness.
let nextRevision = 1
export function captureTool(tab: string, kind: Kind): Snapshot | undefined {
  const value = read(tab, kind)
  if (!value) return
  const { identity, title, text } = value
  return { kind, identity, title, text, receipt: value.receipt, revision: nextRevision++ }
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
  if (snapshot.kind === 'connected') {
    const node = matches[0].firstChild
    const scroller = matches[0].closest<HTMLElement>('.mcp-connected')
    if (!node || node.nodeType !== Node.TEXT_NODE || node.textContent !== snapshot.text || !scroller)
      return false
    const range = new Range()
    range.setStart(node, start)
    range.setEnd(node, end)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    scroller.scrollTop +=
      range.getBoundingClientRect().top - scroller.getBoundingClientRect().top - scroller.clientHeight / 2
    return true
  }
  for (const row of matches)
    row.animate?.([{ backgroundColor: 'rgba(230,175,47,.4)' }, { backgroundColor: 'transparent' }], 1500)
  return true
}
