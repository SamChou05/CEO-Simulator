import type { Item } from './model'
import { planLabels } from './planLabels'

// The scope picker can show only the first line of a focused row. Compare
// across the whole project, independent of the view, selection and reply order.
const prefixLength = 32
const compact = (text: string) => text.normalize().trim().replace(/\s+/gu, ' ')
const beginning = (title: string) => compact(title).slice(0, prefixLength).toLowerCase()

export function recordLabels(items: readonly Item[]): Map<string, string> {
  const counts = new Map<string, number>()
  for (const { title } of items) {
    const key = beginning(title)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }

  const names = items.map(({ id, title, owner, source }) => {
    const parts = [owner.trim(), source && `${source.file} · Line ${source.row}`, title]
    const name = counts.get(beginning(title)) === 1 ? title : parts.filter(Boolean).join(' · ')
    return { id, title, name: compact(name) }
  })
  // If the visible beginnings still collide, qualify just those prefixes
  // with the same stable local references used for duplicate plans.
  const refs = planLabels(names.map(({ id, name }) => ({ id, name: name.slice(0, prefixLength) })))
  const labels = new Map<string, string>()
  for (const { id, title, name } of names) {
    const ref = refs.get(id)
    if (ref) labels.set(id, ref + name.slice(prefixLength))
    else if (name !== compact(title)) labels.set(id, name)
  }
  // A literal title can itself be a complete reference and title.
  if (refs.size) {
    const full = names.map(({ id, name }) => ({ id, name: labels.get(id) ?? name }))
    for (const [id, label] of planLabels(full)) labels.set(id, label)
  }
  return labels
}
