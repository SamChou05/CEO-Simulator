import { useId, useMemo, useState } from 'react'
import { BookmarkPlus, FileJson, LayoutTemplate, Trash2 } from 'lucide-react'
import { useLocalText } from '../localDrafts'
import { draftLimit, instantiate, readTemplates, validTurnLimit, type Plan, type Template } from './plan'

type Props = {
  project: string
  plan: Plan
  update: (next: Plan) => void
  reset: () => void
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

export default function Templates({ project, plan, update, reset, editJson }: Props) {
  const store = useLocalText('relay:missions:templates:' + project)
  const templates = useMemo(() => readTemplates(store.text), [store.text])
  const [mode, setMode] = useState<Mode>()
  const [id, setId] = useState('')
  const [name, setName] = useState('')
  const [message, setMessage] = useState('')
  const limitHint = useId()
  const selected = templates.find((t) => t.id === id)
  const conflict = templates.some((t) => t.name.toLowerCase() === name.trim().toLowerCase())
  const { goal, steps, turnLimit } = plan

  function show(next?: Mode) {
    setMode(next)
    setMessage('')
    setName('')
  }
  function save(list: Template[], text: string) {
    store.setText(JSON.stringify(list))
    setMode('browse')
    setMessage(text)
  }
  function confirm() {
    if (mode === 'clear') {
      reset()
      show()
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
        update(instantiate(selected))
        show()
      }
    }
  }

  return (
    <div className="ms-goals">
      <label className="ms-field ms-fill">
        Mission goal
        <input
          autoFocus
          required
          maxLength={4000}
          name="goal"
          value={goal}
          placeholder="What should the team deliver?"
          onChange={(e) => update({ ...plan, goal: e.target.value })}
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
            onChange={(e) => update({ ...plan, turnLimit: draftLimit(e.target.value) })}
          />
        </label>
        <button
          type="button"
          className="btn"
          data-workflow-json
          title="Edit, import or export workflow JSON"
          onClick={editJson}
        >
          <FileJson size={15} /> JSON
        </button>
        <button className="btn" aria-expanded={!!mode} onClick={() => show(mode ? undefined : 'browse')}>
          <LayoutTemplate size={15} /> Templates{templates.length ? ' (' + templates.length + ')' : ''}
        </button>
      </div>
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
                <button className="btn" onClick={() => show('save')}>
                  <BookmarkPlus size={14} /> Save as template
                </button>
                <button className="ms-link" onClick={() => show('clear')}>
                  Clear draft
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
                <span className="ms-fill">{promptFor(mode, selected)}</span>
              )}
              <button className="btn" onClick={() => show('browse')}>
                Cancel
              </button>
              <button
                className={mode === 'delete' || mode === 'clear' ? 'btn ms-danger' : 'btn primary'}
                onClick={confirm}
                disabled={mode === 'save' ? !name.trim() || conflict : mode !== 'clear' && !selected}
              >
                {labels[mode]}
              </button>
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
