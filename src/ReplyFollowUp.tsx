import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Reply, X } from 'lucide-react'
import { answerSources, answerStatus } from './details/peerAnswerSource'
import { agentLabel } from './agentLabel'
import { unique } from './records'
import { displayKey } from './preferences'
import type { DetailProps, Project } from './types'
import type { Go } from './Work'
import './reply-follow-up.css'

type Target = {
  project: string
  cwd: string
  issue: string
  at: number
  question: string
  task?: string
  reply: string
  mode: 'reply' | 'decision'
}

// The answer editor can retire on a stream update before the POST returns.
// Follow its panel, not the lifetime of the editor or the currently selected project.
export function useReplyFollowUp(frame?: string) {
  const [target, setTarget] = useState<Target>()
  const active = useRef(frame)
  useLayoutEffect(() => {
    active.current = frame
  }, [frame])
  function forProject(p: Project): DetailProps['peerAnswered'] {
    const cwd = p.cwd
    if (!frame || p.demo || !cwd) return
    return (issue, reply, mode) => {
      if (frame !== active.current || !issue.message || !reply) return
      setTarget({
        project: p.id,
        cwd,
        issue: issue.id,
        at: issue.at,
        question: issue.message,
        task: issue.task,
        reply,
        mode,
      })
    }
  }
  return { target, forProject, clear: () => setTarget(undefined) }
}

function verified(p: Project | undefined, target: Target) {
  if (!p || p.cwd !== target.cwd || p.demo || p.activityStale || p.storageHold) return
  const issue = unique(p.issues, target.issue)
  if (
    issue?.at !== target.at ||
    issue.message !== target.question ||
    issue.task !== target.task ||
    issue.peerReply?.id !== target.reply
  )
    return
  const { proof, outcome } = answerSources(p).peer(issue)
  if (outcome !== (target.mode === 'reply' ? 'reply' : 'shared') || proof?.reply?.id !== target.reply) return
  return proof
}

type Props = {
  active: boolean
  target: Target
  projects: Project[]
  tags: Map<string, string>
  go: Go
  clear: () => void
}

export function ReplyFollowUp({ active, target, projects, tags, go, clear }: Props) {
  const p = unique(projects, target.project)
  const proof = useMemo(() => verified(p, target), [p, target])
  const view = useRef<HTMLButtonElement>(null)
  const available = active && !!proof?.reply
  // Evidence may arrive after focus has moved elsewhere. Only follow a
  // deliberate shortcut, through the same opener that Escape returns to.
  useLayoutEffect(() => {
    if (!available) return
    function onKey(e: KeyboardEvent) {
      if (
        !e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        e.code !== 'KeyJ' ||
        e.repeat ||
        e.defaultPrevented ||
        e.isComposing ||
        (e.target instanceof Element &&
          e.target.closest('input, textarea, select, [contenteditable], [role="textbox"]'))
      )
        return
      e.preventDefault()
      view.current?.focus()
      view.current?.click()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [available])
  if (!p || !proof?.reply) return null
  const { asker, reply, task } = proof
  const tag = tags.get(p.id)
  const name = agentLabel(p.workers, asker)
  return (
    <section className="reply-follow" aria-label="Last peer reply">
      <div role="status">
        <Reply size={16} aria-hidden />
        <strong>Reply · {answerStatus(p, reply)}</strong>
        <span className="reply-project">
          <bdi title={p.name}>{p.name}</bdi>
          {tag && <bdi className="reply-project-tag">· {tag}</bdi>}
        </span>
        <bdi className="reply-recipient" title={name}>
          → {name}
        </bdi>
      </div>
      <button
        ref={view}
        type="button"
        className="link"
        aria-keyshortcuts="Alt+J"
        onClick={() => go({ kind: 'message', id: reply.id }, p)}
      >
        View reply <kbd aria-hidden="true">{displayKey('alt+j')}</kbd>
      </button>
      {task && (
        <button
          type="button"
          className="link"
          title={task.title}
          onClick={() => go({ kind: 'task', id: task.id }, p)}
        >
          Open task
        </button>
      )}
      <button type="button" className="icon-btn" aria-label="Dismiss reply shortcut" onClick={clear}>
        <X size={15} />
      </button>
    </section>
  )
}
