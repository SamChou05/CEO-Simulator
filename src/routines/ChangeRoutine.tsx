import { ArrowRight, ChevronDown, History, SendHorizontal, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { DesignAccount, useDesignAccount } from '../design/DesignAccount'
import { deskRequest, useSession } from '../desks/data'
import type { Account } from '../types'
import './change.css'

import type { Version } from './workbench/model'
const layouts = { columns: 'Side by side', stacked: 'Stacked', 'writing-first': 'Writing first' }
const accents = { default: 'Default', teal: 'Teal', amber: 'Amber', rose: 'Rose', blue: 'Blue' }
type Design = Pick<Version, 'routine' | 'layout' | 'accent'>
type Plan = Design & { sources: number[] }
type Proposal = { plan: Plan; target?: number; base: number }
type Props = {
  space: string
  accounts?: Account[]
  versions: Version[]
  blocked: boolean
  commit: (
    body:
      | { action: 'revise'; plan: Plan; revision: number }
      | { action: 'restore'; target: number; revision: number },
  ) => Promise<void>
  working: boolean
}

function restore(current: Version, older: Version): Proposal {
  const { routine, layout, accent, fieldIds } = older
  return {
    base: current.revision,
    target: older.revision,
    plan: { routine, layout, accent, sources: fieldIds.map((id) => current.fieldIds.indexOf(id)) },
  }
}

export default function ChangeRoutine({ space, accounts, versions, blocked, commit, working }: Props) {
  const current = versions[0]
  const [proposal, propose] = useState<Proposal>()
  const [text, write, temporary] = useSession(
    'relay:reshape:' + space,
    '',
    (v) => typeof v === 'string' && v.length <= 4000,
  )
  const [asking, setAsking] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const [error, fail] = useState('')
  const [messages, log] = useState<string[]>([])
  const [saved, inform] = useState('')
  const selection = useDesignAccount(space, accounts)
  const pending = asking || working
  const plan = proposal?.plan
  const duplicate =
    plan && plan.sources.some((source, i) => source !== -1 && plan.sources.indexOf(source) !== i)
  const retired = current.routine.fields.filter((_, i) => !plan?.sources.includes(i))
  useEffect(() => () => controller.current?.abort(), [])
  function discard() {
    propose(undefined)
    log([])
    fail('')
    inform('')
  }
  async function ask() {
    if (controller.current || pending || !text.trim() || proposal?.target || duplicate) return
    const job = new AbortController()
    controller.current = job
    setAsking(true)
    fail('')
    inform('')
    try {
      const { result } = await deskRequest(
        '/routine-assist',
        {
          mode: 'revise',
          prompt: text,
          account: selection.account,
          base: current.routine,
          layout: current.layout,
          accent: current.accent,
          previous: plan,
        },
        job.signal,
      )
      if (job.signal.aborted) return
      if (!result?.routine?.fields || !Array.isArray(result.sources))
        throw Error('No usable setup returned. Please try again.')
      propose({ plan: result, base: current.revision })
      log((previous) => [...previous.slice(-3), text])
      write('')
    } catch (e) {
      if (!job.signal.aborted) fail(e instanceof Error ? e.message : 'Could not suggest changes.')
    } finally {
      controller.current = null
      setAsking(false)
    }
  }
  async function apply() {
    if (!proposal || pending || blocked || duplicate) return
    const { target, base, plan } = proposal
    fail('')
    try {
      await commit(
        target ? { action: 'restore', revision: base, target } : { action: 'revise', revision: base, plan },
      )
      discard()
      inform(
        target
          ? 'Previous setup restored. Your entries are still here.'
          : 'Workspace updated. Previous setups are available below.',
      )
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Could not confirm this change. Reload to check.')
    }
  }
  return (
    <section className="change-routine" aria-label="Change routine">
      {messages.length > 0 && (
        <ol>
          {messages.map((message, i) => (
            <li key={i}>{message}</li>
          ))}
        </ol>
      )}
      {proposal && plan && (
        <div className="change-review">
          <h3>{proposal.target ? 'Restore version ' + proposal.target : 'Review changes'}</h3>
          <p>
            {current.routine.name !== plan.routine.name && <>{current.routine.name} → </>}
            <strong>{plan.routine.name}</strong> · {layouts[plan.layout]} · {accents[plan.accent]}
          </p>
          <p>{plan.routine.instructions}</p>
          <strong>Where your inputs go</strong>
          {plan.routine.fields.map((field, i) => (
            <div className="change-source" key={i}>
              {proposal.target ? (
                <span>{current.routine.fields[plan.sources[i]] ?? 'Earlier field'}</span>
              ) : (
                <select
                  aria-label={'Source for ' + field}
                  value={plan.sources[i]}
                  disabled={pending}
                  onChange={(e) =>
                    propose({
                      ...proposal,
                      plan: {
                        ...plan,
                        sources: plan.sources.map((s, j) => (i === j ? Number(e.target.value) : s)),
                      },
                    })
                  }
                >
                  <option value={-1}>New, empty field</option>
                  {current.routine.fields.map((f, j) => (
                    <option key={j} value={j}>
                      {f}
                    </option>
                  ))}
                </select>
              )}
              <ArrowRight size={14} />
              <span>{field}</span>
            </div>
          ))}
          {duplicate && <p role="alert">Use each existing field only once.</p>}
          {retired.length > 0 && (
            <p>
              <strong>Leaving the form</strong> · {retired.join(', ')}. Previous answers stay in history.
              Draft values remain available separately.
            </p>
          )}
          <p>Check the field matches before applying. Saved entries keep their original labels and text.</p>
          <div className="change-actions">
            <button className="btn" disabled={pending} onClick={discard}>
              Discard changes
            </button>
            <button
              className="btn primary"
              disabled={pending || blocked || duplicate || !!text.trim()}
              onClick={apply}
            >
              {working ? 'Saving…' : proposal.target ? 'Restore setup' : 'Apply changes'}
            </button>
          </div>
          {text.trim() && <p>Send or clear your follow-up before applying.</p>}
          {blocked && <p>Finish any pending save or draft review first.</p>}
        </div>
      )}
      {!proposal?.target && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void ask()
          }}
        >
          <textarea
            aria-label="Tell Relay what to change"
            rows={3}
            maxLength={4000}
            value={text}
            readOnly={pending}
            placeholder={
              plan
                ? 'Refine this proposal…'
                : 'Move next steps to the top, add a budget field and use a teal layout with the draft first…'
            }
            onChange={(e) => write(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void ask()
              }
            }}
          />
          <div className="change-actions">
            <small>
              Codex gets your request, the current setup and any proposal. Entries and draft values stay
              local.
            </small>
            <DesignAccount selection={selection} disabled={pending} />
            {asking ? (
              <button className="btn" type="button" onClick={() => controller.current?.abort()}>
                <X size={14} />
                Stop
              </button>
            ) : (
              <button className="btn primary" disabled={pending || !text.trim() || duplicate}>
                <SendHorizontal size={15} />
                {plan ? 'Refine proposal' : 'Suggest changes'}
              </button>
            )}
          </div>
        </form>
      )}
      {temporary && <p role="alert">Your request is temporary in this tab.</p>}
      {error && (
        <p className="desk-error" role="alert">
          {error}
        </p>
      )}
      {saved && <p role="status">{saved}</p>}
      {versions.length > 1 && (
        <details className="change-versions">
          <summary>
            <History size={15} /> Setup history · {versions.length} versions <ChevronDown size={14} />
          </summary>
          {versions.map((v, i) => (
            <div key={v.revision}>
              <span>
                v{v.revision} · {v.routine.name}
                <small>{v.routine.fields.join(' · ')}</small>
              </span>
              {!i ? (
                <small>Current</small>
              ) : (
                <button
                  className="btn"
                  disabled={pending || !!proposal || !!text.trim()}
                  onClick={() => {
                    discard()
                    propose(restore(current, v))
                  }}
                >
                  Review v{v.revision}
                </button>
              )}
            </div>
          ))}
        </details>
      )}
    </section>
  )
}
