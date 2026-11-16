import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { BookmarkPlus, FileJson, LayoutTemplate, Trash2 } from 'lucide-react'
import type { Project } from '../types'
import { ReviewStarter } from './ReviewStarter'
import { useMissionText } from './useMissionText'
import { draftLimit, instantiate, readTemplates, validTurnLimit, type Plan, type Template } from './plan'

type Props = {
  process?: ReactNode
  decisions?: ReactNode
  schedule?: (templateId?: string) => void
  project: Project
  proposal: boolean
  plan: Plan
  update: (next: Plan, input?: string) => boolean
  reset: () => boolean
  current: () => boolean
  editJson: () => void
}
type Mode = 'browse' | 'save' | 'load' | 'delete' | 'update' | 'clear'
const limitHelp =
  'All stages share this lifetime limit, including retries and delegated work. New turns wait at the cap. Blank or 0 means no mission cap. Project limits still apply.'
const labels = {
  save: 'Save template',
  load: 'Load template',
  update: 'Update template',
  delete: 'Confirm deletion',
  clear: 'Confirm clear',
}

function promptFor(mode: Mode, selected?: Template) {
  if (mode === 'clear')
    return 'Clear the current plan? Saved templates and launched missions will stay unchanged.'
  if (!selected) return 'This template is unavailable.'
  if (mode === 'load')
    return 'Replace your draft with “' + selected.name + '”? This clears the mission turn limit.'
  if (mode === 'delete') return 'Delete “' + selected.name + '” from this browser?'
  return 'Replace “' + selected.name + '” with the current plan?'
}

