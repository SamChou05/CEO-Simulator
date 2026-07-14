import { useId, useMemo, useRef, useState } from 'react'
import { ArrowRight, CircleDot, GitPullRequest, X } from 'lucide-react'
import { githubRef } from '../../server/github/ref.mjs'
import type { GitHubRef, Panel } from '../types'
import { instantiate, readTemplates, type MissionProject, type Plan, type Step, type Template } from './plan'
import { useMissionText } from './useMissionText'
import './missions.css'
import './githubWorkflow.css'

type Props = {
  p: MissionProject
  github: GitHubRef
  prepare: (plan: Plan, stepId: string) => void
  open: (panel: Panel) => void
  close: () => void
}

function savedWorkflows(text: string) {
  const rows = readTemplates(text)
  const byId = new Map<string, Template | null>()
  for (const row of rows) byId.set(row.id, byId.has(row.id) ? null : row)
  return rows.filter((row) => byId.get(row.id) === row)
}

// Keep run-specific fields out of the new plan even if added to browser storage.
function templateStep({ id, title, worker, context, expected, files, review, deps, codeDeps }: Step): Step {
  return { id, title, worker, context, expected, files, review, deps, codeDeps }
}

function StageChoices({
  p,
  template,
  recipient,
  choose,
}: {
  p: MissionProject
  template: Template
  recipient?: string
  choose: (id: string) => void
}) {
  const group = useId()
  const { goal, steps } = template
  const stages = (ids: string[]) =>
    (ids.length === 1 ? 'stage ' : 'stages ') +
    ids.map((id) => steps.findIndex((step) => step.id === id) + 1).join(', ')
  return (
    <>
      <div>
        <h3>Mission goal</h3>
        {goal.trim() ? <p>{goal}</p> : <p className="ms-danger">Add a mission goal before launch.</p>}
      </div>
      <fieldset className="ms-gh-stages">
        <legend>Which stage should receive the GitHub link?</legend>
        {steps.map((step, i) => {
          const owner = p.workers.find((w) => w.id === step.worker)
          const details = [
            step.deps.length ? 'After ' + stages(step.deps) : 'No prerequisites',
            step.codeDeps.length && 'Code required from ' + stages(step.codeDeps),
            step.review && 'Review required',
          ].filter(Boolean)
          return (
            <label key={step.id} className="ms-row">
              <input
                type="radio"
                name={group}
                value={step.id}
                checked={recipient === step.id}
                onChange={() => choose(step.id)}
              />
              <span className="ms-fill">
                <strong>
                  Stage {i + 1} · {step.title.trim() || 'Untitled'}
                </strong>
                {!step.title.trim() && <span className="ms-danger">Add a stage goal before launch.</span>}
                {owner && !owner.archived ? (
                  <span>
                    {owner.name}
                    {owner.role && ' · ' + owner.role}
                    {owner.branch && ' · ' + owner.branch}
                    {p.workers.some((w) => w.id !== owner.id && w.name === owner.name) &&
                      ' · ' + owner.id.slice(-6)}
                  </span>
                ) : (
                  <span className="ms-danger">
                    {owner ? owner.name + ' (archived)' : step.worker ? 'Owner unavailable' : 'Unassigned'}
                    {' · Choose an active owner in the draft.'}
                  </span>
                )}
                <span className="ms-muted">{details.join(' · ')}</span>
              </span>
            </label>
          )
        })}
      </fieldset>
    </>
  )
}

