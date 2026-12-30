import { useLayoutEffect, useMemo, useRef } from 'react'
import { revisionDiff } from './routines/revisionDiff'
import './TextComparison.css'

// Measure one character without changing the selection or scrolling any
// ancestor of the comparison. An insertion at the end has no next character.
function showOffset(box: HTMLPreElement, offset: number) {
  const nodes = document.createTreeWalker(box, NodeFilter.SHOW_TEXT)
  for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
    const length = node.textContent!.length
    if (offset < length) {
      const range = document.createRange()
      range.setStart(node, offset)
      range.setEnd(node, offset + 1)
      const mark = range.getBoundingClientRect()
      box.scrollTop += mark.top - box.getBoundingClientRect().top + (mark.height - box.clientHeight) / 2
      return
    }
    offset -= length
  }
  box.scrollTop = box.scrollHeight
}

type Props = { before: string; after: string; left?: string; right?: string }

export default function TextComparison({ before, after, left = 'Before', right = 'After' }: Props) {
  const changes = useMemo(() => revisionDiff(before, after), [before, after])
  const comparison = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    // Use the same boundary even when one side has no highlight there or
    // a large rewrite exhausts the word comparison budget.
    let offset = 0
    while (offset < before.length && before[offset] === after[offset]) offset++
    for (const box of comparison.current!.querySelectorAll('pre')) showOffset(box, offset)
  }, [before, after])
  return (
    <div className="text-comparison" ref={comparison}>
      <div>
        {left}
        <pre role="group" dir="auto" aria-label={left} tabIndex={0}>
          {before ? (
            changes.map(({ kind, text }, i) =>
              kind === 'remove' ? <del key={i}>{text}</del> : kind === 'same' ? text : null,
            )
          ) : (
            <em>Empty</em>
          )}
        </pre>
      </div>
      <div>
        {right}
        <pre role="group" dir="auto" aria-label={right} tabIndex={0}>
          {after ? (
            changes.map(({ kind, text }, i) =>
              kind === 'add' ? <ins key={i}>{text}</ins> : kind === 'same' ? text : null,
            )
          ) : (
            <em>Empty</em>
          )}
        </pre>
      </div>
    </div>
  )
}
