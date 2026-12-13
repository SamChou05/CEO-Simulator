import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { GitFork, Play, Plus, Target, X } from 'lucide-react'
import type { DetailProps } from '../types'
import { ProjectName } from '../ProjectName'
import { projectTags } from '../projectLabels'
import { decisionBlocks, readableDecision } from '../../server/decision-gates.mjs'
import { MissionDecisions } from './MissionDecisions'
import { SpecialistReview } from './SpecialistReview'
import { useSpecialistSelection } from './useSpecialistSelection'
import { useDraftAccountPins } from './useDraftAccountPins'
import { useMissionDraft } from './useMissionDraft'
import { GitHubDraft, githubDraftKey } from './GitHubDraft'
import { GitHubSource, useGitHubSource } from './GitHubSource'
import { Flow, ViewPicker, type View } from './Flow'
import { launchConflict, useMissionOwners } from './OwnerReview'
import { agentName } from '../details/moveEndpoint'
import { launchProject } from './firstTurns.mjs'
import { ownerSuggestion, type OwnerSuggestion } from './ownerSuggestion'
import LaunchPreview from './LaunchPreview'
import Progress from './Progress'
import ReuseLayout, { layoutKey, standalonePlan } from './ReuseLayout'
import ProposalOrigin from './ProposalOrigin'
import { copyProposal, proposalKey, resolveProposal, type ProposalState } from './proposal'
import WorkflowEditor from './WorkflowEditor'
import StageEditor from './StageEditor'
import Templates from './Templates'
import { ScheduleManager } from './ScheduleManager'
import { scheduledId } from './scheduledDraft'
import { ScheduledReview, type PlannerSession } from './ScheduledReview'
import {
  blankStep,
  newPlan,
  problem,
  readPlan,
  removeStep,
  stageLimit,
  validTurnLimit,
  type MissionProject,
  type Plan,
  type Step,
} from './plan'
import './missions.css'

type Props = DetailProps & { p: MissionProject }
type Display = { view: View; change: (v: View) => void }

