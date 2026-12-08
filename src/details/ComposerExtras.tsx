import { useId, useState, type KeyboardEvent } from 'react'
import { ArrowUpRight, Files, Plus, SquareSlash, Trash2, X } from 'lucide-react'
import { useLocalText, type useChatDraft } from '../localDrafts'
import './composer-extras.css'

type Draft = ReturnType<typeof useChatDraft>
type Entry = Draft['parked'][number]

// Only classify a completed response. Never paste agent-supplied instructions
// into the editor or start an extra turn to generate a suggestion.
function followUp(reply: string) {
  if (/\b(failed|failing|error|couldn['’]t|unable|blocked)\b/i.test(reply))
    return 'Explain the blocker and suggest the smallest safe next step.'
  if (/\b(untested|not tested|did not run|not run|skipped)\b/i.test(reply))
    return 'What remains untested, and how can I verify it?'
  if (/\b(test[s]?|checks?|passed|passing)\b/i.test(reply))
    return 'Which edge cases are still missing from the tests?'
  if (/\b(fixed|implemented|updated|added|changed)\b/i.test(reply))
    return 'Summarize the changes and how to verify them.'
  return 'What should I check next, and why?'
}

export function useComposerExtras(
  draft: Draft,
  disabled: boolean,
  reply: { id: string; text: string } | undefined,
  focus: () => void,
  insert: (text: string) => void,
  savePrompt: () => void,
) {
  const id = useId()
  const preference = useLocalText('relay:follow-ups:v1')
  const [dismissed, dismiss] = useState<string>()
  const [open, expand] = useState(false)
  const [removing, confirm] = useState<string>()
  const { parked, text } = draft
  const visible = open && parked.length > 0
  const suggestion =
    !disabled && !visible && !text && reply && reply.id !== dismissed && preference.text !== 'off'
      ? followUp(reply.text)
      : undefined
  const locked = disabled || !draft.canSwitch

  function switchTo(item?: Entry) {
    if (locked || !draft.switchDraft(item)) return
    expand(false)
    confirm(undefined)
    focus()
  }
  function accept() {
    if (!suggestion) return
    insert(suggestion)
    dismiss(reply?.id)
    focus()
  }
  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      !suggestion ||
      e.key !== 'Tab' ||
      e.shiftKey ||
      e.metaKey ||
      e.altKey ||
      e.ctrlKey ||
      e.nativeEvent.isComposing ||
      e.repeat ||
      e.defaultPrevented
    )
      return
    e.preventDefault()
    accept()
  }
  const controls = (parked.length > 0 || !!text.trim() || suggestion) && (
    <div
      className="rd-extras"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && visible) {
          e.preventDefault()
          e.stopPropagation()
          expand(false)
          focus()
        }
      }}
    >
      <div className="rd-inline rd-wrap">
        {!!parked.length && (
          <button
            type="button"
            aria-expanded={visible}
            aria-controls={visible ? id : undefined}
            onClick={() => {
              expand(!visible)
              confirm(undefined)
            }}
          >
            <Files size={14} /> Drafts · {parked.length}
          </button>
        )}
        {!!text.trim() && (
          <button
            type="button"
            disabled={locked}
            title="Keep this draft and start another"
            onClick={() => switchTo()}
          >
            <Plus size={14} />
            New draft
          </button>
        )}
        {!!text.trim() && (
          <button type="button" title="Save this draft as a slash command" onClick={savePrompt}>
            <SquareSlash size={14} />
            Save prompt
          </button>
        )}
        {suggestion && (
          <>
            <button
              type="button"
              key={reply?.id}
              className="rd-suggest"
              title={suggestion}
              aria-label={'Use suggestion: ' + suggestion}
              onClick={accept}
            >
              <ArrowUpRight size={14} />
              <span>{suggestion}</span>
              <kbd>Tab</kbd>
            </button>
            <button
              type="button"
              aria-label="Dismiss suggestion"
              title="Dismiss suggestion"
              onClick={() => dismiss(reply?.id)}
            >
              <X size={14} />
            </button>
          </>
        )}
      </div>
      {visible && (
        <section id={id} aria-label="Other drafts">
          <div className="rd-muted">
            {text ? 'Switching keeps your current draft.' : 'Choose a draft to continue.'}
          </div>
          {parked.map((entry) => (
            <div key={entry.key} className="rd-inline">
              <button
                type="button"
                className="rd-draft-entry"
                disabled={locked}
                onClick={() => switchTo(entry)}
              >
                <small>
                  {entry.mode === 'queue'
                    ? 'Queue next'
                    : entry.append
                      ? 'Queue last'
                      : entry.mode === 'steer'
                        ? 'Steering draft'
                        : 'Assignment'}
                </small>
                <span dir="auto">{entry.text}</span>
              </button>
              {removing === entry.key ? (
                <>
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() => {
                      if (draft.discard(entry)) {
                        confirm(undefined)
                        if (parked.length === 1) {
                          expand(false)
                          focus()
                        }
                      }
                    }}
                  >
                    Discard
                  </button>
                  <button type="button" aria-label="Keep draft" onClick={() => confirm(undefined)}>
                    <X size={14} />
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  title="Discard draft"
                  aria-label="Discard draft"
                  disabled={locked}
                  onClick={() => confirm(entry.key)}
                >
                  <Trash2 size={14} />
                </button>
              )}
            </div>
          ))}
        </section>
      )}
      {draft.temporary && parked.length > 0 && (
        <div role="status" className="rd-muted">
          Other drafts are in memory only.
        </div>
      )}
    </div>
  )
  return { controls, onKeyDown, visible, suggestion }
}
