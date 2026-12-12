import { useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  ArrowUp,
  Check,
  ChevronRight,
  CircleAlert,
  CircleHelp,
  ClipboardList,
  Clock3,
  GitBranch,
  Link2,
  ListChecks,
  Network,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Send,
  Square,
} from 'lucide-react'
import { Avatar } from '../Avatar'
import { DecisionChooser, DecisionRequirements } from '../decision-gates'
import { TaskTemplates } from '../TaskTemplates'
import { OpenWorker, ThreadList, Checkout, DelegationNotice } from './AgentRows'
import { RecoveryOption } from './RecoveryOption'
import { LinkedChecks } from '../preview/LinkedChecks'
import { ResultLinks } from './ResultLinks'
import { AttemptHistory } from '../TaskEvidence'
import { Proposal } from './Proposal'
import { ReferenceEditor, Reference, referenceError } from './Reference'
import { useFindingPicker, useFindingStatus } from './FindingReference'
import { TaskChecks } from '../checks/TaskChecks'
import { useGitHubAssignment } from '../github/Assignment'
import { deliveryLabel } from '../messageDelivery'
import { useFileReview } from '../FileReview'
import { useTaskDraft } from '../useTaskDraft'
import { delegatedWait } from '../attention/delegatedWait.mjs'
import { prerequisiteChoices } from './prerequisites'
import { by as byId, label as name } from '../model'
import { gateAction, workGate } from '../attention/workGate.mjs'
import type { Worker, Task } from '../types'
import { usePanel } from './context'
import { submit, value, Rich, Head, Footer, Block, Missing } from './Panel'
import { useIntentKey } from '../useIntentKey'
import { active, done, Status, TaskRow, Delegation, resumeTarget } from './TaskRows'

function DependencyChoice({
  task,
  form,
  assigned,
}: {
  task: Task
  form: ReturnType<typeof useTaskDraft>
  assigned?: Worker
}) {
  const { p, panel } = usePanel()
  const retained =
    !!task.parent &&
    task.parent === panel.id &&
    p.tasks.find((t) => t.id === panel.id)?.deps.includes(task.id)
  const noCode = task.planOnly || task.status === 'cancelled'
  const chosen = form.deps.includes(task.id)
  const requireCode = form.codeDeps.includes(task.id)
  const otherCheckout = (byId(p, task.worker)?.cwd || p.cwd) !== (assigned?.cwd || p.cwd)
  return (
    <div>
      <label className="rd-check">
        <input
          type="checkbox"
          name="deps"
          value={task.id}
          checked={chosen}
          disabled={retained}
          onChange={(e) => form.select(task.id, e.target.checked, requireCode)}
        />
        <span className="rd-fill">
          {task.title}
          <span className="rd-muted" style={{ display: 'block' }}>
            {name(p, task.worker)}
            {otherCheckout && ' · Different checkout'}
            {retained && ' · Required for lead review'}
          </span>
        </span>
        <Status task={task} />
      </label>
      {chosen && (
        <div className="rd-dep-options">
          <div className="rd-inline rd-wrap rd-tight">
            <label className="rd-check">
              <input
                type="radio"
                name={'condition-' + task.id}
                checked={!requireCode}
                onChange={() => form.select(task.id, true, false)}
              />
              Result available
            </label>
            <label className="rd-check">
              <input
                type="radio"
                name={'condition-' + task.id}
                checked={requireCode}
                onChange={() => form.select(task.id, true, true)}
                disabled={p.demo || noCode}
              />
              Code present
            </label>
          </div>
          <p className="rd-muted">
            {noCode
              ? task.planOnly
                ? 'A read-only plan provides a result only. Choose an implementation task to require code.'
                : 'The lead will receive the cancellation report. Select Result available to continue without code.'
              : p.demo
                ? 'Demo tasks share results only.'
                : requireCode
                  ? 'Requires a new commit in a clean checkout without overlapping work. ' +
                    (assigned?.name || 'The agent') +
                    ' must have that commit with matching files in a clean checkout. Relay won’t merge changes.'
                  : 'Share the result when complete. Files stay in their checkout.'}
          </p>
        </div>
      )}
    </div>
  )
}