function Planner({
  p,
  panel,
  snapshot,
  open,
  act,
  display,
  source,
  launched,
  editingJson,
  setEditingJson,
  exitDraft,
  layoutSlot,
  scheduled,
}: Props & {
  display: Display
  source?: ProposalState
  launched: (id: string) => void
  editingJson: boolean
  setEditingJson: (open: boolean) => void
  exitDraft?: () => void
  layoutSlot?: string
  scheduled?: PlannerSession
}) {
  const slot =
    scheduled?.slot ??
    layoutSlot ??
    (panel.github
      ? githubDraftKey(p.id, panel.github)
      : panel.proposal
        ? proposalKey(p.id, panel.proposal)
        : 'relay:missions:draft:' + p.id)
  const draft = useMissionDraft(slot)
  // The current storage value can be newer than the plan the user saw when
  // they focused Launch. Local typing must not acknowledge a foreign change.
  const [reviewed, setReviewed] = useState(draft.text)
  const changedElsewhere = reviewed !== draft.text
  const proposal = source?.kind === 'review' ? source : undefined
  const freshPlan = () => (proposal ? copyProposal(proposal.original) : newPlan(p, panel.worker))
  const [empty] = useState(freshPlan)
  // Persist even an untouched proposal so a reload or retry keeps its run ID.
  // Seed only on entry. A removal in another tab can be a successful launch.
  useLayoutEffect(() => {
    if (!proposal || draft.text || !draft.current()) return
    const text = JSON.stringify(empty)
    setReviewed(text)
    draft.setText(text)
  }, [])
  const manual = !p.demo && !scheduled && !layoutSlot && !panel.github && !panel.proposal
  const savedPlan = useMemo(() => {
    const saved = readPlan(draft.text, manual)
    return saved && (layoutSlot || scheduled) ? standalonePlan(saved) : saved
  }, [draft.text, layoutSlot, !!scheduled, manual])
  const plan = savedPlan || empty
  const count = plan.decisionRefs?.length ?? 0
  const pinned = count > 0
  const decisionChanges = pinned ? decisionBlocks({ notes: p.notes ?? [] }, plan).length : 0
  const unreadable = !!draft.text && !savedPlan && !scheduled && !layoutSlot && !panel.github
  const unavailable = unreadable
    ? 'This draft cannot be read here. Check the stages and decision requirements.'
    : scheduled && (!savedPlan || !savedPlan.missionId.startsWith('scheduled_'))
      ? 'This scheduled draft changed. Return to the review before editing.'
      : layoutSlot && !savedPlan
        ? 'This separate draft was cleared or cannot be read. Return to progress and reopen the layout.'
        : panel.github && !savedPlan
          ? draft.text
            ? 'This GitHub draft is unreadable. Reopen the item to recover the saved text.'
            : 'This GitHub draft was cleared in another tab. Check mission progress before preparing it again.'
          : source?.kind === 'unavailable'
            ? source.reason
            : source?.kind === 'launched'
              ? 'This proposal already launched. Leaving the editor opens mission progress.'
              : undefined
  const githubSource = useGitHubSource(p, panel.github, plan)
  const [selection, select] = useState('')
  const [switching, reviewSwitch] = useState<string>()
  const [switched, setSwitched] = useState<string>()
  const switchNotice = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    if (!switching && switched) switchNotice.current?.focus()
  }, [switching, switched])
  const [reviewDecisions, showDecisions] = useState(false)
  const [discard, confirmDiscard] = useState<string>()
  useEffect(() => {
    if (unreadable) showDecisions(false)
    confirmDiscard(undefined)
  }, [draft.text, unreadable])
  const [error, setError] = useState('')
  const [unsaved, setUnsaved] = useState<string>()
  const caret = useRef<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [uncertain, setUncertain] = useState<string>()
  const sending = useRef(false)
  const root = useRef<HTMLDivElement>(null)
  const { steps } = plan
  const current = steps.find((s) => s.id === selection) || steps[0]
  const owners = useMissionOwners(p, steps)
  const invalid = problem(plan, p.workers)
  const stages = steps.map((s) => ({ ...s, owner: p.workers.find((w) => w.id === s.worker && !w.archived) }))
  const full = steps.length >= stageLimit
  const submitted = p.missions?.some((m) => m.id === plan.missionId)

  const pinsDisabled = !!(unavailable || changedElsewhere || submitted || busy)
  const accountPins = useDraftAccountPins(p, slot, plan, draft, pinsDisabled)
  function clearDraft() {
    if (!draft.setText('')) return false
    accountPins.carry()
    return true
  }
  function toggleAccountPin(key: string) {
    if (pinsDisabled) return
    if (!draft.current() || !accountPins.current()) {
      setError('The draft or its account pins changed. Check the latest preview and try again.')
      return
    }
    // An otherwise untouched plan needs a stable identity before its first pin.
    if (!draft.text) {
      const text = JSON.stringify(plan)
      if (!draft.setText(text)) return
      setReviewed(text)
    }
    if (!accountPins.toggle(key)) setError('Account pins changed. Check the latest preview and try again.')
  }

  // Recover from a lost response only for the exact revision that launched.
  useEffect(() => {
    if (!panel.proposal && !scheduled && submitted && !busy && !editingJson && draft.current()) {
      clearDraft()
      launched(plan.missionId)
    }
  }, [submitted, busy, plan.missionId, editingJson])

  function update(next: Plan, input?: string) {
    if (unavailable || (panel.proposal && !proposal)) return false
    function conflict() {
      // Keep a paste or keystroke that raced a storage event available for
      // copying. Its destination may no longer exist in the updated plan.
      if (input !== undefined) {
        const field = document.activeElement
        caret.current =
          field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement
            ? (field.selectionStart ?? input.length)
            : input.length
        setUnsaved(input)
      }
      setError('The draft changed while you were editing. Check the latest plan and try again.')
      return false
    }
    if (!draft.current() || !accountPins.current()) return conflict()
    setError('')
    // Keep the operation ID across retries. Editing an in-flight plan in
    // another tab must produce a different revision before the reply arrives.
    // Replacement workflows have fresh stage IDs. The developer must choose
    // a recipient again before a linked mission can launch.
    if (panel.github && !next.source) next = { ...next, source: { github: panel.github, stepId: '' } }
    if (layoutSlot) next = standalonePlan(next)
    const revision = scheduled
      ? { ...standalonePlan(next), missionId: scheduledId() }
      : next.missionId === plan.missionId
        ? { ...next, missionId: crypto.randomUUID() }
        : next
    const text = JSON.stringify(revision)
    if (!draft.setText(text)) return conflict()
    accountPins.carry(revision, next.missionId !== plan.missionId)
    setSwitched(undefined)
    setUncertain(undefined)
    if (!changedElsewhere) setReviewed(text)
    return true
  }
  function change(data: Partial<Step>) {
    // A stacked worker form can call back after a different tab replaced
    // this draft. Never apply the captured step to the newer workflow.
    if (!root.current) return
    update(
      { ...plan, steps: steps.map((s) => (s === current ? { ...s, ...data } : s)) },
      data.title ?? data.context ?? data.expected ?? data.files,
    )
  }
  // A frame callback could steal focus back from the next field while
  // the user is already editing it. Focus the newly committed DOM instead.
  const focus = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (caret.current !== null) {
      const recovery = root.current?.querySelector<HTMLTextAreaElement>('[name=unsaved]')
      recovery?.focus()
      recovery?.setSelectionRange(caret.current, caret.current)
      caret.current = null
    }
    if (!focus.current) return
    const selector = focus.current
    focus.current = null
    root.current?.querySelector<HTMLElement>(selector)?.focus()
  })
  function edit(id: string, field = 'title') {
    const selector = '[name="' + field + '"]'
    if (id === selection && !editingJson) root.current?.querySelector<HTMLElement>(selector)?.focus()
    else focus.current = selector
    select(id)
  }
  const specialist = useSpecialistSelection({
    p,
    act,
    proposal,
    plan,
    current: draft.current,
    disabled:
      busy || !!submitted || !!unavailable || changedElsewhere || editingJson || unsaved !== undefined,
    error: setError,
    assign(stage, worker) {
      if (stage.worker !== worker) {
        const next = steps.map((s) => (s === stage ? { ...s, worker } : s))
        if (!update({ ...plan, steps: next })) return
      }
      edit(stage.id, 'worker')
    },
  })
  const canSwitch =
    !!snapshot &&
    !pinsDisabled &&
    !accountPins.conflict &&
    !owners.missing &&
    !owners.changed.length &&
    !reviewDecisions &&
    !specialist.pending &&
    unsaved === undefined

  function applySuggestion(review: OwnerSuggestion) {
    if (!root.current || !canSwitch || !snapshot || switching !== review.from.id || sending.current)
      return false
    const from = p.workers.find((worker) => worker.id === review.from.id)
    // Quota observations can expire while the review is open. Compare again
    // against the real queue, releasing only the proposal this launch consumes.
    const stages = steps.flatMap((step, index) => (step.worker === from?.id ? [index + 1] : []))
    const fresh =
      from &&
      ownerSuggestion(
        launchProject(p, panel.proposal),
        snapshot,
        from,
        steps,
        stages,
        accountPins.pinned,
        Date.now(),
        { turnLimit: plan.turnLimit },
      )
    if (!fresh || fresh.stamp !== review.stamp) {
      setError('Availability changed. Review the latest suggestion before switching.')
      return false
    }
    // update also checks both browser storage revisions and carries untouched
    // pins. Only the draft owner changes. The normal launch review still applies.
    if (!accountPins.currentForSwitch()) {
      setError('Account pins changed in another tab. Check the selected pins before switching.')
      return false
    }
    const moving = new Set(fresh.stages)
    const next = steps.map((step, index) => (moving.has(index + 1) ? { ...step, worker: fresh.to.id } : step))
    if (!update({ ...plan, steps: next })) return false
    const label = moving.size === 1 ? 'Stage ' : 'Stages '
    setSwitched(
      label + fresh.stages.join(', ') + ' assigned to ' + agentName(p, fresh.to) + ' in this draft.',
    )
    return true
  }

  function add(parallel: boolean) {
    if (full) return
    const next = blankStep(p)
    next.deps = parallel ? current.deps : [current.id]
    if (parallel) next.codeDeps = current.codeDeps
    if (update({ ...plan, steps: [...steps, next] })) edit(next.id)
  }
  function remove() {
    const remaining = removeStep(steps, current.id)
    const neighbor = remaining[Math.max(0, steps.indexOf(current) - 1)]
    if (update({ ...plan, steps: remaining })) edit(neighbor.id)
  }
  function reviewChanges() {
    if (!draft.current()) return
    setReviewed(draft.text)
    setError('')
    edit(current.id, 'goal')
  }
  function focusProblem() {
    if (!invalid) return
    const field = invalid.field ?? (!invalid.step ? 'goal' : invalid.step.title.trim() ? 'worker' : 'title')
    edit(invalid.step?.id || current.id, field)
  }
  const request = {
    missionId: plan.missionId,
    goal: plan.goal,
    steps,
    ...(plan.turnLimit && { turnLimit: plan.turnLimit }),
    ...(pinned && { decisionRefs: plan.decisionRefs }),
    ...githubSource.fields,
    ...(owners.expectedOwners && { expectedOwners: owners.expectedOwners }),
    ...(proposal && { proposal: { task: proposal.task.id, id: proposal.original.id } }),
    ...(proposal?.task.assignmentVersion && {
      expectedAssignmentVersion: proposal.task.assignmentVersion,
    }),
  }
  const conflict = !scheduled && !submitted ? launchConflict(p, stages, snapshot) : undefined
  // A lost response may already have committed this exact run. Never let
  // a changed plan or owner version borrow its retry.
  const replay = !!conflict && !!uncertain && uncertain === JSON.stringify(request)
  const blocked = !!conflict && !replay
  async function launch() {
    const { missionId, turnLimit } = plan
    if (
      invalid ||
      blocked ||
      switching ||
      decisionChanges ||
      reviewDecisions ||
      owners.missing ||
      owners.changed.length ||
      unavailable ||
      githubSource.blocked ||
      (panel.proposal && !proposal) ||
      !validTurnLimit(turnLimit) ||
      submitted ||
      specialist.pending ||
      sending.current ||
      editingJson ||
      changedElsewhere ||
      !draft.current()
    )
      return
    if (scheduled) {
      scheduled.review(plan)
      return
    }
    sending.current = true
    setBusy(true)
    setError('')
    try {
      await act('launchMission', request)
      clearDraft()
      if (root.current) launched(missionId)
    } catch (e) {
      setUncertain((e as { rejected?: boolean } | null)?.rejected ? undefined : JSON.stringify(request))
      setError(e instanceof Error ? e.message : 'Unable to launch the mission. Retry this plan.')
    } finally {
      sending.current = false
      setBusy(false)
    }
  }
  if (editingJson) {
    return (
      <WorkflowEditor
        p={p}
        plan={plan}
        proposal={!!panel.proposal}
        unavailable={
          pinned ? 'This draft now requires decisions. Return to the plan to review them.' : unavailable
        }
        back={() => {
          setEditingJson(false)
          focus.current = pinned ? '[data-mission-decisions]' : '[data-workflow-json]'
        }}
        apply={(next) => {
          if (pinned || !update(next)) return false
          setEditingJson(false)
          const missing = next.steps.find((step) => !step.worker)
          edit(missing?.id || next.steps[0].id, missing ? 'worker' : 'goal')
          return true
        }}
      />
    )
  }
  if (unreadable)
    return (
      <div className="ms-empty">
        <p role="alert">{unavailable}</p>
        <label className="ms-field">
          Copy the saved text before discarding this draft
          <textarea readOnly value={draft.text} />
        </label>
        {discard === draft.text ? (
          <div className="ms-row ms-wrap">
            <span role="alert">Discard this draft and its decision requirements?</span>
            <button autoFocus className="btn" onClick={() => confirmDiscard(undefined)}>
              Keep draft
            </button>
            <button
              className="btn ms-danger"
              onClick={() => {
                if (draft.setText('')) {
                  confirmDiscard(undefined)
                  setReviewed('')
                }
              }}
            >
              Confirm discard
            </button>
          </div>
        ) : (
          <button className="btn" onClick={() => confirmDiscard(draft.text)}>
            Discard unreadable draft
          </button>
        )}
      </div>
    )
  if (unavailable && layoutSlot)
    return (
      <div className="ms-empty" ref={root}>
        <p role="alert">{unavailable}</p>
        {unsaved !== undefined && (
          <label className="ms-field">
            Copy your unsaved text before leaving
            <textarea name="unsaved" aria-label="Unsaved text" value={unsaved} readOnly />
          </label>
        )}
      </div>
    )
  if (unavailable && panel.github)
    return (
      <div className="ms-empty">
        <p role="alert">{unavailable}</p>
        <button className="btn" onClick={exitDraft}>
          Return to GitHub workflow
        </button>
      </div>
    )
  return (
    <>
      <div ref={root} className="ms-plan" inert={busy}>
        {proposal && <ProposalOrigin p={p} open={open} task={proposal.task} draft />}
        {proposal &&
          specialist.offer &&
          (specialist.stage ? (
            <>
              <SpecialistReview
                key={specialist.key}
                draftStage={specialist.stage}
                p={p}
                snapshot={snapshot}
                original={proposal.original}
                taskId={proposal.task.id}
                {...specialist.props}
              />
              {specialist.waiting && (
                <div className="ms-row ms-wrap" role="status">
                  Waiting for the new agent to appear in this project.
                  <button type="button" className="ms-link" onClick={specialist.cancel}>
                    Keep current owner
                  </button>
                </div>
              )}
            </>
          ) : (
            <p className="ms-muted">The suggested specialist’s stage is no longer in this draft.</p>
          ))}
        <Templates
          project={p.id}
          decisions={
            manual ? (
              <MissionDecisions
                p={p}
                plan={plan}
                changes={decisionChanges}
                update={update}
                open={reviewDecisions}
                show={showDecisions}
              />
            ) : undefined
          }
          schedule={
            !manual || pinned
              ? undefined
              : (templateId) => open({ kind: 'missions', tab: 'schedules', source: templateId })
          }
          plan={plan}
          proposal={!!proposal}
          update={update}
          current={draft.current}
          editJson={() => {
            if (!pinned && draft.current()) setEditingJson(true)
          }}
          reset={() => {
            if (scheduled) return update(scheduled.reset())
            if (!panel.github && !layoutSlot) return update(freshPlan())
            if (!draft.current() || changedElsewhere) return false
            if (!clearDraft()) return false
            exitDraft?.()
            return true
          }}
        />
        <GitHubSource
          review={githubSource.review}
          open={open}
          select={(stepId) => {
            if (panel.github) update({ ...plan, source: { github: panel.github, stepId } })
          }}
        />
        {unsaved !== undefined && (
          <div className="ms-goals">
            <label className="ms-field ms-fill">
              Unsaved text
              <textarea
                name="unsaved"
                aria-label="Unsaved text"
                rows={2}
                value={unsaved}
                onChange={(e) => setUnsaved(e.target.value)}
              />
              <span className="ms-muted">
                A newer draft arrived as you typed. Copy any text you need into the updated plan before
                leaving.
              </span>
            </label>
            <button className="btn" onClick={() => setUnsaved(undefined)}>
              Dismiss
            </button>
          </div>
        )}
        <div className="ms-body">
          <section className="ms-workflow" aria-label="Plan stages">
            <div className="ms-toolbar ms-row ms-wrap">
              <ViewPicker {...display} />
              <span className="ms-fill" />
              <button
                className="btn"
                title="Use the selected stage’s prerequisites"
                disabled={full}
                onClick={() => add(true)}
              >
                <GitFork size={14} /> Add parallel
              </button>
              <button
                className="btn"
                title="Start after the selected stage"
                disabled={full}
                onClick={() => add(false)}
              >
                <Plus size={15} /> Add stage
              </button>
            </div>
            <Flow
              workers={p.workers}
              stages={stages}
              selected={current.id}
              choose={edit}
              view={display.view}
            />
            <p className="ms-caption ms-muted">
              {full
                ? 'This plan has reached the 50-stage limit.'
                : steps.length === 1
                  ? 'Add a stage to wait for this one, or add a parallel stage with the same prerequisites.'
                  : 'Select a stage to edit it. Stages with the same owner run one at a time.'}
              {display.view === 'graph' &&
                steps.some((s) => s.codeDeps.length) &&
                ' Dashed arrows require code in the receiving checkout.'}
            </p>
          </section>
          <StageEditor
            key={current.id}
            step={current}
            steps={steps}
            p={p}
            open={open}
            change={change}
            remove={remove}
          />
        </div>
      </div>
      <LaunchPreview
        accountPins={{
          pinned: accountPins.pinned,
          toggle: toggleAccountPin,
          switchReview: canSwitch
            ? {
                revision: plan.missionId,
                active: switching,
                review: (id) => {
                  if (id) setSwitched(undefined)
                  reviewSwitch(id)
                },
                apply: applySuggestion,
              }
            : undefined,
          temporary: accountPins.temporary,
          conflict: accountPins.conflict,
          disabled: pinsDisabled || accountPins.conflict,
        }}
        p={p}
        proposal={panel.proposal}
        conflict={conflict}
        ready={
          !conflict &&
          !invalid &&
          !unavailable &&
          !changedElsewhere &&
          !owners.missing &&
          !githubSource.blocked &&
          !submitted
        }
        decisions={decisionChanges ? 'stale' : pinned ? 'required' : undefined}
        turnLimit={plan.turnLimit ?? 0}
        steps={steps}
        snapshot={snapshot}
        open={open}
        edit={edit}
        busy={busy}
        ownerChanges={
          !busy && !changedElsewhere && !owners.missing && owners.changed.length
            ? {
                changed: owners.changed,
                stamp: JSON.stringify([plan.missionId, owners.expectedOwners]),
                accept: () => {
                  if (!draft.current()) return
                  owners.accept()
                  setError('')
                },
              }
            : undefined
        }
        launchButton={
          changedElsewhere && !busy ? (
            <button className="btn" key="review" onClick={reviewChanges}>
              Review updated plan
            </button>
          ) : (
            <button
              className="btn primary"
              key={replay ? 'retry' : 'launch'}
              disabled={
                !!invalid ||
                blocked ||
                !!decisionChanges ||
                !!switching ||
                owners.missing ||
                githubSource.blocked ||
                specialist.pending ||
                busy ||
                submitted
              }
              onClick={launch}
            >
              <Play size={15} />{' '}
              {busy
                ? 'Launching…'
                : scheduled
                  ? 'Review launch'
                  : replay
                    ? 'Retry same launch'
                    : 'Launch mission'}
            </button>
          )
        }
      >
        {switching ? (
          <span>Apply the switch or keep the current owner before launch.</span>
        ) : switched && !changedElsewhere ? (
          <span ref={switchNotice} role="status" tabIndex={-1}>
            {switched}
          </span>
        ) : null}
        {!manual && !p.demo && p.notes?.some((n) => readableDecision(n) && !n.withdrawn) && (
          <span>To require decisions on every stage, start a regular manual plan.</span>
        )}
        {pinned && (
          <>
            {!!decisionChanges && (
              <span className="ms-danger" role="alert">
                A required decision changed or is unavailable.
              </span>
            )}
            <button
              type="button"
              className="ms-link"
              disabled={busy}
              aria-haspopup="dialog"
              onClick={() => showDecisions(true)}
            >
              {decisionChanges
                ? 'Review required decisions'
                : count + (count === 1 ? ' decision' : ' decisions') + ' required on every stage'}
            </button>
          </>
        )}
        {proposal && submitted && (
          <p className="ms-danger" role="alert">
            This run ID is already in use. Edit the proposal draft to get a new ID.
          </p>
        )}
        {changedElsewhere ? (
          <p className="ms-caution" role="alert">
            The draft changed while this plan was open. Check the goal, decisions and required reviews.
          </p>
        ) : (
          error && (
            <p className="ms-danger" role="alert">
              {error}
            </p>
          )
        )}
        {owners.missing && !invalid && (
          <p className="ms-danger" role="alert">
            Refresh to check the current owners before launching.
          </p>
        )}
        {invalid && (
          <button className="ms-link" onClick={focusProblem}>
            {invalid.message}
          </button>
        )}
        {validTurnLimit(plan.turnLimit) && !!plan.turnLimit && (
          <button className="ms-link" onClick={() => edit(current.id, 'turnLimit')}>
            {plan.turnLimit.toLocaleString()}-turn limit
          </button>
        )}
        {draft.temporary && (
          <span className="ms-danger">
            Draft storage unavailable. Changes stay in this tab until reload. Other tabs may show an earlier
            draft.
          </span>
        )}
      </LaunchPreview>
    </>
  )
}

