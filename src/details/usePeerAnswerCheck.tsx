import { useState, useSyncExternalStore } from 'react'
import type { Issue, Message } from '../types'
import { messagePairs } from '../../server/message-pairs.mjs'
import { unique } from '../records'
import { peerQuestion } from '../work/peerQuestion'
import { usePanel } from './context'

type Peer = NonNullable<ReturnType<typeof peerQuestion>>

// Keep the guard across panel changes, including switching from Inbox to
// the receipt. Only opaque review versions live here, never the answer.
const unresolved = new Set<string>()
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
function mark(key: string, pending: boolean) {
  unresolved.delete(key)
  if (pending) unresolved.add(key)
  if (unresolved.size > 64) unresolved.delete(unresolved.values().next().value!)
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
  const uncertain = useSyncExternalStore(subscribe, () => !!key && unresolved.has(key))

  function unconfirmed() {
    if (!key || !refreshSnapshot) return
    setNotice('')
    mark(key, true)
  }

  async function check(form: HTMLFormElement) {
    if (!refreshSnapshot || !peer || !key || !uncertain || checking) return
    setChecking(true)
    const { message, issue } = peer
    let resolved = false
    let warning = 'Couldn’t refresh. Your draft is still here.'
    const accepted = await refreshSnapshot((snapshot) => {
      if (!form.isConnected || form.closest('[inert]')) return false
      const project = unique(snapshot.projects, p.id)
      if (!project || project.demo || project.storageHold || project.activityStale) return false
      const saved = unique(project.issues, issue.id)
      const q = unique(project.messages, message.id)
      warning = 'The question changed. Copy your draft before reloading.'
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
      if (draft === undefined || (draft && draft.trim() !== reply.text)) {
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
    mark(key, false)
    if (resolved) recorded?.()
  }

  const control = uncertain && (
    <div className="rd-stack rd-tight" role="status">
      <span className="rd-muted">
        {notice || 'Answer unconfirmed. Check the saved response before sending again.'}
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
  return { control, unconfirmed, uncertain }
}