export function TaskPanel() {
  const { p, panel, parentPanel, run, act, open, close, busy, foreground } = usePanel()
  const t = p.tasks.find((x) => x.id === panel.id)
  const parent = p.tasks.find((x) => x.id === (t?.parent || panel.source))
  const [previewChanged, setPreviewChanged] = useState(false)
  const [edit, setEdit] = useState(!panel.id || panel.tab === 'edit')
  const [review, setReview] = useState<{ intent: 'move' | 'cancel'; target: string }>()
  // A diff can describe uncommitted files found in this checkout only.
  // An unusual filename may be unsafe in comma-separated scope. The
  // reference still belongs to its source checkout when that field is empty.
  const gitReview = panel.evidenceKind === 'review'
  const checkoutOnly = !!panel.file || gitReview
  const fileOwner = byId(p, panel.worker)
  // The worker's recorded branch can lag a manual Git refresh. The path
  // is also what restricts this assignment to agents in the same checkout.
  const reviewCheckout = gitReview && !p.demo ? fileOwner?.cwd || p.cwd : undefined
  const people = p.workers.filter(
    (x) =>
      !x.archived &&
      x.id !== parent?.worker &&
      (!checkoutOnly || (x.cwd || p.cwd) === (fileOwner?.cwd || p.cwd)),
  )
  const copy = p.tasks.find((x) => x.id === panel.task)
  const source = t || copy
  const savedLink = t?.github || panel.github
  const draft = panel.reviewDraft
  const excerpt = !!(panel.file && panel.contextDraft && !draft && parentPanel?.kind !== 'git')
  const form = useTaskDraft(parentPanel, panel, {
    worker: panel.previewCheck
      ? panel.worker || ''
      : t?.worker || panel.worker || copy?.worker || people[0]?.id || '',
    deps: t?.deps || [],
    codeDeps: t?.codeDeps || [],
    decisionRefs: t?.decisionRefs || [],
    acceptedRefs: t?.decisionRefs || [],
    assignmentVersion: t?.assignmentVersion,
    github: savedLink,
    fileEvidence: panel.fileEvidence,
    evidence: source
      ? !t && (source.evidence?.kind === 'result' || source.evidence?.kind === 'finding')
        ? undefined
        : source.evidence
      : panel.evidenceKind === 'reply'
        ? panel.replySource && panel.contextDraft
          ? { kind: 'reply', text: panel.contextDraft, edited: false, source: panel.replySource }
          : undefined
        : panel.evidenceKind &&
            panel.evidenceKind !== 'result' &&
            panel.evidenceKind !== 'finding' &&
            panel.contextDraft
          ? { kind: panel.evidenceKind, text: panel.contextDraft, edited: false }
          : undefined,
    linked: !!savedLink,
    requireCheck: !!source?.requireCheck,
    checkGeneration: t?.checkGeneration ?? null,
    delegate: false,
    planOnly: !!source?.planOnly,
    content: {
      title:
        source?.title ||
        draft?.title ||
        (gitReview ? 'Review Git changes' : panel.file && !excerpt ? 'Review changes to ' + panel.file : ''),
      context: source?.context || draft?.context || (!panel.evidenceKind && panel.contextDraft) || '',
      files: source?.files || draft?.files || panel.file || '',
      expected: source?.expected || draft?.expected || '',
      review: source ? !!source.review : !!p.defaultReview,
    },
  })
  const intent = useIntentKey(form.attempts)
  const github = edit ? form.github : savedLink
  const githubAssignment = useGitHubAssignment(p, panel, form.linked)
  const { worker, setWorker, content, setContent } = form
  const stale = !!t && t.assignmentVersion !== form.assignmentVersion
  const locked = !!t && (active(t) || done(t) || t.checkRuns?.at(-1)?.status === 'running')
  const assigned = people.find((w) => w.id === worker)
  const slots = Math.max(0, (p.workerLimit || 0) - p.workers.filter((w) => !w.archived).length)
  const needsLead = form.planOnly && !assigned?.lead
  const blankGoal = !!content.title && !content.title.trim()
  // File names originate in the checkout. Only a reviewed scope belongs
  // alongside the user's instructions and in the public ownership list.
  const confirmScope = (panel.evidenceKind === 'files' || gitReview) && !!content.files.trim()
  const scopePending = confirmScope && form.confirmedScope !== content.files
  const referenceBlocked = edit && !!referenceError(form.evidence)
  const picker = useFindingPicker(edit && !t && !form.evidence, (evidence) => form.update({ evidence }))
  const finding = useFindingStatus(p, edit && !referenceBlocked ? form.evidence : undefined)
  const staleFinding = finding !== undefined && finding !== 'current' && (!t || worker !== t.worker)
  const invalidCodeGate =
    edit &&
    form.codeDeps.some((id) => {
      if (t?.codeDeps?.includes(id)) return false
      const producer = p.tasks.find((v) => v.id === id)
      return producer?.planOnly || producer?.status === 'cancelled'
    })
  const { dependencies, unavailable } = edit
    ? prerequisiteChoices(p.tasks, form.deps, t?.id, parent?.id)
    : { dependencies: [], unavailable: [] }
  const blocked =
    busy ||
    !assigned ||
    needsLead ||
    scopePending ||
    referenceBlocked ||
    picker.pending ||
    staleFinding ||
    invalidCodeGate ||
    unavailable.length > 0 ||
    blankGoal ||
    stale ||
    locked ||
    githubAssignment.blocked
  // A live update can invalidate the assignment without a local edit.
  // Revoke both an outstanding file read and a previously offered override.
  const fileReview = useFileReview(p, form, act, foreground !== false && !blocked)
  const submittedFrom = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (busy) return
    const target = submittedFrom.current
    submittedFrom.current = null
    // Re-enable keyboard retry after a failed save, without taking focus
    // back from someone who has navigated elsewhere.
    if (foreground !== false && target?.isConnected && document.activeElement === document.body)
      target.focus({ preventScroll: true })
  }, [busy, foreground])
  if (panel.id && !t) return <Missing />
  function save(fields: FormData) {
    if (blocked || fileReview.blocked || !value(fields, 'title')) return
    if (form.evidence?.kind === 'preview' && panel.previewCheck && !panel.previewCheck.current()) {
      setPreviewChanged(true)
      return
    }
    const direction =
      !form.planOnly && fields.has('delegate')
        ? 'Break this goal into independently verifiable tasks. Delegate with relay_delegate, then review the results and report what remains.'
        : ''
    const context = [value(fields, 'context'), direction].filter(Boolean).join('\n')
    const data = {
      worker,
      title: value(fields, 'title'),
      context,
      ...(form.evidence !== undefined && { evidence: form.evidence }),
      expected: value(fields, 'expected'),
      files: value(fields, 'files'),
      // A live snapshot can remove inputs between selection and submit.
      deps: form.deps,
      codeDeps: form.codeDeps,
      decisionRefs: form.decisionRefs,
      expectedDecisionRefs: t && form.acceptedRefs,
      expectedAssignmentVersion: t && form.assignmentVersion,
      ...(!p.demo && { requireCheck: form.requireCheck, expectedCheckGeneration: t && form.checkGeneration }),
      ...(github ? { github: form.linked ? github : null } : {}),
      ...githubAssignment.fields,
      review: form.planOnly || fields.has('review'),
      ...(!t && form.planOnly && { planOnly: true }),
    }
    fileReview.verify(() => {
      const payload = { ...data, id: t?.id, parent: parent?.id }
      const request = t ? payload : { ...payload, key: intent.keyFor(payload) }
      submittedFrom.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      run(t ? 'editTask' : 'task', request, () => {
        intent.clear()
        if (parent) open({ kind: 'task', id: parent.id })
        else close()
      })
    })
  }
  if (edit)
    return (
      <>
        <Head
          icon={<ListChecks size={19} />}
          title={t ? 'Edit task' : parent ? 'Delegate task' : 'New task'}
          detail={parent ? name(p, parent.worker) + ' · ' + parent.title : p.name}
        />
        {!people.length && checkoutOnly && fileOwner?.cwd ? (
          <div className="rd-body">
            <p>Restore the agent for this worktree to assign the task.</p>
            <OpenWorker id={fileOwner.id} />
          </div>
        ) : !people.length ? (
          <div className="rd-body">
            <p>
              {checkoutOnly
                ? 'Add an agent in the shared checkout to work on this file.'
                : 'Add an agent to own this task.'}
            </p>
            <button
              className="rd-primary"
              onClick={() =>
                open({
                  kind: 'worker',
                  file: panel.file,
                  evidenceKind: panel.evidenceKind,
                  onWorkerCreated: setWorker,
                })
              }
            >
              <Plus size={16} />
              Add agent
            </button>
          </div>
        ) : (
          <form className="rd-form" onSubmit={submit(save)} aria-busy={busy}>
            <div className="rd-body">
              <fieldset disabled={busy} style={{ display: 'contents' }}>
                {previewChanged && form.evidence?.kind === 'preview' && (
                  <p className="rd-box rd-callout" role="alert">
                    This preview check changed. Go back and review it before assigning, or remove the
                    reference to create an unlinked task.
                  </p>
                )}
                {stale && !busy && (
                  <div role="alert" className="rd-box rd-callout">
                    This assignment changed in another tab. Your draft is still here. Reloading replaces it
                    with the latest assignment.
                    <button type="button" className="rd-btn rd-mini" onClick={form.reload}>
                      Reload assignment
                    </button>
                  </div>
                )}
                {locked && !busy && (
                  <p className="rd-muted" role="status">
                    This assignment is no longer available to edit. Your draft is still here.
                  </p>
                )}
                <TaskTemplates
                  key={'templates:' + form.assignmentVersion}
                  project={p.id}
                  defaultReview={!!p.defaultReview}
                  content={content}
                  scopePending={scopePending}
                  apply={setContent}
                />
                <label className="rd-field">
                  Goal
                  <textarea
                    autoFocus
                    required
                    name="title"
                    rows={2}
                    placeholder="What should the agent accomplish?"
                    value={content.title}
                    onChange={(e) => setContent({ ...content, title: e.target.value })}
                    aria-invalid={blankGoal}
                  />
                  {blankGoal && (
                    <span className="rd-muted" role="alert">
                      Enter a goal before assigning this task.
                    </span>
                  )}
                </label>
                <label className="rd-field">
                  Assign to
                  <span className="rd-inline">
                    <Avatar skin={assigned?.skin} size={30} />
                    <select
                      disabled={!!t?.handoff}
                      value={assigned?.id || ''}
                      required
                      onChange={(e) => setWorker(e.target.value)}
                    >
                      {!assigned && (
                        <option value="" disabled>
                          Agent unavailable · Choose another
                        </option>
                      )}
                      <ThreadList workers={people} showBranch={!reviewCheckout} />
                    </select>
                  </span>
                  {checkoutOnly && (
                    <span className="rd-muted">
                      Showing agents in{' '}
                      {reviewCheckout ? (
                        <code className="rd-copy" dir="ltr">
                          {reviewCheckout}
                        </code>
                      ) : (
                        assigned?.branch || p.branch || 'this checkout'
                      )}
                      .
                    </span>
                  )}
                </label>
                {!p.demo && !parent && (form.planOnly || (!t && assigned?.lead)) && (
                  <div className="rd-stack rd-tight">
                    <label className="rd-check">
                      <input
                        type="checkbox"
                        checked={form.planOnly}
                        disabled={!!t}
                        onChange={(e) => form.update({ planOnly: e.target.checked, delegate: false })}
                      />
                      <span>Draft a mission for my review</span>
                    </label>
                    {form.planOnly && (
                      <span className="rd-muted">
                        The lead gets one read-only planning turn. You can edit the proposed stages and choose
                        when to launch.
                      </span>
                    )}
                    {form.planOnly && assigned?.codex && !assigned.managedDelegation && <DelegationNotice />}
                    {needsLead && (
                      <span role="alert" className="rd-muted">
                        Choose the project lead to draft this mission.
                      </span>
                    )}
                  </div>
                )}
                {!t && assigned?.lead && !p.demo && !form.planOnly && (
                  <div className="rd-stack rd-tight">
                    <label className="rd-check">
                      <input
                        type="checkbox"
                        name="delegate"
                        checked={form.delegate}
                        onChange={(e) => form.update({ delegate: e.target.checked })}
                        disabled={people.length === 1 && !slots}
                      />
                      <span>Ask {assigned.name} to plan and delegate this work</span>
                    </label>
                    <div className="rd-inline rd-wrap">
                      <span className="rd-muted rd-fill">
                        {slots
                          ? 'Can add up to ' + slots + ' more agent' + (slots === 1 ? '' : 's') + '.'
                          : people.length > 1
                            ? 'Can assign to existing teammates.'
                            : 'Raise the limit or add another agent first.'}
                      </span>
                      <button className="rd-link" type="button" onClick={() => open({ kind: 'settings' })}>
                        Agent limits
                        <ChevronRight size={13} />
                      </button>
                    </div>
                  </div>
                )}
                {github && (
                  <label className="rd-check">
                    <input
                      type="checkbox"
                      checked={form.linked}
                      onChange={(e) => form.update({ linked: e.target.checked })}
                    />
                    <span className="rd-fill rd-stack rd-tight">
                      <span>
                        Link to {github.repo} · {github.kind === 'pr' ? 'PR' : 'Issue'} #{github.number}
                      </span>
                      <span className="rd-muted">Changing the link leaves your context text intact.</span>
                    </span>
                  </label>
                )}
                {githubAssignment.notice}
                {picker.control}
              </fieldset>
              <ReferenceEditor
                findingStatus={finding}
                disabled={busy}
                evidence={form.evidence}
                onChange={(evidence) =>
                  form.update({ evidence, ...(!evidence && { fileEvidence: undefined }) })
                }
              />
              {staleFinding && finding !== 'checking' && (
                <span role="alert" className="rd-warn">
                  Remove this outdated reference before assigning it to an agent.
                </span>
              )}
              <fieldset disabled={busy} style={{ display: 'contents' }}>
                <label className="rd-field">
                  Context
                  <textarea
                    name="context"
                    rows={2}
                    placeholder="Constraints, links, or details for this task"
                    value={content.context}
                    onChange={(e) => setContent({ ...content, context: e.target.value })}
                  />
                </label>
                <label className="rd-field">
                  Expected result
                  <input
                    name="expected"
                    placeholder="Verified changes and a summary"
                    value={content.expected}
                    onChange={(e) => setContent({ ...content, expected: e.target.value })}
                  />
                </label>
                <label className="rd-field">
                  File scope
                  <input
                    name="files"
                    placeholder="src/auth, tests/session.test.ts"
                    value={content.files}
                    onChange={(e) => setContent({ ...content, files: e.target.value })}
                  />
                  <span className="rd-muted">
                    Separate files or folders with commas to flag overlapping work.
                  </span>
                </label>
                {confirmScope && (
                  <label className="rd-check">
                    <input
                      type="checkbox"
                      name="confirmScope"
                      checked={!scopePending}
                      onChange={(e) =>
                        form.update({ confirmedScope: e.target.checked ? content.files : undefined })
                      }
                    />
                    Use these paths as the assignment’s file scope and share them with the team
                  </label>
                )}
                <label className="rd-check">
                  <input
                    type="checkbox"
                    name="review"
                    disabled={form.planOnly}
                    checked={form.planOnly || content.review}
                    onChange={(e) => setContent({ ...content, review: e.target.checked })}
                  />
                  <span>
                    {form.planOnly
                      ? 'Mission proposals always require your review'
                      : 'Ask me to review the result before marking this task complete'}
                  </span>
                </label>
                {!p.demo && (
                  <>
                    <label className="rd-check">
                      <input
                        type="checkbox"
                        name="requireCheck"
                        checked={form.requireCheck}
                        onChange={(e) => form.update({ requireCheck: e.target.checked })}
                      />
                      <span>Require a passing check before starting</span>
                    </label>
                    {form.requireCheck && (
                      <span className="rd-muted">
                        After saving, open the task or Inbox to review and run a command in the assigned
                        agent’s clean Git checkout. Editing this task requires a fresh check.
                      </span>
                    )}
                  </>
                )}
                <DecisionChooser
                  key={'decisions:' + form.assignmentVersion}
                  p={p}
                  selected={form.decisionRefs}
                  onChange={(decisionRefs) => form.update({ decisionRefs })}
                />
                {unavailable.map(({ id, title, reason }) => (
                  <div className="rd-box rd-stack rd-tight" key={id} role="alert">
                    <strong>Prerequisite unavailable</strong>
                    <span>
                      {title} · {form.codeDeps.includes(id) ? 'Code present' : 'Result available'}
                    </span>
                    <span className="rd-muted">
                      {reason} Remove this prerequisite or wait for the dependency to change.
                    </span>
                    <button
                      type="button"
                      className="rd-btn rd-mini"
                      onClick={() => form.select(id, false, false)}
                    >
                      Remove prerequisite
                    </button>
                  </div>
                ))}
                {invalidCodeGate && !unavailable.length && (
                  <span role="alert" className="rd-muted">
                    A selected prerequisite cannot provide code. Choose Result available to continue.
                  </span>
                )}
                {dependencies.length > 0 && (
                  <details className="rd-deps" open={!!form.deps.length}>
                    <summary>
                      <Link2 size={15} />
                      Start after…
                      <ChevronRight size={14} />
                    </summary>
                    <div className="rd-choices">
                      {dependencies.map((v) => (
                        <DependencyChoice key={v.id} task={v} form={form} assigned={assigned} />
                      ))}
                    </div>
                  </details>
                )}
                {fileReview.notice}
              </fieldset>
            </div>
            <Footer
              disabled={blocked || fileReview.blocked}
              label={
                t ? 'Save changes' : form.planOnly ? 'Request plan' : parent ? 'Delegate task' : 'Assign task'
              }
              icon={t ? <Check size={15} /> : <ArrowRight size={15} />}
            >
              {busy && (
                <span className="rd-muted" role="status">
                  Saving…
                </span>
              )}
            </Footer>
          </form>
        )}
      </>
    )
  if (!t) return <Missing />
  const gate = workGate(p, t)
  const shared = !gate?.direct && delegatedWait(p, t)
  // These requests have dedicated controls below. Avoid linking back to
  // this same task or repeating an issue shown in the delegation section.
  const inline =
    gate &&
    (gate.direct
      ? gate.issue.kind === 'check' || gate.issue.kind === 'decision change' || !!gate.issue.proposalId
      : p.tasks.some((child) => child.parent === t.id && child.id === gate.issue.task))
  const action = !shared && gate && !inline && gateAction(p, gate)
  // The exchange review and the original question have different targets.
  // Keep the recipient and individual message visible while delivery is held.
  const peers = p.messages.filter(
    (m) =>
      m.task === t.id && m.from === t.worker && m.kind === 'question' && m.state !== 'acted' && !m.dismissed,
  )
  const deps = p.tasks.filter((v) => t.deps.includes(v.id) && v.parent !== t.id)
  const checking = t.checkRuns?.at(-1)?.status === 'running'
  const turn = byId(p, t.worker)?.run
  const target = {
    id: t.id,
    expectedWorker: t.worker,
    expectedAssignmentVersion: t.assignmentVersion,
    expectedStatus: t.status,
    expectedTurnId: turn?.task === t.id ? (turn.turn ?? null) : null,
  }
  const reviewed = JSON.stringify(target)
  const changed = !!review && review.target !== reviewed
  // A status change permanently invalidates an open confirmation, even if
  // the same worker or queue position is restored in a later snapshot.
  if (changed && review.target) setReview({ ...review, target: '' })
  const destinations = t.planOnly ? people.filter((w) => w.lead) : people
  const moving = review?.intent === 'move' && !changed
  const cancel = review?.intent === 'cancel' && !changed

  const editable = !checking && !active(t) && !done(t)
  const receipt =
    t.status === 'completed' &&
    p.issues.find(
      (issue) =>
        issue.task === t.id &&
        issue.worker === t.worker &&
        issue.kind === 'review' &&
        issue.closed === 'Accept result' &&
        issue.acceptance,
    )
  const queue = p.tasks.filter((x) => x.worker === t.worker && x.status === 'queued')
  return (
    <>
      <Head
        icon={<ClipboardList size={18} />}
        title="Task details"
        detail={p.name}
        actions={
          <>
            <button className="rd-btn rd-mini" onClick={() => open({ kind: 'task', task: t.id })}>
              Reuse task
            </button>
            {editable && (
              <button
                className="rd-btn rd-mini"
                onClick={() => {
                  form.reload()
                  setEdit(true)
                }}
              >
                <Pencil size={13} />
                Edit
              </button>
            )}
          </>
        }
      />
      <div className="rd-body">
        <div className="rd-inline rd-space">
          <OpenWorker id={t.worker} />
          <Status task={t} />
        </div>
        <h3 className="rd-title">{t.title}</h3>
        {github && (
          <button
            className="rd-link rd-wrap"
            type="button"
            onClick={() => open({ kind: 'github', github, worker: t.worker })}
          >
            <GitBranch size={14} />
            Open {github.repo} · {github.kind === 'pr' ? 'PR' : 'Issue'} #{github.number}
            <ChevronRight size={14} />
          </button>
        )}
        {action && (
          <button className="rd-row rd-callout" onClick={() => open(action.panel)}>
            <CircleAlert size={15} />
            <span className="rd-fill rd-stack rd-tight">
              <span className="rd-name">{action.label}</span>
              <span>{action.hint}</span>
            </span>
            <ChevronRight size={14} />
          </button>
        )}
        {shared && (
          <button className="rd-row" title="Open blocking task" onClick={() => open(shared.panel)}>
            <Clock3 size={15} />
            <span className="rd-fill rd-stack rd-tight">
              <span className="rd-name">{shared.text}</span>
              <span>{shared.blocker.title}</span>
              <span className="rd-muted">Relay will check again automatically.</span>
            </span>
            <ChevronRight size={14} />
          </button>
        )}
        {t.status === 'queued' && !gate && !shared && (
          <div className="rd-inline rd-wrap rd-box">
            <Clock3 size={15} />
            <span className="rd-fill">
              Queue position {queue.indexOf(t) + 1} of {queue.length}
            </span>
            {queue[0] !== t && (
              <button
                className="rd-btn rd-mini"
                disabled={busy}
                onClick={() => run('prioritize', { id: t.id, worker: t.worker })}
              >
                <ArrowUp size={14} />
                Move to front
              </button>
            )}
          </div>
        )}
        {byId(p, t.worker) && <Checkout worker={byId(p, t.worker)!} />}
        <TaskChecks p={p} task={t} act={act} focusRun={panel.tab === 'checks' ? panel.source : undefined} />
        {t.proposal ? (
          <Proposal task={t} />
        ) : t.planOnly ? (
          <span className="rd-muted">Read-only mission planning. Review is required before launch.</span>
        ) : null}
        {!(t.proposal && t.status === 'blocked') && (
          <DecisionRequirements
            p={p}
            task={t}
            open={open}
            busy={busy}
            onConfirm={
              editable
                ? (ref, revision) => {
                    run('confirmDecision', {
                      task: t.id,
                      id: ref.id,
                      previousRevision: ref.revision,
                      revision,
                    })
                  }
                : undefined
            }
          />
        )}
        {!p.demo && t.status === 'waiting' && !!t.codeDeps?.length && (
          <button
            type="button"
            className="rd-btn"
            onClick={() => open({ kind: 'codeReview', tab: 'consumer', id: t.id })}
          >
            <GitBranch size={15} />
            Inspect code prerequisites
          </button>
        )}
        {(t.waitReason || (!gate && t.status === 'waiting' && !!t.codeDeps?.length)) && (
          <div className="rd-box rd-callout">
            <span className="rd-name rd-inline">
              <Clock3 size={15} />
              Waiting for prerequisites
            </span>
            <span>
              {t.waitReason ||
                'Relay will check for the required commits when all prerequisite tasks finish.'}
            </span>
            {t.status === 'waiting' && !!t.codeDeps?.length && (
              <>
                <p>Once the required commits are in this checkout, recheck to start eligible work.</p>
                <button
                  className="rd-btn rd-mini"
                  disabled={busy}
                  onClick={() => run('recheck', { task: t.id })}
                >
                  <RefreshCw size={14} />
                  Recheck code
                </button>
              </>
            )}
          </div>
        )}
        {t.evidence?.kind !== 'result' && <Reference evidence={t.evidence} />}
        {t.context && <Block label="Context" text={t.context} />}
        {t.expected && <Block label="Expected result" text={t.expected} />}
        {t.review && <span className="rd-muted">Requires your review before dependent tasks can start.</span>}
        {t.files && <Block label="File scope" text={t.files} />}
        {parent && (
          <div className="rd-stack rd-tight">
            <span className="rd-name">Delegated from</span>
            <TaskRow task={parent} person />
          </div>
        )}
        <Delegation task={t} />
        {!!deps.length && (
          <div className="rd-stack rd-tight">
            <span className="rd-name">Prerequisites</span>
            {deps.map((v) => (
              <TaskRow
                task={v}
                key={v.id}
                person
                dependency={t.codeDeps?.includes(v.id) ? 'Requires code' : 'Result only'}
              />
            ))}
          </div>
        )}
        {!done(t) &&
          peers.map((m) => (
            <button className="rd-row" key={m.id} onClick={() => open({ kind: 'message', id: m.id })}>
              <CircleHelp size={15} />
              <span className="rd-fill">Waiting for {name(p, m.to)}</span>
              <ChevronRight size={14} />
            </button>
          ))}
        {t.result && (
          <div className="rd-box">
            <span className="rd-name">Result</span>
            <Rich text={t.result} />
            {receipt && (
              <button
                type="button"
                className="rd-link"
                onClick={() => open({ kind: 'issue', id: receipt.id })}
              >
                View review receipt <ChevronRight size={14} />
              </button>
            )}
          </div>
        )}
        {!p.demo && t.status === 'completed' && !t.planOnly && t.attempts?.length ? (
          <button
            type="button"
            className="rd-btn"
            onClick={() => open({ kind: 'codeReview', tab: 'producer', id: t.id })}
          >
            <GitBranch size={15} />
            Inspect code destinations
          </button>
        ) : null}
        <LinkedChecks p={p} task={t} open={open} />
        <ResultLinks task={t} />
        <AttemptHistory p={p} open={open} attempts={t.attempts} />
        <RecoveryOption task={t} />
        {t.status === 'completed' && t.result && !byId(p, t.worker)?.archived && (
          <button
            className="rd-btn"
            onClick={() => open({ kind: 'message', worker: t.worker, tab: 'handoff', task: t.id })}
          >
            <Send size={14} />
            Hand off result
          </button>
        )}
        {p.messages
          .filter((m) => m.task === t.id && m.kind === 'handoff')
          .map((m) => (
            <button className="rd-row" key={m.id} onClick={() => open({ kind: 'message', id: m.id })}>
              <Network size={15} />
              <span className="rd-fill">
                Handoff to {name(p, m.to)} · {deliveryLabel(m)}
              </span>
              <ChevronRight size={14} />
            </button>
          ))}
        {!done(t) && !checking && !(t.proposal && t.status === 'blocked') && (
          <div className="rd-stack">
            {changed && (
              <span role="status" className="rd-muted">
                The assignment changed. Review it again.
              </span>
            )}
            {moving && (
              <div className="rd-box">
                <label className="rd-field">
                  Reassign to
                  <select
                    value={!needsLead ? assigned?.id || '' : ''}
                    onChange={(e) => setWorker(e.target.value)}
                  >
                    {(!assigned || needsLead) && (
                      <option value="" disabled>
                        Choose an active agent
                      </option>
                    )}
                    <ThreadList workers={destinations} />
                  </select>
                </label>
                {active(t) && (
                  <p className="rd-muted">This interrupts the current assignment before it moves.</p>
                )}
                <button
                  className="rd-primary"
                  disabled={busy || !assigned || needsLead || t.worker === worker}
                  onClick={() => run('reassign', { ...target, worker }, close)}
                >
                  Reassign task
                </button>
              </div>
            )}
            {cancel ? (
              <div className="rd-box">
                <span>Cancel this task? Changes already made will stay in the repository.</span>
                <div className="rd-inline">
                  <button className="rd-btn rd-mini" onClick={() => setReview(undefined)}>
                    Keep task
                  </button>
                  <button
                    className="rd-danger rd-mini"
                    disabled={busy}
                    onClick={() => run('cancel', target, close)}
                  >
                    Confirm cancellation
                  </button>
                </div>
              </div>
            ) : (
              <div className="rd-inline rd-wrap">
                {!t.handoff && destinations.some((w) => w.id !== t.worker) && (
                  <button
                    className="rd-btn rd-mini"
                    onClick={() => setReview(moving ? undefined : { intent: 'move', target: reviewed })}
                  >
                    {moving ? 'Keep assignee' : 'Reassign'}
                  </button>
                )}
                {active(t) && (
                  <button
                    className="rd-btn rd-mini"
                    disabled={busy}
                    onClick={() => run('interrupt', { ...target, worker: t.worker }, close)}
                  >
                    <Square size={12} />
                    Interrupt
                  </button>
                )}
                <button
                  className="rd-link rd-warn"
                  onClick={() => setReview({ intent: 'cancel', target: reviewed })}
                >
                  Cancel task
                </button>
                <span className="rd-fill" />
                {p.demo && t.status === 'working' && (
                  <button
                    className="rd-primary rd-mini"
                    disabled={busy}
                    onClick={() => run('complete', { id: t.id }, close)}
                  >
                    <Check size={14} />
                    Complete demo task
                  </button>
                )}
                {['failed', 'interrupted'].includes(t.status) && (
                  <button
                    className="rd-primary rd-mini"
                    disabled={busy}
                    onClick={() => run('resume', { id: t.id, ...resumeTarget(t) }, close)}
                  >
                    <Play size={13} />
                    Resume
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </>
  )
}