function Chooser({ p, github, prepare, open }: Props) {
  const key = 'relay:missions:templates:' + p.id
  const store = useMissionText(key)
  const workflows = useMemo(() => savedWorkflows(store.text), [store.text])
  const [selection, select] = useState<{ template: Template; recipient?: string }>()
  const [conflict, setConflict] = useState(false)
  const submitted = useRef(false)
  // An update can retain the same template ID, name and stage IDs.
  const template = selection && workflows.includes(selection.template) ? selection.template : undefined
  const index = template?.steps.findIndex((s) => s.id === selection?.recipient) ?? -1
  const stale = conflict || (selection && !template)

  function current() {
    // A persisted selection must still be readable, even if storage access changed.
    if (store.temporary) return store.current()
    try {
      return localStorage.getItem(key) === store.text
    } catch {
      return false
    }
  }

  function prepareDraft() {
    if (!template || index < 0 || submitted.current) return
    if (!current()) {
      select(undefined)
      setConflict(true)
      return
    }
    submitted.current = true
    const plan = instantiate({ goal: template.goal, steps: template.steps.map(templateStep) })
    select({ template })
    prepare(plan, plan.steps[index].id)
  }
  return (
    <>
      <div className="ms-gh-scroll">
        <div className="ms-gh-content">
          <div className="ms-templates">
            <strong>
              {github.repo} · {github.kind === 'pr' ? 'Pull request' : 'Issue'} #{github.number}
            </strong>
            <bdi className="ms-muted">
              https://github.com/{github.repo}/{github.kind === 'pr' ? 'pull' : 'issues'}/{github.number}
            </bdi>
            <p>Only the selected stage receives this link. No GitHub discussion is copied.</p>
          </div>
          {stale && (
            <p className="ms-danger" role="alert">
              Saved workflows changed or are unavailable. Review the current list before preparing a draft.
            </p>
          )}
          {store.temporary && <p role="status">These templates are only available in this tab.</p>}
          {workflows.length ? (
            <>
              <label className="ms-field">
                Workflow template
                <select
                  aria-label="Workflow template"
                  value={template?.id ?? ''}
                  onChange={(event) => {
                    const next = workflows.find((w) => w.id === event.currentTarget.value)
                    select(next && { template: next })
                    setConflict(false)
                  }}
                >
                  <option value="">Choose a saved workflow</option>
                  {workflows.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.name} · {row.steps.length} {row.steps.length === 1 ? 'stage' : 'stages'}
                    </option>
                  ))}
                </select>
              </label>
              {template && (
                <StageChoices
                  p={p}
                  template={template}
                  recipient={selection?.recipient}
                  choose={(recipient) => {
                    submitted.current = false
                    select({ template, recipient })
                  }}
                />
              )}
            </>
          ) : (
            <div className="ms-gh-empty">
              <h3>No saved workflows available</h3>
              <p>
                In the mission planner, add a goal and stages. Open <strong>Templates</strong> and choose{' '}
                <strong>Save as template</strong>. Return here to link this item.
              </p>
              <button type="button" className="btn" onClick={() => open({ kind: 'missions', tab: 'plan' })}>
                Open planner <ArrowRight size={14} />
              </button>
            </div>
          )}
        </div>
      </div>
      {workflows.length > 0 && (
        <div className="ms-footer ms-row ms-wrap">
          <p className="ms-muted ms-fill">
            No mission turn limit is inherited. Review the draft before launch.
          </p>
          <button type="button" className="btn primary" disabled={index < 0} onClick={prepareDraft}>
            Prepare draft <ArrowRight size={15} />
          </button>
        </div>
      )}
    </>
  )
}

export function GitHubWorkflow(props: Props) {
  const { p, close } = props
  let item: GitHubRef | undefined
  try {
    item = githubRef(props.github)
  } catch {
    // Reject a malformed panel without rendering an unverified URL.
  }
  const Icon = item?.kind === 'pr' ? GitPullRequest : CircleDot
  return (
    <section className="missions ms-gh-workflow" aria-label="Plan from GitHub">
      <div className="ms-row ms-head">
        <span className="ms-symbol">
          <Icon size={19} />
        </span>
        <div className="ms-fill">
          <h2>Plan from GitHub</h2>
          <p className="ms-muted ms-truncate">
            {p.name} · {p.demo ? 'Demo' : 'Live'}
          </p>
        </div>
        <button type="button" className="icon-btn" aria-label="Close" onClick={close}>
          <X size={18} />
        </button>
      </div>
      {item ? (
        <Chooser key={JSON.stringify([p.id, item])} {...props} github={item} />
      ) : (
        <p className="ms-empty ms-danger" role="alert">
          Invalid GitHub reference. Return to the issue or pull request.
        </p>
      )}
    </section>
  )
}

export default GitHubWorkflow
