import { useLayoutEffect, useRef, useState } from 'react'
import { ShieldCheck } from 'lucide-react'
import { missionChoices } from './missionChoices'
import { instantiate, readPlan, type MissionProject, type Plan, type Workflow } from './plan'
import { hasDecisionFields } from './workflowJson.mjs'
import { reuseStageLayout } from './reuseStages'
import { useMissionDraft } from './useMissionDraft'
import { measureFooter } from './measureFooter'
import './reuseLayout.css'

export const layoutKey = (project: string, run: string) =>
  'relay:missions:layout:' + JSON.stringify([project, run])

// Keep the separate draft source-free even after loading a browser template.
// Explicit edits to the new draft, including a new turn limit, stay with it.
export function standalonePlan(plan: Plan): Plan {
  if (hasDecisionFields(plan)) throw new Error('Required decisions need an ordinary manual plan.')
  const { missionId, goal, steps, turnLimit } = plan
  return {
    missionId,
    goal,
    turnLimit,
    steps: steps.map(({ id, title, worker, context, files, expected, review, deps, codeDeps }) => ({
      id,
      title,
      worker,
      context,
      files,
      expected,
      review,
      deps,
      codeDeps,
    })),
  }
}

function StageList({ steps }: Workflow) {
  const numbers = new Map(steps.map((s, i) => [s.id, i + 1]))
  const list = (ids: string[]) => ids.map((id) => numbers.get(id)).join(', ')
  return (
    <ol className="ms-layout-list" aria-label="Stages to copy">
      {steps.map((s, i) => (
        <li key={s.id}>
          <strong>Stage {i + 1}</strong>
          <span>
            {s.deps.length ? 'After ' + list(s.deps) : 'No prerequisites'}
            {!!s.codeDeps.length && ' · Code required from ' + list(s.codeDeps)}
          </span>
          {s.review && (
            <span className="ms-row">
              <ShieldCheck size={14} aria-hidden="true" /> Review required
            </span>
          )}
        </li>
      ))}
    </ol>
  )
}

type Props = { p: MissionProject; run: string; edit: () => void }

export default function ReuseLayout({ p, run, edit }: Props) {
  const key = layoutKey(p.id, run)
  const draft = useMissionDraft(key)
  const saved = readPlan(draft.text)
  const layout = reuseStageLayout(p, { project: p.id, mission: run })
  const selection = missionChoices(p.missions).find((row) => row.mission.id === run)
  const stages = selection?.mission.steps
  const versions = new Map(p.tasks.map((t) => [t?.id, t?.assignmentVersion]))
  const scope = JSON.stringify([
    run,
    selection?.mission.at,
    Array.isArray(stages) && stages.map((s) => [s?.id, s?.task, versions.get(s?.task)]),
    p.defaultReview,
    layout,
  ])
  const [seen, review] = useState(scope)
  const [discard, confirm] = useState<string>()
  const [error, setError] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)
  const stale = scope !== seen
  const confirming = discard !== undefined && discard === draft.text
  useLayoutEffect(() => {
    heading.current?.focus()
  }, [])
  useLayoutEffect(() => {
    if (stale) review('')
    if (!confirming) confirm(undefined)
    if (draft.text || stale) setError('')
  }, [stale, confirming, draft.text])

  async function create(button: HTMLButtonElement) {
    if (!layout.ok || stale || draft.text) return
    function reserve(temporary: boolean) {
      if (!button.isConnected || !layout.ok) return
      if (!draft.current()) return setError('The draft changed. Reopen the layout to check it.')
      const plan = instantiate(layout.workflow)
      if (draft.setText(JSON.stringify(plan), temporary)) edit()
    }
    // Do not queue an approval behind a write in another tab. On browsers
    // without a shared lock, keep creation local to this tab instead.
    try {
      if (!navigator.locks) return reserve(true)
      await navigator.locks.request(key, { ifAvailable: true }, (lock) => {
        if (lock) reserve(false)
        else setError('Another tab is creating a draft. Check the saved copy before continuing.')
      })
    } catch (error) {
      if (error instanceof DOMException && error.name === 'SecurityError') reserve(true)
      else setError('Unable to create a draft. Reopen the layout and try again.')
    }
  }
  return (
    <>
      <section className="ms-layout-scroll" aria-label="Layout review">
        <div className="ms-layout-content">
          <div>
            <h3 ref={heading} tabIndex={-1}>
              {selection?.name || 'Mission unavailable'}
            </h3>
            {selection && <p className="ms-muted">{selection.timestamp}</p>}
          </div>
          {draft.text ? (
            <>
              <p>A separate draft already exists for this run. Your main plan is unchanged.</p>
              {saved ? (
                <div className="ms-confirm">
                  <strong>{saved.goal.trim() || 'Untitled mission'}</strong>
                  <p className="ms-muted">
                    {saved.steps.length} {saved.steps.length === 1 ? 'stage' : 'stages'}
                    {draft.temporary && ' · Only in this tab until reload'}
                  </p>
                </div>
              ) : (
                <>
                  <p role="alert">
                    This draft cannot be read. Layouts cannot restore required decisions. Copy the text before
                    discarding it.
                  </p>
                  <textarea readOnly aria-label="Saved draft" value={draft.text} />
                </>
              )}
              {confirming && <p role="alert">Discard this separate draft and its edits?</p>}
            </>
          ) : layout.ok ? (
            <>
              <p>Copy the current stage order, dependencies and review requirements. Reviews start fresh.</p>
              <StageList {...layout.workflow} />
              <p>
                <strong>Choose new goals and owners.</strong> Instructions, file scope, success criteria,
                links, results, messages, approvals, permissions and the turn limit stay behind.
              </p>
              <p className="ms-muted">Your other drafts stay unchanged. Work starts only after launch.</p>
              {stale && (
                <p role="alert">
                  The layout or its assignments changed. Check the updated stages before creating a draft.
                </p>
              )}
            </>
          ) : (
            <p role="alert">{layout.reason}</p>
          )}
          {error && (
            <p className="ms-danger" role="alert">
              {error}
            </p>
          )}
        </div>
      </section>
      {(draft.text || layout.ok) && (
        <div className="ms-footer ms-row ms-wrap ms-layout-actions" ref={measureFooter}>
          {draft.text ? (
            confirming ? (
              <>
                <button className="btn" autoFocus onClick={() => confirm(undefined)}>
                  Keep draft
                </button>
                <button
                  className="btn ms-danger"
                  key="discard"
                  onClick={() => {
                    if (draft.current()) draft.setText('')
                    confirm(undefined)
                  }}
                >
                  Confirm discard
                </button>
              </>
            ) : (
              <>
                <button key="request" className="btn" onClick={() => confirm(draft.text)}>
                  Discard draft
                </button>
                {saved && (
                  <button
                    key="resume"
                    className="btn primary"
                    onClick={() => {
                      if (draft.current()) edit()
                    }}
                  >
                    Resume draft
                  </button>
                )}
              </>
            )
          ) : stale ? (
            <button
              className="btn"
              key="review"
              onClick={() => {
                review(scope)
                heading.current?.focus()
              }}
            >
              Review updated layout
            </button>
          ) : (
            <button key="create" className="btn primary" onClick={(e) => create(e.currentTarget)}>
              Create separate draft
            </button>
          )}
        </div>
      )}
    </>
  )
}