// A snapshot can arrive before the POST returns or in another tab. Clear
// only the submitted proposal copy, never a newer local edit.
function SubmittedCopy({ storageKey, run }: { storageKey: string; run: string }) {
  const draft = useMissionDraft(storageKey)
  useEffect(() => {
    if (readPlan(draft.text)?.missionId === run && draft.current()) draft.setText('')
  }, [run, draft.text])
  return null
}

function Workspace(
  props: Props & {
    source?: ProposalState
    initialRun?: string
    onGitHubLaunch?: (id: string) => void
    exitGitHub?: () => void
  },
) {
  const { p, panel, close, open, initialRun } = props
  const projects = props.snapshot?.projects
  const tag = useMemo(() => projectTags(projects ?? []).get(p.id), [projects, p.id])
  // Another tab can confirm a new decision without changing the proposal ID.
  // Keep this review tied to the assignment the user opened.
  const [reviewVersion] = useState(() =>
    props.source?.kind === 'review' ? props.source.task.assignmentVersion : undefined,
  )
  const source: ProposalState | undefined =
    props.source?.kind === 'review' &&
    reviewVersion !== undefined &&
    reviewVersion !== props.source.task.assignmentVersion
      ? {
          kind: 'unavailable',
          task: props.source.task,
          reason:
            'The planning assignment changed. Review the latest decisions on the planning task, then reopen this proposal.',
        }
      : props.source
  const missions = p.missions || []
  const [planning, setPlanning] = useState(
    !initialRun && (!!source || !!panel.github || panel.tab === 'plan' || !missions.length),
  )
  const [run, setRun] = useState(initialRun || missions[0]?.id)
  const consumed = source?.kind === 'launched' ? source.mission : undefined
  const [launched, setLaunched] = useState(consumed)
  const [view, change] = useState<View>('graph')
  const [editingJson, setEditingJson] = useState(false)
  const [layout, setLayout] = useState<{ run: string; editing: boolean }>()
  const restoring = useRef(false)
  const scroller = useRef<HTMLDivElement>(null)
  // A proposal launched in another tab normally routes to its exact run.
  // Unapplied JSON lives only in the editor. Let the user copy it and
  // leave explicitly. A separate layout draft keeps its own navigation.
  useLayoutEffect(() => {
    if (!consumed || launched === consumed || (editingJson && !layout)) return
    setLaunched(consumed)
    if (!layout) show(initialRun || consumed)
  }, [consumed, launched, layout, initialRun, editingJson])
  // The phone layout scrolls the entire panel. Only reset when switching
  // views or runs, so returning from a stacked task panel keeps its position.
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0
    if (restoring.current) {
      restoring.current = false
      scroller.current?.querySelector<HTMLButtonElement>('[data-reuse-layout]')?.focus()
    }
  }, [planning, run, layout])
  // On return from JSON the planner has already focused and revealed the
  // first unassigned owner. A second scroll reset would hide that control.
  useLayoutEffect(() => {
    if (editingJson && scroller.current) scroller.current.scrollTop = 0
  }, [editingJson])
  const display = { view, change }
  function backToProgress() {
    if (!layout) return
    restoring.current = true
    show(layout.run)
  }
  function show(id: string) {
    setLayout(undefined)
    setRun(id)
    setPlanning(false)
  }
  return (
    <div className="missions" ref={scroller}>
      {launched && panel.proposal && (
        <SubmittedCopy storageKey={proposalKey(p.id, panel.proposal)} run={launched} />
      )}
      {!editingJson && (
        <div className="ms-row ms-head">
          <span className="ms-symbol">
            <Target size={20} />
          </span>
          <div className="ms-fill">
            <h2>{layout ? (layout.editing ? 'Separate draft' : 'Reuse stage layout') : 'Missions'}</h2>
            <p className={tag ? 'ms-muted ms-project' : 'ms-muted ms-truncate'}>
              {tag ? <ProjectName name={p.name} tag={tag} /> : p.name} · {p.demo ? 'Demo' : 'Live'}
            </p>
          </div>
          {layout ? (
            <button className="btn ms-layout-back" onClick={backToProgress}>
              Back to progress
            </button>
          ) : (
            !launched && (
              <div className="ms-switch" role="group" aria-label="Missions">
                <button aria-pressed={planning} onClick={() => setPlanning(true)}>
                  Plan
                </button>
                <button aria-pressed={!planning} onClick={() => setPlanning(false)}>
                  Progress ({missions.length})
                </button>
              </div>
            )
          )}
          <button className="icon-btn" onClick={close} aria-label="Close" title="Close">
            <X size={18} />
          </button>
        </div>
      )}
      {layout && !layout.editing ? (
        <ReuseLayout p={p} run={layout.run} edit={() => setLayout({ ...layout, editing: true })} />
      ) : !layout && planning && !editingJson && source?.kind === 'unavailable' ? (
        <div className="ms-empty">
          <h3>Proposal unavailable</h3>
          <p className="ms-muted" role="alert">
            {source.reason}
          </p>
          {source.task && (
            <button className="btn" onClick={() => open({ kind: 'task', id: source.task?.id })}>
              Open planning task
            </button>
          )}
        </div>
      ) : layout?.editing || (planning && !launched) ? (
        <Planner
          {...props}
          panel={layout ? { kind: 'missions' } : panel}
          source={layout ? undefined : source}
          layoutSlot={layout && layoutKey(p.id, layout.run)}
          exitDraft={layout ? backToProgress : props.exitGitHub}
          launched={(id) => {
            if (layout) return show(id)
            if (props.onGitHubLaunch) return props.onGitHubLaunch(id)
            if (source) setLaunched(id)
            show(id)
          }}
          display={display}
          editingJson={editingJson}
          setEditingJson={setEditingJson}
        />
      ) : (
        <Progress
          {...props}
          missions={missions}
          run={run}
          show={show}
          display={display}
          plan={() => setPlanning(true)}
          reuse={(id) => setLayout({ run: id, editing: false })}
        />
      )}
    </div>
  )
}

