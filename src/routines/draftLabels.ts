type Row = { id: string; title: string; updated: number; group?: string }

// Rank the full set before filtering or taking the three most recent drafts.
// A search or an already open copy must not change the label on another row.
export function duplicateLabels(rows: Row[]) {
  const groups = new Map<string, Row[]>()
  for (const row of rows) {
    const key = JSON.stringify([row.group, row.title.trim().replace(/\s+/g, ' ').toLowerCase()])
    const group = groups.get(key)
    if (group) group.push(row)
    else groups.set(key, [row])
  }
  const labels = new Map<string, string>()
  for (const group of groups.values()) {
    if (group.length < 2) continue
    group.sort((a, b) => b.updated - a.updated || a.id.localeCompare(b.id))
    group.forEach(({ id, updated }, index) => {
      const position = `${index + 1} of ${group.length}`
      const tied = group[0].updated === group[1].updated && updated === group[0].updated
      labels.set(
        id,
        tied ? position : !index ? 'Most recent' : group.length === 2 ? 'Earlier' : 'Earlier · ' + position,
      )
    })
  }
  return labels
}
