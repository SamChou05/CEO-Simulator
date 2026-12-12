import { useLayoutEffect, useRef, useState } from 'react'
import { Pencil } from 'lucide-react'
import type { Project } from '../types'
import { usePanel } from './context'
import { Block } from './Panel'
import { date } from './format'

type Brief = Project['brief']
type Version = { revision: number; brief: Brief }
type Editor = Version & { base: Brief; previous: Version[] }

const fields = [
  ['goals', 'Goals', 'What should this project deliver?'],
  ['constraints', 'Constraints', 'When should agents ask for a decision?'],
  ['conventions', 'Conventions', 'Standards for implementation and testing'],
] as const

// Keep unfinished edits across drawer navigation in this tab only. Never
// publish a draft to other tabs or adopt a newer revision on its behalf.
const drafts = new Map<string, Editor>()
const pending = new Map<string, Promise<void>>()
const committed = new WeakSet<Editor>()
const differs = (a: Brief, b: Brief) => fields.some(([key]) => a[key] !== b[key])

function Content({ brief }: { brief: Brief }) {
  return (
    <div className="rd-stack">
      {fields.map(([key, label]) => (
        <Block key={key} label={label} text={brief[key] || 'No ' + key + ' yet.'} />
      ))}
    </div>
  )
}

function History({ versions }: { versions: Project['briefHistory'] }) {
  if (!versions?.length) return null
  return (
    <details className="rd-output">
      <summary>Version history · {versions.length}</summary>
      <div className="rd-stack rd-tight">
        {versions
          .slice()
          .reverse()
          .map(({ revision, at, brief }) => (
            <details className="rd-box rd-outline" key={revision}>
              <summary>
                v{revision}
                {at != null && ' · ' + date(at)}
              </summary>
              <Content brief={brief} />
            </details>
          ))}
      </div>
    </details>
  )
}

