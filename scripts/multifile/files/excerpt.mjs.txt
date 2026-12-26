// Shared by search and the viewer to compare exactly the context shown for a hit.
const snippetLimit = 240

export function excerpt(row, offset, length, truncated) {
  let start = 0
  let end = row.length
  if (end + Number(truncated) > snippetLimit) {
    const width = snippetLimit - 2 // reserve an ellipsis at each edge
    start = Math.max(0, Math.min(end - width, offset - Math.floor((width - length) / 2)))
    end = start + width
    // Keep both ends on UTF-16 character boundaries.
    if (/[\udc00-\udfff]/.test(row[start])) start++
    if (/[\ud800-\udbff]/.test(row[end - 1])) end--
  }
  const prefix = start ? '…' : ''
  const snippet = prefix + row.slice(start, end) + (truncated || end < row.length ? '…' : '')
  const from = prefix.length + offset - start
  return { snippet, from, to: from + length }
}
