import { ArrowRight, ChevronDown, History, SendHorizontal, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { DesignAccount, useDesignAccount } from '../design/DesignAccount'
import { useDesignerBook, useDesignerSlot, useDesignerRequest } from '../frontends/designerBook'
import { deskRequest } from '../desks/data'
import type { Account } from '../types'
import './change.css'

import type { Version } from './workbench/model'
import { readProposal, remapProposal, type Plan, type Proposal } from './proposalDraft'
const layouts = { columns: 'Side by side', stacked: 'Stacked', 'writing-first': 'Writing first' }
const accents = { default: 'Default', teal: 'Teal', amber: 'Amber', rose: 'Rose', blue: 'Blue' }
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
  draftList: HTMLUListElement | null
  working: boolean
  asking: boolean
  onAsking: (asking: boolean) => void
}

function restore(current: Version, older: Version): Proposal {
  const { routine, layout, accent, fieldIds } = older
  return {
    base: current.revision,
    fieldIds: current.fieldIds,
    labels: current.routine.fields,
    messages: [],
    target: older.revision,
    plan: { routine, layout, accent, sources: fieldIds.map((id) => current.fieldIds.indexOf(id)) },
  }
}

export default function ChangeRoutine({
  space,
  accounts,
  versions,
  blocked,
  commit,
  draftList,
  working,
  asking,
  onAsking,
}: Props) {
  const current = versions[0]
  const book = useDesignerBook(space)
  const slot = useDesignerSlot(space, 'proposal')
  const proposal = useMemo(() => (slot.text ? readProposal(slot.text) : undefined), [slot.text])
  const baseVersion = proposal && versions.find((v) => v.revision === proposal.base)
  const targetVersion = proposal?.target && versions.find((v) => v.revision === proposal.target)
  const invalid =
    !!slot.text &&
    (!proposal ||
      !baseVersion ||
      JSON.stringify(proposal.labels) !== JSON.stringify(baseVersion.routine.fields) ||
      JSON.stringify(proposal.fieldIds) !== JSON.stringify(baseVersion.fieldIds) ||
      (proposal.target !== undefined &&
        (!targetVersion ||
          JSON.stringify(proposal.plan) !== JSON.stringify(restore(baseVersion, targetVersion).plan))))
  const outdated = proposal && proposal.base !== current.revision
  const messages = proposal?.messages ?? []
  const labels = proposal?.labels ?? current.routine.fields
  function propose(next?: Proposal) {
    return book.write('proposal', next ? JSON.stringify(next) : '')
  }

  const [text, write, clearSubmitted] = useDesignerRequest(space, 'routine')
  const controller = useRef<AbortController | null>(null)
  const [error, fail] = useState('')
  const [saved, inform] = useState('')
  const selection = useDesignAccount(space, accounts)
  const pending = asking || working
  const plan = proposal?.plan
  const duplicate =
    plan && plan.sources.some((source, i) => source !== -1 && plan.sources.indexOf(source) !== i)
  const retired = labels.filter((_, i) => !plan?.sources.includes(i))
  useEffect(() => () => controller.current?.abort(), [])
  function discard() {
    propose(undefined)
    fail('')
    inform('')
  }
  async function ask() {
    if (controller.current || pending || !text.trim() || proposal?.target || duplicate || invalid || outdated)
      return
    const version = slot.version
    const job = new AbortController()
    controller.current = job
    onAsking(true)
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
        space,
      )
      if (job.signal.aborted) return
      if (slot.version !== version)
        throw Error('A different proposal is open. Review it before asking again.')
      const next = readProposal(
        JSON.stringify({
          plan: result,
          base: current.revision,
          fieldIds: current.fieldIds,
          labels: current.routine.fields,
          messages: [...messages.slice(-3), text],
        }),
      )
      if (!next) throw Error('No usable setup returned. Please try again.')
      await propose(next)
      if (!job.signal.aborted && !slot.failed) clearSubmitted()
    } catch (e) {
      if (!job.signal.aborted) fail(e instanceof Error ? e.message : 'Could not suggest changes.')
    } finally {
      controller.current = null
      onAsking(false)
    }
  }
  function reviewLatest() {
    if (!proposal || !outdated || invalid || pending) return
    const next = targetVersion ? restore(current, targetVersion) : remapProposal(proposal, current)
    const missing = proposal.plan.sources.flatMap((index, i) =>
      index >= 0 && next.plan.sources[i] === -1 ? [proposal.labels[index]] : [],
    )
    void propose(next)
    fail('')
    inform(
      missing.length && !targetVersion
        ? 'These fields were removed and now start empty. Check their replacements before applying. ' +
            missing.join(' · ')
        : 'Matched fields to the latest setup. Review each source before applying.',
    )
  }
  async function apply() {
    if (!proposal || pending || blocked || duplicate || invalid || outdated || text.trim()) return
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
      {invalid && (
        <div className="change-review" role="alert">
          {proposal && proposal.base > current.revision
            ? 'This proposal uses a newer setup. Reload the workspace to review it.'
            : 'This proposal doesn’t match its saved setup. Your current workspace is unchanged.'}
          <button className="btn" disabled={pending} onClick={discard}>
            Discard changes
          </button>
        </div>
      )}
      {!invalid && messages.length > 0 && (
        <ol>
          {messages.map((message, i) => (
            <li key={i}>{message}</li>
          ))}
        </ol>
      )}
      {!invalid && proposal && plan && (
        <div className="change-review">
          <h3>{proposal.target ? 'Restore version ' + proposal.target : 'Review changes'}</h3>
          {outdated && (
            <div role="alert" className="change-stale">
              <span>
                This workspace changed from v{proposal.base} to v{current.revision}. Relay can match renamed
                and reordered fields. Check any fields that were removed.
              </span>
              <button type="button" className="btn" disabled={pending} onClick={reviewLatest}>
                Review latest fields
              </button>
            </div>
          )}
          <p>
            {current.routine.name !== plan.routine.name && <>{current.routine.name} → </>}
            <strong>{plan.routine.name}</strong> · {layouts[plan.layout]} · {accents[plan.accent]}
          </p>
          <p>{plan.routine.instructions}</p>
          <div className="change-source change-headings">
            <strong>{outdated ? 'Earlier field' : 'Current field'}</strong>
            <span />
            <strong>Proposed field</strong>
          </div>
          {plan.routine.fields.map((field, i) => (
            <div className="change-source" key={i}>
              {proposal.target ? (
                <span>{labels[plan.sources[i]] ?? 'Earlier field'}</span>
              ) : (
                <select
                  aria-label={'Source for ' + field}
                  value={plan.sources[i]}
                  disabled={pending || outdated}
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
                  {labels.map((f, j) => (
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
              <strong>Leaving the form</strong> · {retired.join(', ')}. Find unfinished answers in Retired
              inputs.
            </p>
          )}
          <p>
            Saved entries keep their original labels and text.{' '}
            {draftList && (
              <button
                type="button"
                className="link"
                disabled={working}
                onClick={() => {
                  draftList.scrollIntoView({ block: 'center' })
                  draftList.querySelector('button')?.focus({ preventScroll: true })
                }}
              >
                View unfinished entries
              </button>
            )}
          </p>
          <div className="change-actions">
            <button
              className="link change-later"
              type="button"
              disabled={pending || !book.canSetAsideProposal}
              title="Keep this proposal in Continue working"
              onClick={() => {
                if (!book.setAsideProposal()) return
                fail('')
                inform('')
              }}
            >
              Set aside
            </button>
            <button className="btn" disabled={pending} onClick={discard}>
              Discard changes
            </button>
            <button
              className="btn primary"
              disabled={pending || blocked || duplicate || outdated || !!text.trim()}
              onClick={apply}
            >
              {working ? 'Saving…' : proposal.target ? 'Restore setup' : 'Apply changes'}
            </button>
          </div>
          {text.trim() && <p>Send or clear your follow-up before applying.</p>}
          {blocked && <p>Finish any pending save or draft review first.</p>}
        </div>
      )}
      {!invalid && (!proposal?.target || !!text) && (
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
              <button
                className="btn primary"
                disabled={pending || !text.trim() || duplicate || outdated || !!proposal?.target}
              >
                <SendHorizontal size={15} />
                {plan ? 'Refine proposal' : 'Suggest changes'}
              </button>
            )}
          </div>
        </form>
      )}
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
                  disabled={pending || !!slot.text || !!text.trim()}
                  onClick={() => {
                    inform('')
                    fail('')
                    void propose(restore(current, v))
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
