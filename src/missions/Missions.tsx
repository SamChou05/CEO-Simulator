import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { GitFork, Play, Plus, Target, X } from 'lucide-react'
import { useLocalText } from '../localDrafts'
import type { DetailProps } from '../types'
import { Flow, ViewPicker, type View } from './Flow'
import Progress from './Progress'
import WorkflowEditor from './WorkflowEditor'
import StageEditor from './StageEditor'
import Templates from './Templates'
import {
  blankStep,
  newPlan,
  problem,
  readPlan,
  removeStep,
  stageLimit,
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
  launched,
  editingJson,
  setEditingJson,
}: Props & {
  display: Display
  launched: (id: string) => void
  editingJson: boolean
  setEditingJson: (open: boolean) => void
}) {
  const draftKey = 'relay:missions:draft:' + p.id
  const draft = useLocalText(draftKey)
  const latest = useRef(draft.text)
  latest.current = draft.text
  const [empty] = useState(() => newPlan(p, panel.worker))
  const plan = useMemo(() => readPlan(draft.text) || empty, [draft.text, empty])
  const [selection, select] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  const root = useRef<HTMLDivElement>(null)
  const { steps } = plan
  const current = steps.find((s) => s.id === selection) || steps[0]
  const invalid = problem(plan, p.workers)
  const stages = steps.map((s) => ({ ...s, owner: p.workers.find((w) => w.id === s.worker && !w.archived) }))
  const full = steps.length >= stageLimit
  const offline = !p.demo && snapshot && (!snapshot.online || !snapshot.signedIn)
  const submitted = p.missions?.some((m) => m.id === plan.missionId)

  // Another window may have written before its storage event reached React.
  function isCurrentDraft() {
    if (latest.current !== draft.text) return false
    if (draft.temporary) return true
    try {
      return (localStorage.getItem(draftKey) ?? '') === draft.text
    } catch {
      return true
    }
  }

  // Recover from a lost response only for the exact revision that launched.
  useEffect(() => {
    if (submitted && !busy && !editingJson && isCurrentDraft()) {
      draft.setText('')
      launched(plan.missionId)
    }
  }, [submitted, busy, plan.missionId, editingJson])

  function update(next: Plan) {
    setError('')
    // Keep the operation ID across retries. Editing an in-flight plan in
    // another tab must produce a different revision before the reply arrives.
    const revision = next.missionId === plan.missionId ? { ...next, missionId: crypto.randomUUID() } : next
    draft.setText(JSON.stringify(revision))
  }
  function change(data: Partial<Step>) {
    // A stacked worker form can call back after a different tab replaced
    // this draft. Never apply the captured step to the newer workflow.
    if (!root.current) return
    if (!isCurrentDraft()) {
      setError('The draft changed while the agent form was open. Choose an owner in the updated plan.')
      return
    }
    update({ ...plan, steps: steps.map((s) => (s === current ? { ...s, ...data } : s)) })
  }
  function edit(id: string, field = 'title') {
    select(id)
    requestAnimationFrame(() => root.current?.querySelector<HTMLElement>('[name="' + field + '"]')?.focus())
  }
  function add(parallel: boolean) {
    if (full) return
    const next = blankStep(p)
    next.deps = parallel ? current.deps : [current.id]
    if (parallel) next.codeDeps = current.codeDeps
    update({ ...plan, steps: [...steps, next] })
    edit(next.id)
  }
  function remove() {
    const remaining = removeStep(steps, current.id)
    const neighbor = remaining[Math.max(0, steps.indexOf(current) - 1)]
    update({ ...plan, steps: remaining })
    edit(neighbor.id)
  }
  function focusProblem() {
    if (!invalid) return
    const field = !invalid.step ? 'goal' : invalid.step.title.trim() ? 'worker' : 'title'
    edit(invalid.step?.id || current.id, field)
  }
  async function launch() {
    if (invalid || submitted || sending.current || editingJson || !isCurrentDraft()) return
    sending.current = true
    setBusy(true)
    setError('')
    try {
      const { missionId, goal, steps } = plan
      await act('launchMission', { missionId, goal, steps })
      if (!root.current) return
      if (isCurrentDraft()) draft.setText('')
      launched(missionId)
    } catch (e) {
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
        back={() => {
          setEditingJson(false)
          requestAnimationFrame(() =>
            root.current?.querySelector<HTMLElement>('[data-workflow-json]')?.focus(),
          )
        }}
        apply={(next) => {
          if (!isCurrentDraft()) return
          update(next)
          setEditingJson(false)
          const missing = next.steps.find((step) => !step.worker)
          edit(missing?.id || next.steps[0].id, missing ? 'worker' : 'goal')
        }}
      />
    )
  }
  return (
    <>
      <div ref={root} className="ms-plan" inert={busy}>
        <Templates
          project={p.id}
          plan={plan}
          update={update}
          editJson={() => setEditingJson(true)}
          reset={() => update(newPlan(p, panel.worker))}
        />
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
            <Flow stages={stages} selected={current.id} choose={edit} view={display.view} />
            <p className="ms-caption ms-muted">
              {full
                ? 'This plan has reached the 50-stage limit.'
                : steps.length === 1
                  ? 'Add a stage to run after this one, or add a parallel stage to start alongside it.'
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
      <div className="ms-row ms-footer">
        <div className="ms-fill">
          {error && (
            <p className="ms-danger" role="alert">
              {error}
            </p>
          )}
          {invalid ? (
            <button className="ms-link" onClick={focusProblem}>
              {invalid.message}
            </button>
          ) : (
            <strong>
              {steps.length} {steps.length === 1 ? 'stage' : 'stages'} ·{' '}
              {steps.filter((s) => !s.deps.length).length} with no prerequisites
            </strong>
          )}
          <p className="ms-muted">
            {p.paused
              ? 'Project paused. Tasks will queue until you resume.'
              : offline
                ? 'Codex offline. Tasks will queue until you reconnect.'
                : p.demo
                  ? 'Demo tasks use no model calls.'
                  : 'Live tasks can use Codex credits.'}
          </p>
          {draft.temporary && (
            <span className="ms-danger">Draft storage unavailable. Changes last until the page closes.</span>
          )}
        </div>
        <button className="btn primary" disabled={!!invalid || busy || submitted} onClick={launch}>
          <Play size={15} /> {busy ? 'Launching…' : 'Launch mission'}
        </button>
      </div>
    </>
  )
}

function Workspace(props: Props) {
  const { p, panel, close } = props
  const missions = p.missions || []
  const [planning, setPlanning] = useState(panel.tab === 'plan' || (!panel.id && !missions.length))
  const [run, setRun] = useState(panel.id || missions[0]?.id)
  const [view, change] = useState<View>('graph')
  const [editingJson, setEditingJson] = useState(false)
  const scroller = useRef<HTMLDivElement>(null)
  // The phone layout scrolls the entire panel. Only reset when switching
  // views or runs, so returning from a stacked task panel keeps its position.
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0
  }, [planning, run, editingJson])
  const display = { view, change }
  function show(id: string) {
    setRun(id)
    setPlanning(false)
  }
  return (
    <div className="missions" ref={scroller}>
      {!editingJson && (
        <div className="ms-row ms-head">
          <span className="ms-symbol">
            <Target size={20} />
          </span>
          <div className="ms-fill">
            <h2>Missions</h2>
            <p className="ms-muted ms-truncate">
              {p.name} · {p.demo ? 'Demo' : 'Live'}
            </p>
          </div>
          <div className="ms-switch" role="group" aria-label="Missions">
            <button aria-pressed={planning} onClick={() => setPlanning(true)}>
              Plan
            </button>
            <button aria-pressed={!planning} onClick={() => setPlanning(false)}>
              Progress ({missions.length})
            </button>
          </div>
          <button className="icon-btn" onClick={close} aria-label="Close" title="Close">
            <X size={18} />
          </button>
        </div>
      )}
      {planning ? (
        <Planner
          {...props}
          launched={show}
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
        />
      )}
    </div>
  )
}

export default function Missions(props: DetailProps) {
  return <Workspace key={[props.p.id, props.panel.id, props.panel.tab].join('|')} {...props} />
}
