const graphemes = new Intl.Segmenter()
const padding = 96

// Allow a little extra room for whole words. For unbroken text, cut at a
// grapheme boundary so even a partial match inside an emoji stays legible.
function bounds(text: string, first: number, last: number, length: number) {
  const parts = graphemes.segment(text)
  function start(at: number) {
    const edge = at - padding
    if (edge <= 24) return 0
    const space = text.slice(edge - 24, edge).search(/\s\S*$/u)
    return parts.containing(space < 0 ? edge : edge - 24 + space + 1)!.index
  }
  function end(at: number) {
    const edge = at + length + padding
    if (edge >= text.length - 24) return text.length
    const space = text.slice(edge, edge + 24).search(/\s/u)
    const part = parts.containing(edge + Math.max(space, 0) - 1)!
    return part.index + part.segment.length
  }
  const from = start(first)
  const to = end(last)
  const before = end(first)
  const after = start(last)
  return { from, to, before, after }
}

export function passageContext(text: string, start: number, end: number) {
  const { from, to } =
    text.length > 240 ? bounds(text, start, start, end - start) : { from: 0, to: text.length }
  return {
    before: (from ? '…' : '') + text.slice(from, start),
    after: text.slice(end, to) + (to < text.length ? '…' : ''),
  }
}

export function excerpt(text: string, first: number, last: number, length: number) {
  const { from, to, before, after } = bounds(text, first, last, length)
  // A citation has no occurrence index. Keep nearby matches together and
  // show both ends of a repeated passage, with omissions marked explicitly.
  const context =
    before >= after ? text.slice(from, to) : text.slice(from, before) + ' … ' + text.slice(after, to)
  return (from ? '…' : '') + context + (to < text.length ? '…' : '')
}
