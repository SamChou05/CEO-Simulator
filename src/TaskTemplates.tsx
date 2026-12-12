import { useMemo, useState } from 'react'
import { BookmarkPlus, ChevronRight, LayoutTemplate, Pencil, RefreshCw, Trash2 } from 'lucide-react'
import { useLocalText } from './localDrafts'

export type TaskContent = {
  title: string
  context: string
  files: string
  expected: string
  review: boolean
}
type Template = TaskContent & { id: string; name: string }
type Action = 'save' | 'update' | 'rename' | 'delete' | 'replace'

const starters: Omit<Template, 'files' | 'review'>[] = [
  {
    id: 'review',
    name: 'Review changes',
    title: 'Review the current changes for likely regressions.',
    context:
      'Inspect the diff and related tests. Prioritize behavior changes and missing coverage. Leave the code unchanged.',
    expected: 'Findings ordered by impact, with file references, verification steps and suggested fixes.',
  },
  {
    id: 'bug',
    name: 'Fix a bug',
    title: 'Reproduce and fix the reported bug.',
    context: 'Confirm the failure first. Keep the fix focused and add a regression test.',
    expected: 'Root cause, minimal fix, and test results from before and after the change.',
  },
  {
    id: 'coverage',
    name: 'Add test coverage',
    title: 'Add tests for the most important uncovered behaviors.',
    context:
      'Follow existing test conventions. Cover edge cases and failure paths. Avoid changes to production behavior.',
    expected: 'Focused tests, the commands used to verify them, and a short summary of remaining gaps.',
  },
  {
    id: 'plan',
    name: 'Plan a feature',
    title: 'Break the feature into independently verifiable tasks.',
    context:
      'Read the project brief and inspect existing patterns. Identify dependencies, ownership, affected files, and decisions that need my input. Do not edit files or start work.',
    expected: 'A proposed sequence of tasks with acceptance criteria and a test plan.',
  },
]

function readSaved(raw: string): Template[] {
  if (!raw) return []
  try {
    const rows = JSON.parse(raw)
    return Array.isArray(rows)
      ? rows.filter(
          (row) =>
            row &&
            typeof row.review === 'boolean' &&
            ['name', 'id', 'title', 'files', 'expected', 'context'].every(
              (field) => typeof row[field] === 'string',
            ),
        )
      : []
  } catch {
    return []
  }
}

