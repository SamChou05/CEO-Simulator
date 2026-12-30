// A phrase can span several Markdown nodes. A Range keeps selection,
// copying and the React-owned content untouched while the reply streams.
export function textRange(field: HTMLElement, offset: number, length: number) {
  const nodes = document.createTreeWalker(field, NodeFilter.SHOW_TEXT)
  const range = new Range()
  let end = offset + length
  for (let node = nodes.nextNode() as Text | null; node; node = nodes.nextNode() as Text | null) {
    if (offset >= 0 && offset < node.length) range.setStart(node, offset)
    if (end <= node.length) {
      range.setEnd(node, end)
      return range
    }
    offset -= node.length
    end -= node.length
  }
}
