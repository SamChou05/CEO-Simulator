import { useLayoutEffect, useMemo, useState, type ReactNode } from 'react'
import type { DetailProps, GitHubRef } from '../types'
import { validateMissionSource } from '../../server/github/mission-source.mjs'
import { useMissionDraft } from './useMissionDraft'
import { readPlan, type MissionProject, type Plan } from './plan'
import { GitHubWorkflow } from './GitHubWorkflow'

export const githubDraftKey = (project: string, github: GitHubRef) =>
  'relay:missions:github:' + JSON.stringify([project, github.repo.toLowerCase(), github.kind, github.number])

type Props = Pick<DetailProps, 'close' | 'open'> & {
  p: MissionProject
  github: GitHubRef
  children: (launched: (id: string) => void, exit: () => void, run?: string) => ReactNode
}

// Only an explicit preparation can create an item-specific copy. A stale
// tab cannot replace an occupied slot simply by opening a GitHub item.
export function GitHubDraft({ p, github, close, open, children }: Props) {
  const key = githubDraftKey(p.id, github)
  const slot = useMissionDraft(key)
  const [editing, setEditing] = useState(false)
  const [run, setRun] = useState('')
  const [discard, setDiscard] = useState<string>()
  const [error, setError] = useState('')
  const plan = useMemo(() => readPlan(slot.text), [slot.text])
  const confirming = discard === slot.text
  useLayoutEffect(() => {
    if (discard && !confirming) setDiscard(undefined)
  }, [discard, confirming])
  const label = github.repo + ' · ' + (github.kind === 'issue' ? 'Issue' : 'PR') + ' #' + github.number

  function current() {
    if (slot.current()) return true
    setError('This draft changed in another tab. Reopen the GitHub item to review it.')
    return false
  }
  function prepare(next: Plan, stepId: string) {
    if (!current() || slot.text) return
    const source = validateMissionSource({ github, stepId }, next.steps)
    if (!source) return
    slot.setText(JSON.stringify({ ...next, source }))
    setEditing(true)
    setError('')
  }
  function remove() {
    if (!confirming || !current()) return
    slot.setText('')
    setDiscard(undefined)
    setEditing(false)
    setError('')
  }

  // Another tab can discard or replace a draft while this editor contains
  // unsaved JSON. Only an explicit exit should unmount the editor.
  if (run || editing) return children(setRun, () => setEditing(false), run || undefined)
  if (!slot.text && !error)
    return <GitHubWorkflow p={p} github={github} prepare={prepare} open={open} close={close} />
  return (
    <div className="missions">
      <div className="ms-empty">
        <h2>{label}</h2>
        {slot.text &&
          (plan ? (
            <>
              <h3>{plan.goal || 'Untitled mission'}</h3>
              <p className="ms-muted">
                {plan.steps.length} {plan.steps.length === 1 ? 'stage' : 'stages'} · Saved separately from
                your project draft
              </p>
            </>
          ) : (
            <p role="alert">This draft cannot be read. You can copy the saved text before discarding it.</p>
          ))}
        {!plan && slot.text && <textarea readOnly aria-label="Saved draft" value={slot.text} />}
        {error && (
          <p role="alert" className="ms-danger">
            {error}
          </p>
        )}
        {confirming && (
          <p>Discard this item’s draft? Saved workflows and launched missions stay unchanged.</p>
        )}
        <div className="ms-row ms-wrap">
          {plan && !confirming && (
            <button
              className="btn primary"
              onClick={() => {
                if (current()) setEditing(true)
              }}
            >
              Resume draft
            </button>
          )}
          {slot.text && (
            <button className="btn ms-danger" onClick={() => (confirming ? remove() : setDiscard(slot.text))}>
              {confirming ? 'Confirm discard' : 'Discard draft'}
            </button>
          )}
          {confirming ? (
            <button className="btn" onClick={() => setDiscard(undefined)}>
              Keep draft
            </button>
          ) : (
            <button className="btn" onClick={close}>
              Close
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
