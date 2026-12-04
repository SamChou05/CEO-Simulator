import { useId, useState } from 'react'
import { ArrowLeft, ChevronRight, CircleHelp, Reply } from 'lucide-react'
import { identifier, timestamp } from '../../server/attempt-evidence.mjs'
import { automaticUpdate } from '../../server/completion-address.mjs'
import type { MessageLinks } from '../messageExchange'
import { label } from '../model'
import { developerSenders } from '../peerLabels'
import type { Message, Project } from '../types'
import { usePanel } from './context'
import { Rich } from './Panel'
import './receipt-pair.css'

// messageLinks has verified the unique messages, reversed endpoints,
// question result and resume target. A stale or damaged snapshot must not
// disclose the other receipt or provide a shortcut into it.
export function receiptPair(p: Project, m: Message, links: MessageLinks, projects?: Project[]) {
  const { question, reply } = links
  if (
    !question ||
    !reply ||
    (m !== question && m !== reply) ||
    p.activityStale ||
    p.storageHold ||
    !identifier(p.id) ||
    (projects && projects.filter((row) => row.id === p.id).length !== 1) ||
    !['sent', 'received', 'acted'].includes(reply.state)
  )
    return
  for (const row of [question, reply]) {
    if (
      ![row.id, row.from, row.to].every(identifier) ||
      !timestamp(row.at) ||
      typeof row.text !== 'string' ||
      !row.text.trim() ||
      row.noteSource ||
      row.updateId ||
      row.missionQuestion ||
      row.withdrawnAt != null ||
      row.defer ||
      automaticUpdate(row)
    )
      return
  }
  return { question, reply }
}

function excerpt(text: string) {
  const line = text.replace(/\s+/gu, ' ').trim()
  const prefix = line.match(/^.{0,132}/u)?.[0] ?? ''
  if (prefix === line) return line
  const boundary = prefix.lastIndexOf(' ')
  return (boundary >= 90 ? prefix.slice(0, boundary) : prefix) + '…'
}

function Part({ message, current, heading }: { message: Message; current: boolean; heading: string }) {
  const [expanded, expand] = useState(false)
  const content = useId()
  const { text, kind } = message
  const long = text.length > 180 || text.split('\n', 5).length > 4
  const part = kind === 'question' ? 'question' : 'answer'
  const Icon = kind === 'question' ? CircleHelp : Reply
  const action = expanded ? 'Collapse' : 'Read full'
  return (
    <div className="receipt-pair-part" aria-current={current}>
      <div className="receipt-pair-author">
        <Icon size={14} aria-hidden />
        <bdi>{heading}</bdi>
        {long && (
          <button
            type="button"
            className="rd-link"
            aria-label={action + ' ' + part}
            aria-expanded={expanded}
            aria-controls={content}
            onClick={() => expand(!expanded)}
          >
            {action}
          </button>
        )}
      </div>
      <div id={content}>
        {long && !expanded ? (
          <p>{excerpt(text)}</p>
        ) : current ? (
          <Rich text={text} />
        ) : (
          <div className="rd-copy">{text}</div>
        )}
      </div>
    </div>
  )
}

export function ReceiptPair({
  current,
  pair,
  labels,
}: {
  current: Message
  pair: NonNullable<ReturnType<typeof receiptPair>>
  labels: Project
}) {
  const { p, open, parentPanel, retire } = usePanel()
  const { question, reply } = pair
  const target = current === reply ? question : reply
  // A fresh snapshot must cancel a held click or Space when it replaces
  // either receipt. Ordinary delivery progress preserves focus.
  const key = JSON.stringify([
    p.id,
    !!p.demo,
    question.id,
    question.at,
    question.from,
    question.to,
    reply.id,
    reply.at,
    reply.kind,
  ])
  // Following the reciprocal link should restore the original scroll,
  // focus and draft rather than filling the panel stack with copies.
  const back =
    parentPanel?.kind === 'message' &&
    parentPanel.id === target.id &&
    'project' in parentPanel &&
    parentPanel.project === p.id &&
    retire
  const byUser = developerSenders(p)
  function heading(message: Message) {
    const name = label(labels, message.from)
    const ask = message === question
    if (!byUser(message)) return (ask ? 'Question from ' : 'Answer from ') + name
    if (message === current) return ask ? 'Your question' : 'Your answer'
    return (ask ? 'You asked on behalf of ' : 'You answered on behalf of ') + name
  }
  return (
    <section key={key} className="receipt-pair" aria-label="Question and answer">
      <div className="receipt-pair-heading">
        <strong>{current === question ? 'Question receipt' : 'Reply receipt'}</strong>
        <button
          type="button"
          className="rd-link"
          aria-description={back ? 'Return to the previous receipt' : undefined}
          onClick={() => (back ? back() : open({ kind: 'message', id: target.id }))}
        >
          {back && <ArrowLeft size={13} aria-hidden />}
          {target === question ? 'View original question' : 'View reply'}
          {!back && <ChevronRight size={13} aria-hidden />}
        </button>
      </div>
      {[question, reply].map((m) => (
        <Part key={m.id} message={m} current={current === m} heading={heading(m)} />
      ))}
    </section>
  )
}