export default function Templates({
  process,
  decisions,
  schedule,
  project,
  proposal,
  plan,
  update,
  current,
  reset,
  editJson,
}: Props) {
  const goalInput = useRef<HTMLInputElement>(null)
  const store = useMissionText('relay:missions:templates:' + project.id)
  const templates = useMemo(() => readTemplates(store.text), [store.text])
  const [panel, setPanel] = useState<{ mode: Mode; plan: Plan; template?: Template }>()
  const pinned = !!plan.decisionRefs?.length
  const mode = pinned ? undefined : panel?.mode
  useEffect(() => {
    if (pinned) setPanel(undefined)
  }, [pinned])
  const [id, setId] = useState('')
  const [name, setName] = useState('')
  const [message, setMessage] = useState('')
  const limitHint = useId()
  const selected = templates.find((t) => t.id === id)
  const conflict = templates.some((t) => t.name.toLowerCase() === name.trim().toLowerCase())
  const { goal, steps, turnLimit } = plan
  // A template update keeps its ID. Do not let a prompt for an older copy
  // confirm an operation on the new contents, even with the same name.
  const stale =
    panel &&
    mode !== 'browse' &&
    ((mode !== 'delete' && panel.plan !== plan) ||
      ((mode === 'load' || mode === 'update' || mode === 'delete') && panel.template !== selected))

  function show(next?: Mode) {
    setPanel(next && { mode: next, plan, template: selected })
    setMessage('')
    if (next !== 'save' || mode !== 'save') setName('')
  }
  function save(list: Template[], text: string) {
    store.setText(JSON.stringify(list))
    show('browse')
    setMessage(text)
  }
  function confirm() {
    if (pinned || stale) return
    if ((mode !== 'delete' && !current()) || (mode !== 'clear' && !store.current())) {
      setMessage('The draft or template list changed. Check it before trying again.')
      return
    }
    if (mode === 'clear') {
      if (reset()) show()
    } else if (mode === 'save' && name.trim() && !conflict) {
      const entry = { id: crypto.randomUUID(), name: name.trim(), goal, steps }
      setId(entry.id)
      save([entry, ...templates], 'Template saved.')
    } else if (selected) {
      if (mode === 'delete') {
        save(
          templates.filter((v) => v !== selected),
          'Template deleted. Your draft is unchanged.',
        )
        setId('')
      } else if (mode === 'update') {
        save(
          templates.map((v) => (v === selected ? { ...v, goal, steps } : v)),
          'Template updated.',
        )
      } else if (mode === 'load') {
        if (update(instantiate(selected))) show()
      }
    }
  }

  return (
    <div className="ms-goals">
      <label className="ms-field ms-fill">
        Mission goal
        <input
          ref={goalInput}
          autoFocus
          required
          maxLength={4000}
          name="goal"
          value={goal}
          placeholder="What should the team deliver?"
          onChange={(e) => update({ ...plan, goal: e.target.value }, e.target.value)}
        />
      </label>
      <div className="ms-row ms-goal-actions">
        <label className="ms-field ms-run-limit">
          Turn limit
          <input
            name="turnLimit"
            inputMode="numeric"
            aria-label="Mission turn limit"
            aria-describedby={limitHint}
            aria-invalid={!validTurnLimit(turnLimit)}
            title={limitHelp}
            placeholder="No limit"
            value={turnLimit ?? ''}
            onChange={(e) => update({ ...plan, turnLimit: draftLimit(e.target.value) }, e.target.value)}
          />
        </label>
        {!process && (
          <>
            <button
              type="button"
              className="btn"
              data-workflow-json
              disabled={pinned}
              title="Edit, import or export workflow JSON"
              onClick={editJson}
            >
              <FileJson size={15} /> JSON
            </button>
            <button
              disabled={pinned}
              className="btn"
              aria-expanded={!!mode}
              onClick={() => show(mode ? undefined : 'browse')}
            >
              <LayoutTemplate size={15} /> Templates{templates.length ? ' (' + templates.length + ')' : ''}
            </button>
          </>
        )}
        {decisions}
      </div>
      {process}
      {!process && pinned && (
        <p className="ms-muted ms-limit-hint">
          Remove required decisions before using workflow JSON, templates or scheduled reviews.
        </p>
      )}
      <p id={limitHint} className="ms-muted ms-limit-hint" hidden={turnLimit === undefined}>
        {limitHelp}
      </p>
      {mode && (
        <section className="ms-templates" aria-label="Workflow templates">
          {mode === 'browse' ? (
            <>
              <div className="ms-row ms-wrap">
                {!!templates.length && (
                  <>
                    <select
                      aria-label="Workflow template"
                      className="ms-fill"
                      value={selected?.id || ''}
                      onChange={(e) => {
                        setId(e.target.value)
                        setMessage('')
                      }}
                    >
                      <option value="">Choose a workflow</option>
                      {templates.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name} · {t.steps.length} {t.steps.length === 1 ? 'stage' : 'stages'}
                        </option>
                      ))}
                    </select>
                    {selected && (
                      <>
                        <button className="btn" onClick={() => show('load')}>
                          Load
                        </button>
                        <button className="btn" onClick={() => show('update')}>
                          Update
                        </button>
                        <button
                          className="icon-btn"
                          aria-label="Delete template"
                          title="Delete template"
                          onClick={() => show('delete')}
                        >
                          <Trash2 size={15} />
                        </button>
                      </>
                    )}
                  </>
                )}
                <ReviewStarter
                  p={project}
                  plan={plan}
                  update={update}
                  current={current}
                  applied={() => {
                    show()
                    queueMicrotask(() => goalInput.current?.focus())
                  }}
                />
                <button className="btn" onClick={() => show('save')}>
                  <BookmarkPlus size={14} /> Save as template
                </button>
                {schedule && (
                  <button type="button" className="btn" onClick={() => schedule(selected?.id)}>
                    {selected ? 'Schedule review' : 'Scheduled reviews'}
                  </button>
                )}
                <button className="ms-link" onClick={() => show('clear')}>
                  {proposal ? 'Restore proposal' : 'Clear draft'}
                </button>
              </div>
              <p className="ms-muted" role="status">
                {message ||
                  'Templates save this project’s goals, owners and stage settings in this browser. Mission turn limits stay with the run.'}
              </p>
            </>
          ) : (
            <div className="ms-row ms-wrap">
              {mode === 'save' ? (
                <label className="ms-field ms-fill">
                  Template name
                  <input
                    autoFocus
                    value={name}
                    placeholder="Name this workflow"
                    onChange={(e) => setName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) confirm()
                    }}
                  />
                  {conflict && (
                    <span className="ms-danger" role="alert">
                      A template already uses this name.
                    </span>
                  )}
                </label>
              ) : (
                !stale && (
                  <span className="ms-fill">
                    {proposal && mode === 'clear'
                      ? 'Restore the original proposal? This replaces your edits and clears the turn limit.'
                      : promptFor(mode, selected)}
                  </span>
                )
              )}
              {stale && (
                <span className="ms-fill ms-danger" role="alert">
                  {mode === 'save'
                    ? 'The plan changed. Check it before saving this template.'
                    : 'The plan or template changed. Reopen this action to confirm.'}
                </span>
              )}
              {!stale && message && <span role="alert">{message}</span>}
              <button className="btn" onClick={() => show('browse')}>
                Cancel
              </button>
              {stale && mode === 'save' && (
                <button className="btn" onClick={() => show('save')}>
                  Use updated plan
                </button>
              )}
              {!stale && (
                <button
                  className={mode === 'delete' || mode === 'clear' ? 'btn ms-danger' : 'btn primary'}
                  onClick={confirm}
                  disabled={mode === 'save' ? !name.trim() || conflict : mode !== 'clear' && !selected}
                >
                  {proposal && mode === 'clear' ? 'Confirm restore' : labels[mode]}
                </button>
              )}
            </div>
          )}
          {store.temporary && (
            <span className="ms-danger" role="status">
              Storage unavailable. Changes only last until the page closes.
            </span>
          )}
        </section>
      )}
    </div>
  )
}
