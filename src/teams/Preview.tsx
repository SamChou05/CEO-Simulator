import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { Check, ChevronDown, ChevronRight, LoaderCircle, Network, Pencil, UserRoundPlus } from 'lucide-react'
import type { DetailProps } from '../types'
import { MemberFields, MemberSummary } from './Member'
import { TeamAccount } from './TeamAccount'
import { StarterConnection, TeamRules } from './TeamRules'
import { teamConnections } from './teamConnections'
import { ReviewTeamRules } from './ReviewTeamRules'
import { createMembers } from './create.mjs'
import { previewBatch, reconcileRows, type Row } from './batch.mjs'
import { hasAccountPool, roleFields, validateMembers, type DraftRole, type Preset } from './presets.mjs'

type Props = DetailProps & { preset: Preset; latest?: Preset; current?: () => boolean; back: () => void }

export function Preview({
  preset,
  latest,
  current: checkPreset,
  p,
  snapshot,
  act,
  back,
  close,
  open,
  openTeamMap,
  foreground,
}: Props) {
  const [batch] = useState(() => previewBatch(p, preset, snapshot))
  const stored = useSyncExternalStore(batch.subscribe, batch.read)
  const rules = useSyncExternalStore(batch.subscribe, batch.readRules)
  const [details, showDetails] = useState(false)
  const rows = reconcileRows(stored, p.workers)
  useLayoutEffect(() => {
    if (rows !== stored) batch.update(rows)
  }, [batch, rows, stored])
  const [scope] = useState({ id: p.id, cwd: p.cwd, demo: !!p.demo })
  const [retired, retire] = useState(false)
  const stale =
    retired ||
    scope.id !== p.id ||
    scope.cwd !== p.cwd ||
    scope.demo !== !!p.demo ||
    (latest !== batch.preset && JSON.stringify(latest) !== JSON.stringify(batch.preset))
  const [review, setReview] = useState(false)
  const [notice, setNotice] = useState('')
  const [editing, setEditing] = useState<Row>()
  const [consent, setConsent] = useState('')
  const busy = rows.some((r) => r.result.status === 'creating')
  const [leadChanged, setLeadChanged] = useState(false)
  const body = useRef<HTMLDivElement>(null)
  const primary = useRef<HTMLButtonElement>(null)
  const advance = useRef(false)
  const mounted = useRef(true)
  const lock = useRef(false)
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const pending = rows.filter((r) => r.result.status !== 'created' && r.result.status !== 'found')
  const found = rows.filter((r) => r.result.status === 'found')
  const created = rows.filter((r) => r.result.status === 'created')
  const showMap = batch.preset.kind === 'team' && !found.length && openTeamMap
  const failed = pending.find((r) => r.result.status === 'failed')
  // Account for confirmed workers even if the next snapshot has not arrived yet.
  const occupied = [
    ...p.workers,
    ...created.map(({ result, member }) => ({ ...member, id: result.id!, chat: [] })),
  ]
  const validate = (members: DraftRole[]) => validateMembers(members, { ...p, workers: occupied }, snapshot)
  const proposed = pending.find((r) => r.member.lead)?.member
  const current = p.workers.find((w) => w.lead && !w.archived)
  const replacement =
    current && proposed ? JSON.stringify([current.id, current.name, proposed.name, proposed.accountId]) : ''
  const issues = validate(pending.map((r) => r.member))
  const latestCheck = useRef({ replacement, stale, invalid: issues.some(Boolean) })
  useLayoutEffect(() => {
    latestCheck.current = { replacement, stale, invalid: issues.some(Boolean) }
  })
  const ready =
    !busy &&
    !stale &&
    pending.length > 0 &&
    !issues.some(Boolean) &&
    (!replacement || replacement === consent)
  const isolated = !p.demo && pending.some(({ member }) => member.isolated ?? p.isolated)

  async function create() {
    if (!ready || lock.current || foreground === false) return
    if (checkPreset && !checkPreset()) return retire(true)
    lock.current = true
    body.current?.scrollTo(0, 0)
    setLeadChanged(false)
    batch.update(
      rows.map((r) => (r.result.status === 'failed' ? { ...r, result: { status: 'pending' } } : r)),
    )
    let remaining = pending.length
    try {
      await createMembers(
        pending.map((r) => r.member),
        p,
        act,
        (index, result) => {
          const { slot, member } = pending[index]
          if (member.lead && result.status === 'failed' && mounted.current) setConsent('')
          if (result.status === 'created' && --remaining === 0) advance.current = true
          // Commit the preceding response before checking the latest roster for the next request.
          flushSync(() =>
            batch.update(
              batch
                .read()
                .map((r) =>
                  r.slot === slot
                    ? {
                        ...r,
                        result,
                        attemptedName: member.name,
                        attemptedAccountId: member.accountId,
                        attemptedProvider: member.provider,
                      }
                    : r,
                ),
            ),
          )
        },
        () => {
          if (!mounted.current) return false
          if (checkPreset && !checkPreset()) {
            retire(true)
            return false
          }
          // Another client may have installed a different lead while a worktree was being prepared.
          const check = latestCheck.current
          if (check.replacement === replacement) return !check.stale && !check.invalid
          setLeadChanged(true)
          setConsent('')
          return false
        },
      )
    } finally {
      lock.current = false
    }
  }

  const trio = batch.preset.id === 'trio'
  const choosing = trio && !stale && rows.every((row) => row.result.status === 'pending')
  // Skipping either end drops the suggestion. Never redirect it to whoever
  // now occupies the same position in the shorter list.
  const linked = rows.filter((r) => r.member.provider !== 'claude')
  const allowed = (slot: number) =>
    linked.some((r) => r.slot === slot) || (!trio && !rows.some((r) => r.slot === slot))
  const plan = {
    ...batch.preset,
    rules: rules?.filter(({ from, to }) => allowed(from) && allowed(to)),
  }
  const links = teamConnections(plan, rows, p, snapshot)
  const reviewNext = !stale && links.suggestions.length > 0
  // The create button and a saved rule's opener disappear. Let modal focus
  // restore surviving openers first, and respect a user's move during a wait.
  useEffect(() => {
    if (!advance.current || foreground === false || review) return
    const target = primary.current
    if (!target || target.disabled) return
    advance.current = false
    const active = document.activeElement
    if (active === document.body || active === target.closest('[role="dialog"]')) target.focus()
  })
  if (review)
    return (
      <ReviewTeamRules
        current={stale ? [] : links.suggestions}
        act={act}
        attempts={batch.ruleAttempts}
        foreground={foreground}
        back={(saved) => {
          advance.current = true
          setNotice(saved ?? '')
          setReview(false)
        }}
      />
    )
  if (editing) {
    const next = editing.member
    const edit = (member: DraftRole) => setEditing({ ...editing, member })
    const others = pending.filter((r) => r.slot !== editing.slot)
    const issue = validate([...others.map((r) => ({ ...r.member, lead: false })), next]).at(-1)
    return (
      <>
        <div className="rt-scroll rt-single" key="edit">
          <div className="rt-page rd-stack">
            <h3>Edit for this project</h3>
            <MemberFields
              member={next}
              p={p}
              snapshot={snapshot}
              otherLead={others.find((r) => r.member.lead)?.member.name}
              account={<TeamAccount p={p} snapshot={snapshot} member={next} choose={edit} />}
              onChange={edit}
            />
          </div>
        </div>
        <div className="rd-foot">
          <span role="status" className={'rd-muted rd-fill' + (issue ? ' rd-warn' : '')}>
            {issue || 'The saved preset stays unchanged.'}
          </span>
          <button className="rd-btn" onClick={() => setEditing(undefined)}>
            Cancel
          </button>
          <button
            className="rd-primary"
            disabled={!!issue}
            onClick={() => {
              batch.update(
                rows.map((row) => {
                  if (row.slot === editing.slot)
                    return {
                      ...row,
                      member: {
                        ...next,
                        name: next.name.trim(),
                        role: next.role.trim(),
                        instructions: next.instructions.trim(),
                      },
                    }
                  if (next.lead && row.member.lead) return { ...row, member: { ...row.member, lead: false } }
                  return row
                }),
              )
              setEditing(undefined)
            }}
          >
            <Check size={15} /> Done editing
          </button>
        </div>
      </>
    )
  }

  return (
    <>
      <div className={'rt-scroll rt-page' + (trio ? ' rt-trio' : '')} ref={body}>
        <div className="rd-stack rd-tight">
          {stale && pending.length > 0 && (
            <p className="rd-box rd-callout" role="alert">
              This preset changed or was deleted. Go back to review the current library before creating more
              agents.
            </p>
          )}
          {found.length > 0 && (
            <div className="rd-box rd-callout" role="status">
              <strong>
                {created.length} confirmed · {found.length} on roster · {pending.length} remaining
              </strong>
              Relay did not confirm the request. An agent with the requested name appeared on the roster.
              Verify that agent before continuing. It will be skipped.
            </div>
          )}
          {!pending.length ? (
            !found.length && (
              <div className="rd-box rd-success" role="status">
                <strong>
                  {created.length === 1 ? 'Agent created' : created.length + ' agents created'} in {p.name}.
                </strong>
                <span>
                  No tasks started.
                  {!reviewNext &&
                    (showMap ? ' Open Map to see your team.' : ' Open an agent to give it an assignment.')}
                </span>
              </div>
            )
          ) : (
            <>
              {(!trio || p.demo || hasAccountPool(snapshot) || details) && (
                <p>
                  {p.demo
                    ? 'Adds demo agents only. No model calls or worktrees.'
                    : hasAccountPool(snapshot)
                      ? 'Account choices apply only to these agents. No tasks start and the team size limit stays unchanged.'
                      : 'Adds agents without starting tasks or changing the team size limit.'}
                </p>
              )}
              {isolated && (
                <p className="rd-muted">
                  Each new worktree starts on a new branch at the latest commit. Uncommitted changes stay in
                  the shared checkout.
                </p>
              )}
              {leadChanged && (
                <span className="rd-warn" role="alert">
                  The project lead changed. Review the remaining agents before continuing.
                </span>
              )}
              {proposed && !current && !trio && (
                <span className="rd-muted">
                  {proposed.name} will be able to delegate to teammates as team lead.
                </span>
              )}
              {current && proposed && current.name.toLowerCase() !== proposed.name.toLowerCase() && (
                <div className="rd-box rd-callout">
                  <label className="rd-check">
                    <input
                      type="checkbox"
                      checked={replacement === consent}
                      disabled={busy}
                      onChange={(e) => setConsent(e.target.checked ? replacement : '')}
                    />
                    Replace {current.name} with {proposed.name} as team lead
                  </label>
                  <span>
                    Leads can delegate to teammates. To keep {current.name}, edit {proposed.name} and clear
                    Team lead.
                  </span>
                </div>
              )}
              {failed && !busy && (
                <div role="alert" className="rd-box rd-callout">
                  <strong>
                    Stopped at {failed.attemptedName}. {created.length} of {rows.length} confirmed.
                  </strong>
                  <span>{failed.result.error}</span>
                  <span>
                    Check the roster before retrying. Confirmed agents stay in the project and will be
                    skipped.
                  </span>
                </div>
              )}
            </>
          )}
        </div>
        {notice && (
          <p role="status" className="rd-box rd-success">
            {notice}
          </p>
        )}
        {!choosing && (
          <TeamRules
            preset={plan}
            preview={{
              ...links,
              rows,
              stale,
              next: reviewNext ? { primary, skip: showMap ? 'Open Map' : 'Done' } : undefined,
              open: (panel) => {
                setNotice('')
                advance.current = true
                open(panel)
              },
              review: () => setReview(true),
            }}
          />
        )}
        {trio && (
          <div className="rd-inline rd-wrap rt-trio-head">
            <h3 className="rd-name">Your team</h3>
            {choosing && !details && !p.demo && !hasAccountPool(snapshot) && (
              <span className="rd-muted">· No tasks start</span>
            )}
            <button
              type="button"
              className="rd-link"
              aria-expanded={details}
              onClick={() => showDetails(!details)}
            >
              {details ? 'Hide details' : 'Show details'}
              <ChevronDown size={14} aria-hidden />
            </button>
          </div>
        )}
        {rows.map((row) => {
          const { member, result, slot } = row
          const done = result.status === 'created' || result.status === 'found'
          const worker = done && p.workers.find((w) => w.id === result.id)
          const shown = worker
            ? {
                ...roleFields(worker, !!worker.cwd),
                provider: worker.provider,
                accountId: worker.accountId ?? 'default',
              }
            : member
          function chooseAccount(member: DraftRole) {
            if (!busy && !done) batch.update(rows.map((r) => (r.slot === slot ? { ...r, member } : r)))
          }
          const error = !busy && !done && issues[pending.indexOf(row)]
          const original = batch.preset.members[slot].name
          return (
            <MemberSummary
              key={slot}
              p={p}
              snapshot={snapshot}
              member={shown}
              compact={trio && !details}
              account={
                <TeamAccount
                  p={p}
                  snapshot={snapshot}
                  member={shown}
                  disabled={busy}
                  choose={done ? undefined : chooseAccount}
                />
              }
              actions={
                <>
                  {done ? (
                    <>
                      <span
                        className="rd-pill"
                        data-status={result.status === 'found' ? 'waiting' : 'completed'}
                      >
                        {result.status === 'found' ? 'On roster' : 'Created'}
                      </span>
                      <button
                        className="rd-link"
                        disabled={busy || !worker}
                        onClick={() => open({ kind: 'thread', id: result.id })}
                      >
                        Open <ChevronRight size={13} />
                      </button>
                    </>
                  ) : busy ? (
                    <span className="rd-muted">{result.status === 'creating' ? 'Creating…' : 'Pending'}</span>
                  ) : (
                    <>
                      {result.status === 'failed' && (
                        <span className="rd-pill" data-status="failed">
                          Unconfirmed
                        </span>
                      )}
                      <button
                        className="rd-btn rd-mini"
                        aria-label={'Edit ' + member.name}
                        onClick={() => setEditing(row)}
                      >
                        <Pencil size={13} /> Edit
                      </button>
                      {rows.length > 1 && (
                        <button
                          className="rd-link"
                          aria-label={'Skip ' + member.name}
                          onClick={() => batch.update(rows.filter((r) => r.slot !== slot))}
                        >
                          Skip
                        </button>
                      )}
                    </>
                  )}
                </>
              }
            >
              {trio && details && !done && shown.lead && !current && (
                <span className="rd-muted">Can delegate tasks.</span>
              )}
              {done && !worker && <span className="rd-muted">Waiting for the roster to update.</span>}
              {worker && worker.name !== member.name && (
                <span className="rd-muted">Requested as {member.name}</span>
              )}
              {worker && worker.archived && <span className="rd-muted">Archived</span>}
              {!done && original !== member.name && (
                <span className="rd-muted">Renamed from {original} for this project.</span>
              )}
              {error && (
                <span className="rd-warn" role="status">
                  {error}
                </span>
              )}
            </MemberSummary>
          )
        })}
        {choosing && linked.length > 1 && (
          <StarterConnection
            rows={linked}
            suggested={batch.preset.rules?.[0]}
            details={details}
            selected={plan.rules?.[0]}
            choose={batch.chooseRule}
          />
        )}
      </div>
      <div className="rd-foot rt-preview-actions">
        <button
          className="rd-btn"
          disabled={busy}
          aria-label="Back to presets"
          onClick={() => {
            if (!pending.length || stale) batch.dismiss()
            back()
          }}
        >
          Back<span>to presets</span>
        </button>
        <span role="status" className="rd-muted rd-fill">
          {busy
            ? created.length + ' of ' + rows.length + ' created. Closing stops after the current request.'
            : issues.some(Boolean)
              ? 'Edit the flagged agents before creating.'
              : replacement && consent !== replacement
                ? 'Confirm the lead change to continue.'
                : ''}
        </span>
        {pending.length || busy ? (
          <button
            className="rd-primary"
            disabled={!ready}
            onClick={(event) => {
              // Preview and Done editing occupy this same position. Ignore the second click of a double-click.
              if (event.detail <= 1) void create()
            }}
          >
            {busy ? <LoaderCircle className="rd-spin" size={15} /> : <UserRoundPlus size={15} />}
            {busy
              ? 'Creating…'
              : failed
                ? 'Retry remaining'
                : pending.length === 1
                  ? 'Create agent'
                  : 'Create ' + pending.length + ' agents'}
          </button>
        ) : (
          <>
            <button
              ref={!reviewNext && !showMap ? primary : undefined}
              className={showMap || reviewNext ? 'rd-btn' : 'rd-primary'}
              onClick={(event) => {
                if (event.detail > 1) return
                batch.dismiss()
                close()
              }}
            >
              Done
            </button>
            {showMap && (
              <button
                ref={!reviewNext ? primary : undefined}
                className={reviewNext ? 'rd-btn' : 'rd-primary'}
                disabled={
                  !created.every(({ result }) => p.workers.some((w) => w.id === result.id && !w.archived))
                }
                onClick={(event) => {
                  if (event.detail > 1) return
                  batch.dismiss()
                  showMap()
                }}
              >
                <Network size={15} /> Open Map
              </button>
            )}
          </>
        )}
      </div>
    </>
  )
}