export function BriefEditor() {
  const { p, panel, foreground, busy, run } = usePanel()
  const scope = JSON.stringify([p.id, p.cwd, !!p.demo])
  const revision = p.briefRevision ?? 1
  // Take the revision and all three fields together. Live snapshots must
  // never replace even the untouched fields of an open form.
  const begin = (previous: Version[] = []): Editor => ({
    revision,
    base: p.brief,
    brief: p.brief,
    previous,
  })
  const [draft, setDraft] = useState<Editor | undefined>(() => {
    const saved = drafts.get(scope)
    if (saved) return saved
    if (!panel.id && !fields.some(([key]) => p.brief[key])) return begin()
  })
  const [saving, setSaving] = useState(() => pending.has(scope))
  const edit = useRef<HTMLButtonElement>(null)
  const goals = useRef<HTMLTextAreaElement>(null)
  const submit = useRef<HTMLButtonElement>(null)
  const comparison = useRef<HTMLDetailsElement>(null)
  const latest = useRef<HTMLButtonElement>(null)
  const focus = useRef<'switch' | 'save' | null>(null)
  const disabled = busy || saving || foreground === false
  const stale = draft && draft.revision !== revision
  const changed = draft && differs(draft.brief, draft.base)

  // A reopened or covered drawer can share the exact submitted draft.
  // Equivalent text from another tab is never a receipt for a local edit.
  function settle() {
    setSaving(false)
    setDraft((current) => (current && committed.has(current) ? undefined : current))
  }
  useLayoutEffect(() => {
    const request = pending.get(scope)
    if (!request) return settle()
    setSaving(true)
    void request.then(settle)
  }, [scope, foreground])

  useLayoutEffect(() => {
    if (!focus.current || busy || saving) return
    const submitted = focus.current === 'save'
    focus.current = null
    if (foreground === false || (submitted && document.activeElement !== document.body)) return
    const target = !draft ? edit : stale ? latest : submitted ? submit : goals
    target.current?.focus()
  }, [busy, saving, draft, foreground, stale])

  function update(next?: Editor) {
    if (next && (next.previous.length || differs(next.brief, next.base))) {
      drafts.set(scope, next)
    } else if (drafts.get(scope) === draft) drafts.delete(scope)
    setDraft(next)
  }

  function switchEditor(next?: Editor) {
    focus.current = 'switch'
    update(next)
  }

  async function save() {
    if (!draft || disabled || stale || !changed || pending.has(scope)) return
    focus.current = 'save'
    setSaving(true)
    const request = run('brief', { ...draft.brief, expectedRevision: draft.revision }).then((saved) => {
      if (!saved) return
      committed.add(draft)
      if (drafts.get(scope) === draft) drafts.delete(scope)
    })
    pending.set(scope, request)
    try {
      await request
    } finally {
      pending.delete(scope)
      settle()
    }
  }

  return (
    <>
      <div className="rd-inline rd-space rd-wrap">
        <div className="rd-stack rd-tight">
          <div className="rd-inline rd-wrap">
            <h3 className="rd-title">Shared context</h3>
            <span className="rd-pill">Brief v{revision}</span>
          </div>
          {p.briefUpdatedAt != null && <span className="rd-muted">Updated {date(p.briefUpdatedAt)}</span>}
        </div>
        {!draft && (
          <button
            className="rd-btn rd-mini"
            type="button"
            ref={edit}
            disabled={disabled}
            onClick={() => switchEditor(begin())}
          >
            <Pencil size={13} /> Edit
          </button>
        )}
      </div>
      <p className="rd-muted">New assignments include the brief and recent decisions.</p>
      {draft ? (
        <form
          className="rd-stack"
          aria-busy={saving}
          onSubmit={(event) => {
            event.preventDefault()
            void save()
          }}
        >
          {stale && !saving && (
            <div className="rd-box rd-callout">
              <p role="alert">
                The brief changed to v{revision}. Your draft below is based on v{draft.revision}.
              </p>
              <details ref={comparison}>
                <summary>View latest · v{revision}</summary>
                <Content brief={p.brief} />
              </details>
              {changed && <p>Editing the latest keeps this draft until you save or cancel.</p>}
              <button
                className="rd-btn"
                type="button"
                ref={latest}
                disabled={disabled}
                onClick={() => {
                  const { revision, brief, previous } = draft
                  switchEditor(begin(changed ? [{ revision, brief }, ...previous] : previous))
                }}
              >
                Edit latest
              </button>
            </div>
          )}
          {draft.previous.map(({ revision, brief }) => (
            <details className="rd-output" key={revision}>
              <summary>Your draft · v{revision}</summary>
              <Content brief={brief} />
            </details>
          ))}
          {fields.map(([key, label, placeholder]) => (
            <label className="rd-field" key={key}>
              {label}
              <textarea
                name={key}
                rows={3}
                ref={key === 'goals' ? goals : undefined}
                placeholder={placeholder}
                readOnly={disabled || stale}
                value={draft.brief[key]}
                onChange={(event) =>
                  update({ ...draft, brief: { ...draft.brief, [key]: event.target.value } })
                }
              />
            </label>
          ))}
          <div className="rd-inline">
            <button type="button" className="rd-btn" disabled={disabled} onClick={() => switchEditor()}>
              Cancel
            </button>
            {stale && !saving && (
              <button
                type="button"
                className="rd-btn"
                disabled={disabled}
                onClick={() => {
                  // With a phone keyboard open the warning can be above the visible fields.
                  const details = comparison.current
                  if (!details) return
                  details.open = true
                  details.querySelector('summary')?.focus()
                }}
              >
                Review v{revision}
              </button>
            )}
            <button
              type="submit"
              ref={submit}
              className="rd-primary rd-fill"
              disabled={disabled || stale || !changed}
            >
              Save brief
            </button>
            {saving && (
              <span className="rd-muted" role="status">
                Saving…
              </span>
            )}
          </div>
        </form>
      ) : (
        <Content brief={p.brief} />
      )}
      <History versions={p.briefHistory} />
    </>
  )
}
