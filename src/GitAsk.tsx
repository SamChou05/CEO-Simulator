import { useState, type KeyboardEvent } from 'react'
import { MessageCircleQuestion, X } from 'lucide-react'
import { selectedChange, type ChangeLine, type Question } from './gitQuestion'
import './git-ask.css'

type Pick = ReturnType<typeof selectedChange>
type Choice = { head: number; button: HTMLButtonElement; pick?: Pick; error?: string }

// Treat a drag as a selection of whole code lines. Refuse a selection that
// starts or ends in a comment, gutter, another file or an adjacent hunk.
function span(button: HTMLButtonElement): [number, number] | undefined {
  const selection = window.getSelection()
  const patch = button.closest('.git-lines')
  if (!patch || !selection?.rangeCount || selection.isCollapsed) return
  const range = selection.getRangeAt(0)
  if (!range.intersectsNode(patch)) return
  const row = (node: Node) => {
    const element = node instanceof Element ? node : node.parentElement
    const code = element?.closest<HTMLElement>('.git-text[data-row]')
    return code && patch.contains(code) ? Number(code.dataset.row) : NaN
  }
  const start = row(range.startContainer)
  const last = row(range.endContainer)
  return [start, last > start && !range.endOffset ? last - 1 : last]
}

export function useGitAsk(rows: ChangeLine[], limit: number, ask?: (question: Question) => void) {
  const [choice, setChoice] = useState<Choice>()
  function cancel() {
    setChoice(undefined)
    choice?.button.focus({ preventScroll: true })
  }
  function toggle(head: number, button: HTMLButtonElement) {
    const selection = span(button)
    if (head === choice?.head && !selection) return cancel()
    try {
      const pick = selectedChange(rows, head, limit, selection)
      setChoice({ head, button, pick })
      window.getSelection()?.removeAllRanges()
    } catch (error) {
      setChoice({ head, button, error: (error as Error).message })
      button.focus()
    }
  }
  function header(head: number) {
    if (!ask) return
    const active = choice?.head === head
    return (
      <button
        className="git-ask"
        aria-expanded={active}
        title="Select lines in this change or ask about the whole change"
        onMouseDown={(e) => {
          // A click would otherwise collapse a drag selection before onClick.
          if (e.button === 0) e.preventDefault()
        }}
        onClick={(e) => toggle(head, e.currentTarget)}
      >
        <MessageCircleQuestion size={14} /> Ask agent
      </button>
    )
  }
  function options(head: number) {
    if (!ask || choice?.head !== head) return
    const { pick, error } = choice
    return (
      <div role="group" aria-label="Ask about change" className="git-ask-actions">
        {pick && (
          <>
            <span>
              {pick.count} {pick.count === 1 ? 'line' : 'lines'} · Choose an agent in the draft
            </span>
            <button autoFocus className="btn" onClick={() => ask({ ...pick, mode: 'review' })}>
              Review
            </button>
            <button className="btn" onClick={() => ask({ ...pick, mode: 'explain' })}>
              Explain
            </button>
          </>
        )}
        {error && <span role="alert">{error}</span>}
        <button className="icon-btn" aria-label="Cancel question" onClick={cancel}>
          <X size={14} />
        </button>
      </div>
    )
  }
  function escape(event: KeyboardEvent) {
    if (choice && event.key === 'Escape' && !event.nativeEvent.isComposing) {
      event.preventDefault()
      cancel()
    }
  }
  const pick = ask && choice?.pick
  return { header, options, escape, includes: (i: number) => !!pick && i >= pick.start && i <= pick.end }
}
