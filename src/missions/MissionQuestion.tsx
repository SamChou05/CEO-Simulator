import { useId, useMemo, useRef, useState } from 'react'
import { agentLabels } from '../agentLabel'
import { uniqueById } from '../records'
import { questionAccount } from '../messageWait'
import { useMissionQuestionDraft } from './useMissionQuestionDraft'
import type { DetailProps } from '../types'
import type { Stage } from './Flow'

type Props = Pick<DetailProps, 'p' | 'open' | 'act' | 'snapshot'> & {
  run: string
  stages: Stage[]
  available: (id: string) => boolean
}

export default function MissionQuestion({ p, run, stages, available, act, open, snapshot }: Props) {
  const warningId = useId()
  const draft = useMissionQuestionDraft(p.id, run, stages.length === 1 ? stages[0] : undefined)
  const { stage, owner, to: recipient, expectedOwner, text } = draft.fields
  const [busy, pending] = useState(false)
  const [error, fail] = useState('')
  const [receipt, sent] = useState('')
  const sending = useRef(false)
  const names = useMemo(() => agentLabels(p.workers), [p.workers])
  const workers = uniqueById(p.workers).filter((w) => !w.archived && w.missionVersion)
  const to = workers.find((w) => w.id === recipient && w.missionVersion === expectedOwner)
  const current = stages.find((s) => s.id === stage && s.owner?.id === owner && available(s.id))
  const wait = useMemo(
    () => to && current && !draft.changed && questionAccount(p, to, snapshot),
    [p, to, current, snapshot, draft.changed],
  )
  const ready = to && current && text.trim() && !p.activityStale && !draft.changed
  const conflict = 'The draft changed in another tab. Review it before sending.'
  function edit(patch: Parameters<typeof draft.update>[0]) {
    if (draft.update(patch)) {
      fail('')
      sent('')
    } else fail(conflict)
  }

  async function send() {
    if (!ready || !to || sending.current) return
    const key = draft.requestKey()
    if (!key) return fail(conflict)
    const data = {
      key,
      kind: 'missionQuestion',
      mission: run,
      stage,
      to: to.id,
      expectedOwner: to.missionVersion,
      text: text.trim(),
    }
    sending.current = true
    pending(true)
    fail('')
    sent('')
    try {
      const id = await act('message', data)
      if (id !== key) throw Error('Receipt unconfirmed. Retry the same question to check delivery.')
      draft.clear()
      sent(id)
    } catch (error) {
      fail(
        error instanceof Error
          ? error.message
          : 'Send unconfirmed. Retry the same question to check its receipt.',
      )
    } finally {
      sending.current = false
      pending(false)
    }
  }

  if (draft.unreadable)
    return (
      <div className="ms-ask">
        <span role="alert">This saved question is unreadable or belongs to another mission.</span>
        <button type="button" className="ms-link" onClick={draft.clear}>
          Discard unreadable draft
        </button>
      </div>
    )

  return (
    <details className="ms-ask">
      <summary>Ask an agent</summary>
      <div>
        {draft.changed && (
          <span role="alert">
            {conflict}
            <button
              type="button"
              className="ms-link"
              onClick={() => {
                draft.review()
                fail('')
              }}
            >
              Use this draft
            </button>
          </span>
        )}
        <label>
          Stage
          <select
            value={current?.id ?? ''}
            disabled={busy}
            onChange={(e) => {
              const s = stages.find((s) => s.id === e.target.value)
              edit({ stage: s?.id ?? '', owner: s?.owner?.id ?? '' })
            }}
          >
            <option value="">Choose a stage</option>
            {stages.map((s, i) => (
              <option key={i} value={s.id} disabled={!available(s.id)}>
                {i + 1} · {s.owner && (names.get(s.owner.id) ?? s.owner.name) + ' · '}
                {s.title}
              </option>
            ))}
          </select>
        </label>
        {stage && !current && (
          <span role="alert">Stage unavailable or reassigned. Select a stage again.</span>
        )}
        <label>
          Recipient
          <select
            value={to?.id ?? ''}
            disabled={busy}
            onChange={(e) => {
              const w = workers.find((w) => w.id === e.target.value)
              edit({ to: w?.id ?? '', expectedOwner: w?.missionVersion ?? '' })
            }}
          >
            <option value="">Choose an agent</option>
            {workers.map((w) => (
              <option key={w.id} value={w.id}>
                @{names.get(w.id) ?? w.name} · {w.role}
              </option>
            ))}
          </select>
        </label>
        {recipient && !to && <span role="alert">Recipient changed. Select an agent again.</span>}
        {to && (
          <span className="ms-muted">
            <bdi>@{to.name}</bdi> · <bdi>{to.id}</bdi>
            {!p.activityStale && (p.paused ? ' · Project paused' : to.queuePaused && ' · Queue paused')}
          </span>
        )}
        <label>
          Question
          <textarea
            disabled={busy}
            value={text}
            maxLength={4000}
            rows={2}
            onChange={(e) => edit({ text: e.target.value })}
          />
        </label>
        {draft.temporary ? (
          <span className="ms-warning" role="status">
            Storage unavailable. This draft and its retry key last only until reload.
          </span>
        ) : (
          <span className="ms-muted">Unsent questions are saved in this browser.</span>
        )}
        <span className="ms-muted">
          Your question queues a separate turn against this stage’s budget. Stage results stay out of the
          message. Approvals stay in Inbox.
        </span>
        {to && wait && (
          <div role="status">
            <span id={warningId} className="ms-warning">
              <strong>{wait.label}</strong>
              {wait.name && (
                <>
                  {' '}
                  · <bdi>{wait.name}</bdi>
                </>
              )}
              . Delivery to <bdi>@{names.get(to.id) ?? to.name}</bdi> will wait
              {wait.changed ? ' for the original sign-in' : ''}.
            </span>{' '}
            <button
              type="button"
              className="ms-link"
              key={JSON.stringify([to.id, to.accountId, expectedOwner, wait.label, wait.link.panel])}
              onClick={() => open(wait.link.panel)}
            >
              {wait.link.label}
            </button>
          </div>
        )}
        <button
          type="button"
          className="btn primary"
          disabled={busy || !ready}
          onClick={send}
          aria-describedby={wait ? warningId : undefined}
        >
          {busy ? 'Sending…' : 'Send question'}
        </button>
        {error && (
          <span className="ms-warning" role="alert">
            {error}
          </span>
        )}
        {receipt && (
          <span role="status">
            <button type="button" className="ms-link" onClick={() => open({ kind: 'message', id: receipt })}>
              Open last question receipt
            </button>
          </span>
        )}
      </div>
    </details>
  )
}