export default function Missions(props: DetailProps) {
  const { p, panel } = props
  if (panel.tab === 'schedules') return <ScheduleManager {...props} key={p.id} />
  if (panel.tab === 'scheduled') {
    return (
      <ScheduledReview {...props} key={JSON.stringify([p.id, panel.id, panel.scheduleRevision])}>
        {(session) => (
          <Planner
            {...props}
            panel={{ kind: 'missions', tab: 'scheduled' }}
            display={session.display}
            editingJson={session.editingJson}
            setEditingJson={session.setEditingJson}
            scheduled={session}
            launched={session.back}
            exitDraft={session.back}
          />
        )}
      </ScheduledReview>
    )
  }
  if (panel.github) {
    return (
      <GitHubDraft
        p={p}
        github={panel.github}
        open={props.open}
        close={props.close}
        key={githubDraftKey(p.id, panel.github)}
      >
        {(onGitHubLaunch, exitGitHub, run) =>
          run ? (
            <Workspace key={run} {...props} panel={{ kind: 'missions', id: run }} initialRun={run} />
          ) : (
            <Workspace {...props} onGitHubLaunch={onGitHubLaunch} exitGitHub={exitGitHub} />
          )
        }
      </GitHubDraft>
    )
  }
  const ref = panel.proposal
  const source = ref && resolveProposal(p, ref)
  const initialRun = panel.id || (source?.kind === 'launched' ? source.mission : undefined)
  const key = JSON.stringify([p.id, ref?.task, ref?.id, panel.tab, panel.id])
  return <Workspace key={key} {...props} source={source} initialRun={initialRun} />
}
