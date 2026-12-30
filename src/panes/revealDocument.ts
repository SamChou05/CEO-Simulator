// Textarea selections have no DOM range to measure. Lay out the same text at
// the same width, including the rest of the word crossing a soft line break.
export function revealDocument(editor: HTMLTextAreaElement, start: number, end: number): void {
  const { value, ownerDocument: doc } = editor
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= end || end > value.length)
    return

  editor.focus()
  editor.setSelectionRange(start, end)
  if (editor.scrollHeight <= editor.clientHeight) return

  const style = getComputedStyle(editor)
  const mirror = doc.createElement('div')
  mirror.style.cssText = 'position:fixed;inset:0 auto auto 0;visibility:hidden;pointer-events:none'
  Object.assign(mirror.style, {
    boxSizing: style.boxSizing,
    width: style.width,
    padding: style.padding,
    border: style.border,
    overflowY: 'scroll',
    scrollbarWidth: style.scrollbarWidth,
    font: style.font,
    lineHeight: style.lineHeight,
    letterSpacing: style.letterSpacing,
    wordSpacing: style.wordSpacing,
    whiteSpace: style.whiteSpace,
    overflowWrap: style.overflowWrap,
    wordBreak: style.wordBreak,
    tabSize: style.tabSize,
    direction: style.direction,
  })
  const text = doc.createTextNode(value)
  mirror.append(text)
  doc.body.append(mirror)
  try {
    const range = doc.createRange()
    range.setStart(text, start)
    range.setEnd(text, end)
    const passage = range.getBoundingClientRect()
    const top = passage.top - mirror.getBoundingClientRect().top - mirror.clientTop
    editor.scrollTop = top - Math.max(0, (editor.clientHeight - passage.height) / 2)
  } finally {
    mirror.remove()
  }
}