export function TaskTemplates({
  project,
  content,
  apply,
  scopePending = false,
}: {
  project: string
  content: TaskContent
  apply: (next: TaskContent) => void
  scopePending?: boolean
}) {
  const store = useLocalText('relay:templates:' + project)
  const saved = useMemo(() => readSaved(store.text), [store.text])
  const [choice, setChoice] = useState('')
  const [action, setAction] = useState<Action>()
  const [name, setName] = useState('')
  const [feedback, setFeedback] = useState('')
  const custom = saved.find((t) => t.id === choice)
  const builtIn = starters.find((t) => t.id === choice)
  const selected = custom || (builtIn ? { ...builtIn, files: '', review: content.review } : undefined)
  const changesReview = custom && custom.review !== content.review
  const hasFields = [content.title, content.expected, content.context, content.files].some(Boolean)
  const nameEntry = action === 'save' || action === 'rename'
  const conflict =
    nameEntry &&
    [...starters, ...saved].some(
      (t) => (action !== 'rename' || t.id !== choice) && t.name.toLowerCase() === name.trim().toLowerCase(),
    )
  const hasGoal = !!content.title.trim()
  const writesFields = action === 'save' || action === 'update'
  const blocked = (nameEntry && (!name.trim() || !!conflict)) || (writesFields && (!hasGoal || scopePending))

  function start(kind?: Action) {
    setFeedback('')
    setAction(kind)
    setName(kind === 'rename' ? custom?.name || '' : '')
  }
  function fill() {
    if (!selected) return
    const { title, context, expected, files, review } = selected
    apply({ title, context, expected, files, review })
    setAction(undefined)
    setFeedback('Template applied. Edit any field before assigning.')
  }
  function confirm() {
    // Enter in the name field also confirms. Recheck in case the scope
    // changed while a template action was open.
    if (blocked) return
    if (action === 'replace') return fill()
    const title = name.trim()
    if (action === 'save') {
      const template = { ...content, name: title, id: crypto.randomUUID() }
      store.setText(JSON.stringify([template, ...saved]))
      setChoice(template.id)
      setFeedback('Template saved.')
    } else if (custom && action === 'delete') {
      store.setText(JSON.stringify(saved.filter((t) => t.id !== choice)))
      setChoice('')
      setFeedback('Template deleted. Task fields are unchanged.')
    } else if (custom && (action === 'rename' || action === 'update')) {
      const changes = action === 'rename' ? { name: title } : content
      store.setText(JSON.stringify(saved.map((t) => (t.id === choice ? { ...t, ...changes } : t))))
      setFeedback(action === 'rename' ? 'Template renamed.' : 'Template updated.')
    }
    setAction(undefined)
  }
  const submitLabel =
    action === 'replace'
      ? 'Replace fields'
      : action === 'save'
        ? 'Save template'
        : action === 'rename'
          ? 'Rename template'
          : action === 'delete'
            ? 'Delete template'
            : 'Update template'
  return (
    <div className="rd-stack rd-tight rd-templates">
      <div className="rd-inline">
        <LayoutTemplate size={15} />
        <select
          className="rd-fill"
          aria-label="Task template"
          value={choice}
          onChange={(e) => {
            setChoice(e.target.value)
            start()
          }}
        >
          <option value="">Task templates</option>
          {saved.length > 0 && (
            <optgroup label="Saved for this project">
              {saved.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </optgroup>
          )}
          <optgroup label="Built-in">
            {starters.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </optgroup>
        </select>
        {selected && (
          <button
            type="button"
            className="rd-btn rd-mini"
            onClick={() => (hasFields || changesReview ? start('replace') : fill())}
          >
            Use template
            <ChevronRight size={13} />
          </button>
        )}
        {!selected && (
          <button type="button" className="rd-link" disabled={scopePending} onClick={() => start('save')}>
            <BookmarkPlus size={14} />
            Save as template
          </button>
        )}
      </div>
      {selected && !action && (
        <div className="rd-inline rd-wrap">
          <button type="button" className="rd-link" disabled={scopePending} onClick={() => start('save')}>
            <BookmarkPlus size={13} />
            Save as new
          </button>
          {custom && (
            <>
              <button
                type="button"
                className="rd-link"
                disabled={scopePending}
                onClick={() => start('update')}
              >
                <RefreshCw size={12} />
                Update
              </button>
              <button type="button" className="rd-link" onClick={() => start('rename')}>
                <Pencil size={12} />
                Rename
              </button>
              <button type="button" className="rd-link rd-warn" onClick={() => start('delete')}>
                <Trash2 size={12} />
                Delete
              </button>
            </>
          )}
        </div>
      )}
      {scopePending && (!action || writesFields) && (
        <span className="rd-muted" role="status">
          Confirm or clear the file scope below to save or update templates.
        </span>
      )}
      {action && (
        <div className="rd-box rd-tight">
          {nameEntry && (
            <label className="rd-field">
              Template name
              <input
                placeholder="Name this template"
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    if (!e.nativeEvent.isComposing) confirm()
                  }
                }}
              />
            </label>
          )}
          <span className="rd-muted">
            {action === 'delete'
              ? 'Delete “' + custom?.name + '” from this project? Existing tasks stay unchanged.'
              : action === 'update'
                ? 'Replace “' + custom?.name + '” with the fields in this task?'
                : action === 'replace'
                  ? 'Replace the goal, context, expected result and file scope?'
                  : action === 'save'
                    ? 'Saves task fields and review preference for this project in this browser. The assignee and dependencies stay separate.'
                    : 'Only the template name will change.'}
          </span>
          {action === 'replace' && changesReview && (
            <span className="rd-muted">
              This template turns result review {custom.review ? 'on' : 'off'} for this task.
            </span>
          )}
          {conflict && <span className="rd-muted rd-warn">This name is already in use.</span>}
          {!hasGoal && writesFields && <span className="rd-muted">Enter a goal below first.</span>}
          <div className="rd-inline">
            <button className="rd-btn rd-mini" type="button" onClick={() => start()}>
              Cancel
            </button>
            <button
              className={(action === 'delete' ? 'rd-danger' : 'rd-primary') + ' rd-mini'}
              type="button"
              disabled={blocked}
              onClick={confirm}
            >
              {submitLabel}
            </button>
          </div>
        </div>
      )}
      {(feedback || store.temporary) && (
        <span className="rd-muted" role="status">
          {store.temporary ? 'Browser storage unavailable. Changes last until this page closes.' : feedback}
        </span>
      )}
    </div>
  )
}
