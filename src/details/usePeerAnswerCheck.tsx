import { useState, useSyncExternalStore } from 'react'
import type { Issue, Message } from '../types'
import { messagePairs } from '../../server/message-pairs.mjs'
import { unique } from '../records'
import { peerQuestion } from '../work/peerQuestion'
import { usePanel } from './context'

type Peer = NonNullable<ReturnType<typeof peerQuestion>>

// Keep the guard across panel changes, including switching from Inbox to
// the receipt. Only opaque review versions live here, never the answer.
type Status = 'unconfirmed' | 'saved'
// Never evict a request that's still running when trimming old receipts.
const inFlight = new Set<string>()
const unresolved = new Map<string, Status>()
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
function mark(key: string, status?: Status) {
  // A stale form can finish later than a successful save in another panel.
  if (status === 'unconfirmed' && unresolved.get(key) === 'saved') return
  unresolved.delete(key)
  if (status) unresolved.set(key, status)
  if (unresolved.size > 64) unresolved.delete(unresolved.keys().next().value!)
  listeners.forEach((listener) => listener())
}

// The open editor is replaced by a receipt when an answer arrives over
// the stream. A differing edit can be copied only in the same open panel.
export type LocalAnswer = { key: string; text: string }
export function answerIdentity(project: string, i: Issue, m: Message) {
  return JSON.stringify([
    project,
    i.id,
    i.at,
    m.id,
    m.at,
    m.attempt,
    m.receivedAt,
    m.from,
    m.to,
    m.task,
    m.text,
  ])
}

// Only the open question has an answerVersion. After a lost response, read
// the recorded exchange without claiming which tab supplied its answer.
export function usePeerAnswerCheck(peer?: Peer | null, recorded?: () => void) {
  const { p, refreshSnapshot, busy } = usePanel()
  const version = peer?.issue.answerVersion
  const key = version && peer ? JSON.stringify([p.id, peer.issue.id, version]) : undefined
  const [checking, setChecking] = useState(false)
  const [notice, setNotice] = useState('')
  const status = useSyncExternalStore(subscribe, () =>
    key && inFlight.has(key) ? 'pending' : key ? unresolved.get(key) : undefined,
  )
  const pending = status === 'pending'
  const confirmed = status === 'saved'
  const guarding = !!status

  // Claim the version synchronously, even if a second form hasn't rerendered yet.
  function begin() {
    if (!key) return true
    if (inFlight.has(key) || unresolved.has(key)) return false
    inFlight.add(key)
    setNotice('')
    listeners.forEach((listener) => listener())
    return true
  }

  function settled(ok?: boolean) {
    if (!key || !inFlight.delete(key)) return
    mark(key, !refreshSnapshot || ok === undefined ? undefined : ok ? 'saved' : 'unconfirmed')
  }

  async function check(form: HTMLFormElement) {
    if (!refreshSnapshot || !peer || !key || !guarding || pending || checking) return
    setChecking(true)
    const { message, issue } = peer
    let resolved = false
    const receiptOnly = confirmed && !form.querySelector('textarea')
    let warning = receiptOnly
      ? 'Couldn’t refresh the receipt. Check again.'
      : 'Couldn’t refresh. Your draft is still here.'
    const accepted = await refreshSnapshot((snapshot) => {
      if (!form.isConnected || form.closest('[inert]')) return false
      const project = unique(snapshot.projects, p.id)
      if (!project || project.demo || project.storageHold || project.activityStale) return false
      const saved = unique(project.issues, issue.id)
      const q = unique(project.messages, message.id)
      warning = receiptOnly
        ? 'The question changed. Reload to see the latest receipt.'
        : 'The question changed. Copy your draft before reloading.'
      if (
        !saved ||
        saved.kind !== 'question' ||
        !('peerQuestion' in saved && saved.peerQuestion === true) ||
        saved.message !== message.id ||
        !q ||
        answerIdentity(project.id, saved, q) !== answerIdentity(p.id, issue, message)
      )
        return false
      if (!saved.closed) {
        // A successful POST takes precedence over an older open snapshot.
        // Never restore Submit for a revision that was already answered.
        if (unresolved.get(key) === 'saved') {
          warning = 'The latest receipt is not available yet. Check again.'
          return false
        }
        if (
          project.messages.some((m) => m.replyTo === q.id) ||
          peerQuestion(project, saved)?.issue.answerVersion !== version
        )
          return false
        warning = 'Couldn’t verify the latest snapshot. Check again.'
        return true
      }
      const reply = messagePairs(project)(q)?.reply
      if (
        !reply ||
        reply.resume !== message.task ||
        reply.text !== saved.closed ||
        reply.text !== q.result ||
        saved.worker !== q.from ||
        saved.task !== q.task
      )
        return false
      // A newer edit or a competing answer must not erase this editor.
      const draft = form.querySelector('textarea')?.value
      if ((!confirmed && draft === undefined) || (draft && draft.trim() !== reply.text)) {
        warning =
          'The saved answer differs from this draft. Copy and clear your draft, then check again to view it.'
        return false
      }
      resolved = true
      warning = 'Couldn’t verify the latest snapshot. Check again.'
      return true
    })
    setChecking(false)
    if (!accepted) return setNotice(warning)
    mark(key)
    if (resolved) recorded?.()
  }

  const progress = pending && (
    <span className="rd-muted" role="status">
      Sending answer…
    </span>
  )
  const control = guarding && !pending && (
    <div className="rd-stack rd-tight" role="status">
      <span className="rd-muted">
        {confirmed && 'Answer saved. '}
        {notice ||
          (confirmed
            ? 'Check the receipt to see delivery.'
            : 'Answer unconfirmed. Check the saved response before sending again.')}
      </span>
      <button
        className="rd-btn"
        type="button"
        disabled={checking || busy}
        onClick={(e) => {
          if (e.currentTarget.form) void check(e.currentTarget.form)
        }}
      >
        Check saved answer
      </button>
    </div>
  )
  return { begin, settled, pending, progress, control, guarding, confirmed }
}
