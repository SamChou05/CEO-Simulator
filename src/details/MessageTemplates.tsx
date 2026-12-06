import { useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { BookmarkPlus, ChevronDown, LayoutTemplate, Trash2 } from 'lucide-react'
import { useLocalText } from '../localDrafts'
import { usePanel } from './context'
import { kinds } from './format'
import { DraftContext, type useDraftDecisions } from './DraftContext'
import './message-templates.css'

type Kind = 'message' | 'question' | 'handoff'
type Copy = { text: string; remaining?: string }
type Template = Copy & { name: string }

const starters: Record<Kind, Template[]> = {
  message: [
    {
      name: 'Trace a bug',
      text: 'Reproduce the issue and trace its cause. Suggest the smallest fix and a regression test.',
    },
    {
      name: 'Review changes',
      text: 'Review the diff for regressions. Rank findings by impact and include file and line references.',
    },
    {
      name: 'QA pass',
      text: 'Check the main flow, an empty state and a failure case. Share steps to reproduce any issues.',
    },
  ],
  question: [
    {
      name: 'Choose an approach',
      text: 'Which existing pattern should I follow here, and what trade-off matters most?',
    },
    {
      name: 'Review risks',
      text: 'What could break if we ship this change? Please point to the code behind your biggest concern.',
    },
    {
      name: 'QA coverage',
      text: 'Which edge case is still untested, and what should the expected behavior be?',
    },
  ],
  // A starter never invents an assignment result.
  handoff: [
    {
      name: 'Continue coding',
      text: '',
      remaining: 'Build on this result. Finish the smallest working change and add a focused test.',
    },
    {
      name: 'Review the result',
      text: '',
      remaining:
        'Check this result against the original goal. Report blockers first, with evidence and suggested fixes.',
    },
    {
      name: 'Verify the fix',
      text: '',
      remaining:
        'Repeat the original reproduction steps and check adjacent flows. Report the environment, expected outcome and actual result.',
    },
  ],
}

function read(raw: string, kind: Kind): Template[] | undefined {
  if (!raw) return []
  try {
    const rows = JSON.parse(raw)
    const names = new Set(starters[kind].map((t) => t.name.toLowerCase()))
    if (
      Array.isArray(rows) &&
      rows.every((row) => {
        if (typeof row?.name !== 'string' || !row.name.trim() || names.has(row.name.toLowerCase()))
          return false
        names.add(row.name.toLowerCase())
        return (
          typeof row.text === 'string' &&
          (row.remaining === undefined || (kind === 'handoff' && typeof row.remaining === 'string')) &&
          (row.text.trim() || row.remaining?.trim()) &&
          Object.keys(row).every((k) => ['name', 'text', 'remaining'].includes(k))
        )
      })
    )
      return rows
  } catch {
    // Keep the original storage untouched if this version cannot read it.
  }
}

const join = (before: string, after: string, append: boolean) =>
  append && before ? before + '\n\n' + after : after

export function MessageDraft({
  decisions,
  edit,
  kind,
  result,
  remaining,
  setRemaining,
  remainingField,
}: {
  decisions: ReturnType<typeof useDraftDecisions>
  edit: () => void
  kind: Kind
  result?: string
  remaining: string
  setRemaining: (text: string) => void
  remainingField: RefObject<HTMLTextAreaElement | null>
}) {
  const { panel, busy } = usePanel()
  const editor = useRef<HTMLTextAreaElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const id = useId()
  const [expanded, setExpanded] = useState(false)
  const [original] = useState(() => panel.messageDraft?.text ?? result ?? '')
  const [text, setText] = useState(original)
  const [history, setHistory] = useState<string[]>([])
  // Even an edited task report can contain paths or other private context.
  // Exclude the entire field until cleared or deliberately replaced.
  const [report, setReport] = useState(() => !!result && !panel.messageDraft)
  const handoff = kind === 'handoff'
  function apply(next: Copy, append: boolean) {
    if (busy) return
    if (next.text) {
      setHistory([])
      setText(join(text, next.text, append))
      if (!append) setReport(false)
    }
    if (handoff && next.remaining) setRemaining(join(remaining, next.remaining, append))
    setExpanded(false)
    const field = next.text ? editor.current : remainingField.current
    field?.focus()
  }
  return (
    <div
      className="rd-field message-draft"
      data-workspace-draft={text !== original || remaining ? kind : undefined}
      onKeyDown={(event) => {
        if (expanded && event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault()
          setExpanded(false)
          trigger.current?.focus()
        }
      }}
    >
      <div className="rd-inline rd-space">
        <label htmlFor={id}>{handoff ? 'Result' : kinds[kind]}</label>
        <button
          ref={trigger}
          type="button"
          className="rd-link"
          aria-expanded={expanded}
          aria-controls={expanded ? id + '-templates' : undefined}
          disabled={busy}
          onClick={() => setExpanded(!expanded)}
        >
          <LayoutTemplate size={14} /> Templates <ChevronDown size={13} />
        </button>
      </div>
      {expanded && (
        <TemplatePicker
          key={kind}
          id={id + '-templates'}
          kind={kind}
          text={text}
          remaining={handoff ? remaining : undefined}
          report={report}
          apply={apply}
        />
      )}
      <textarea
        id={id}
        ref={editor}
        autoFocus
        required
        rows={4}
        name="text"
        value={text}
        onChange={(e) => {
          setHistory([])
          setText(e.target.value)
          if (!e.target.value) setReport(false)
        }}
        placeholder={
          handoff
            ? 'What is ready to use?'
            : kind === 'question'
              ? 'What do you need to unblock the work?'
              : 'Share a finding or change of direction…'
        }
      />
      {decisions.warning(text)}
      {!expanded && (
        <DraftContext
          decisions={decisions}
          text={text}
          change={(next) => {
            edit()
            setHistory([...history, text])
            setText(next)
            editor.current?.focus()
          }}
          undo={
            !history.length
              ? undefined
              : () => {
                  edit()
                  setText(history[history.length - 1])
                  setHistory(history.slice(0, -1))
                  editor.current?.focus()
                }
          }
        />
      )}
    </div>
  )
}

function TemplatePicker({
  id,
  kind,
  text,
  remaining,
  report,
  apply,
}: Copy & {
  id: string
  kind: Kind
  report: boolean
  apply: (copy: Copy, append: boolean) => void
}) {
  const { p, busy } = usePanel()
  const store = useLocalText('relay:message-templates:' + kind + ':' + p.id)
  const saved = useMemo(() => read(store.text, kind), [store.text, kind])
  const builtIn = starters[kind]
  const [choice, choose] = useState('')
  const [action, setAction] = useState<'save' | 'delete' | 'replace'>()
  const [name, setName] = useState('')
  const [notice, setNotice] = useState('')
  const panel = useRef<HTMLDivElement>(null)
  const custom = saved?.find((row) => row.name === choice)
  const selected = custom ?? builtIn.find((row) => row.name === choice) ?? builtIn[0]
  const draft = { text: report ? '' : text, ...(remaining?.trim() && { remaining }) }
  const hasDraft = !!(draft.text.trim() || draft.remaining)
  const conflict = (selected.text && text) || (selected.remaining && remaining)
  const saving = action === 'save'
  const preview = saving ? draft : selected
  const duplicate = [...builtIn, ...(saved ?? [])].some(
    (t) => t.name.toLowerCase() === name.trim().toLowerCase(),
  )
  const canSave = saved && hasDraft && name.trim() && !duplicate && !busy
  // A change in another tab must never switch a pending confirmation to
  // different content, even when the new template has the same name.
  useLayoutEffect(() => {
    setAction(undefined)
  }, [store.text])
  useLayoutEffect(() => {
    panel.current
      ?.querySelector<HTMLElement>('input, select:enabled, button:enabled')
      ?.focus({ preventScroll: true })
    panel.current?.scrollIntoView({ block: 'nearest' })
  }, [action])
  function save() {
    if (!canSave || !saved) return
    const title = name.trim()
    store.setText(JSON.stringify([{ name: title, ...draft }, ...saved]))
    choose(title)
    setAction(undefined)
    setNotice('Template saved.')
  }
  return (
    <div
      className="rd-box message-templates"
      role="group"
      aria-label={kinds[kind] + ' templates'}
      ref={panel}
      id={id}
    >
      {saving ? (
        <>
          <label className="rd-field">
            Template name
            <input
              maxLength={60}
              autoComplete="off"
              value={name}
              disabled={busy}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
                e.preventDefault()
                save()
              }}
            />
          </label>
          {duplicate && (
            <span role="alert" className="rd-muted">
              Choose a different name.
            </span>
          )}
        </>
      ) : (
        <div className="rd-inline">
          <select
            aria-label={kinds[kind] + ' template'}
            value={selected.name}
            disabled={busy || !!action}
            onChange={(e) => {
              choose(e.target.value)
              setNotice('')
            }}
          >
            {!!saved?.length && (
              <optgroup label="Saved in this project">
                {saved.map(({ name }) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </optgroup>
            )}
            <optgroup label="Starters">
              {builtIn.map(({ name }) => (
                <option key={name}>{name}</option>
              ))}
            </optgroup>
          </select>
          {custom && !action && (
            <button
              className="rd-icon"
              type="button"
              aria-label="Delete template"
              title="Delete template"
              disabled={busy}
              onClick={() => setAction('delete')}
            >
              <Trash2 size={15} />
            </button>
          )}
        </div>
      )}
      <div className="rd-stack rd-tight template-preview">
        {preview.text && (
          <p className="rd-copy">
            {kind === 'handoff' && <strong>Result · </strong>}
            {preview.text}
          </p>
        )}
        {preview.remaining && (
          <p className="rd-copy">
            <strong>Remaining work · </strong>
            {preview.remaining}
          </p>
        )}
      </div>
      {saving && <p className="rd-muted">Only this text is saved for this project in this browser.</p>}
      {report && <p className="rd-muted">The linked result stays out of saved templates.</p>}
      {action === 'replace' && (
        <p>
          Replace{' '}
          {kind !== 'handoff'
            ? 'your ' + kind
            : selected.text && selected.remaining
              ? 'the result and remaining work'
              : selected.text
                ? 'the result'
                : 'remaining work'}
          ?
        </p>
      )}
      {action === 'delete' && <p>Remove this template from this browser?</p>}
      <div className="rd-inline rd-wrap">
        {action ? (
          <>
            <button type="button" className="rd-btn rd-mini" onClick={() => setAction(undefined)}>
              {saving ? 'Cancel save' : action === 'delete' ? 'Keep template' : 'Keep draft'}
            </button>
            {saving ? (
              <button type="button" className="rd-primary rd-mini" disabled={!canSave} onClick={save}>
                Save template
              </button>
            ) : action === 'delete' ? (
              <button
                type="button"
                className="rd-danger rd-mini"
                disabled={busy || !custom}
                onClick={() => {
                  if (!custom || !saved) return
                  store.setText(JSON.stringify(saved.filter((t) => t !== custom)))
                  choose('')
                  setAction(undefined)
                  setNotice('Template deleted.')
                }}
              >
                Confirm delete
              </button>
            ) : (
              <button
                type="button"
                className="rd-primary rd-mini"
                disabled={busy}
                onClick={() => apply(selected, false)}
              >
                Replace text
              </button>
            )}
          </>
        ) : (
          <>
            <button
              type="button"
              className="rd-btn rd-mini"
              disabled={busy}
              onClick={() => apply(selected, true)}
            >
              {conflict ? 'Append' : 'Use template'}
            </button>
            {conflict && (
              <button type="button" className="rd-link" disabled={busy} onClick={() => setAction('replace')}>
                Replace…
              </button>
            )}
            <button
              type="button"
              className="rd-link"
              disabled={busy || !saved || !hasDraft}
              onClick={() => {
                setName('')
                setNotice('')
                setAction('save')
              }}
            >
              <BookmarkPlus size={14} /> Save draft
            </button>
          </>
        )}
      </div>
      {!saved ? (
        <span role="alert" className="rd-muted">
          Saved templates couldn’t be read.
        </span>
      ) : store.temporary ? (
        <span role="status" className="rd-muted">
          Changes last only until this tab reloads.
        </span>
      ) : (
        notice && (
          <span role="status" className="rd-muted">
            {notice}
          </span>
        )
      )}
    </div>
  )
}
