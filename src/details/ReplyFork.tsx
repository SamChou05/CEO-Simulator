import { useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { GitFork } from 'lucide-react'
import { replyDigest } from '../digest'
import type { Panel, Project, Worker } from '../types'
import { usePanel } from './context'
import { date } from './format'
import { replyIndex } from './replyIndex'

type Selection = NonNullable<Panel['replyFork']>
type Point = NonNullable<Worker['forkPoint']>

export function hasForkSource(p: Project, w: Worker): w is Worker & { codex: string } {
  return (
    !p.demo &&
    !w.archived &&
    !!w.id &&
    w.modules?.sandbox !== 'no-checkout' &&
    !!(w.cwd || p.cwd) &&
    !!w.codex?.trim() &&
    p.workers.filter((other) => other.id === w.id || other.codex === w.codex).length === 1
  )
}

export function replyForkPanel(p: Project, w: Worker & { codex: string }, row: Worker['chat'][number]) {
  return {
    kind: 'worker',
    worker: w.id,
    replyFork: {
      project: p.id,
      worker: w.id,
      codex: w.codex,
      name: w.name,
      cwd: w.cwd || p.cwd || '',
      branch: w.branch || p.branch,
      item: row.id,
      text: row.text,
      at: row.at,
    },
  } satisfies Panel
}

// A late hash must never authorize a different snapshot's text.
export function useReplyDigest(text?: string) {
  const [proof, setProof] = useState<{ text: string; digest: string }>()
  useEffect(() => {
    if (!text) return
    let current = true
    replyDigest(text)
      .catch(() => '')
      .then((digest) => {
        if (current) setProof({ text, digest })
      })
    return () => {
      current = false
    }
  }, [text])
  return proof?.text === text ? proof?.digest : undefined
}

export function sameReply(a: Selection, b: Selection) {
  return (
    a.project === b.project &&
    a.worker === b.worker &&
    a.codex === b.codex &&
    a.name === b.name &&
    a.cwd === b.cwd &&
    a.branch === b.branch &&
    a.item === b.item &&
    a.text === b.text &&
    a.at === b.at
  )
}

function currentReply(p: Project, source: Worker | undefined, selected: Selection) {
  if (!source || !hasForkSource(p, source) || source.run) return false
  const row = source.chat.find((entry) => entry.id === selected.item)
  return (
    row &&
    replyIndex(p, source).replies.has(row.id) &&
    sameReply(selected, replyForkPanel(p, source, row).replyFork)
  )
}

export function useReplyFork(source?: Worker) {
  const { panel, p, foreground, snapshot } = usePanel()
  const [selection] = useState(panel.replyFork)
  const digest = useReplyDigest(selection?.text)
  const [stale, setStale] = useState(false)
  const changed = useMemo(
    () =>
      !!selection &&
      (!panel.replyFork || !sameReply(selection, panel.replyFork) || !currentReply(p, source, selection)),
    [selection, panel.replyFork, p, source],
  )
  useLayoutEffect(() => {
    if (changed) setStale(true)
  }, [changed])
  const warning =
    stale || changed
      ? 'Source changed or unavailable. Go back and select the reply again when the thread is idle.'
      : digest === ''
        ? 'Could not verify this reply.'
        : snapshot && (!snapshot.online || snapshot.signedIn === false)
          ? 'Reconnect to Codex to fork this reply.'
          : undefined
  const point =
    selection && digest && !warning && foreground !== false ? { item: selection.item, digest } : undefined
  return { selection, point, warning }
}

export function ReplyBoundary({ selection }: { selection: Selection }) {
  return (
    <div className="rd-box">
      <div className="rd-inline rd-wrap rd-space">
        <strong>Reply from {selection.name}</strong>
        <span className="rd-muted">{date(selection.at)}</span>
      </div>
      <div
        className="rd-md"
        tabIndex={0}
        role="region"
        aria-label="Selected reply"
        style={{ maxHeight: '4lh', overflow: 'auto' }}
      >
        <blockquote className="rd-copy">{selection.text}</blockquote>
      </div>
      <div>
        Copies the conversation through this reply. Later turns are excluded. Both agents share the current
        files in this checkout. Tasks stay separate. No turn starts.
      </div>
    </div>
  )
}

// The recorded time is the turn's completion. Chat timestamps may be turn starts.
// Only the original worker, item and full digest identify the reply here.
function useOriginWarning(point?: Point, text?: string) {
  const digest = useReplyDigest(text)
  if (!point) return
  if (!text || !point.turn || !point.digest || !Number.isFinite(point.at)) return 'Source reply unavailable'
  if (digest === undefined) return 'Checking source reply…'
  if (!digest) return 'Source reply unavailable'
  if (digest !== point.digest) return 'Source reply changed'
}

export function ForkHistory({ worker, point }: { worker: Worker; point: Point }) {
  const { p, open } = usePanel()
  const source = p.workers.find((w) => w.id === point.worker)
  const original = source && source.id !== worker.id && hasForkSource(p, source) ? source : undefined
  const text = useMemo(
    () => original && replyIndex(p, original).replies.get(point.item),
    [p, original, point.item],
  )
  const warning = useOriginWarning(point, text)
  return (
    <div className="rd-inline rd-strip rd-muted">
      <GitFork size={14} />
      <span className="rd-ellipsis rd-fill" title={point.worker + ' · ' + point.turn}>
        Forked from {original?.name || 'another thread'}
        {Number.isFinite(point.at) && ' · ' + date(point.at)}
      </span>
      {warning ? (
        <span role="status">{warning}</span>
      ) : (
        <button
          className="rd-link"
          onClick={() => open({ kind: 'thread', id: point.worker, source: point.item, forkOrigin: point })}
        >
          View source reply
        </button>
      )}
    </div>
  )
}

export function useForkOrigin(w: Worker, replies: Map<string, string>) {
  const { p, panel } = usePanel()
  const point = panel.forkOrigin
  const text =
    point && point.worker === w.id && point.item === panel.source && hasForkSource(p, w)
      ? replies.get(point.item)
      : undefined
  const warning = useOriginWarning(point, text)
  return { sourceItem: warning ? undefined : panel.source, warning }
}
