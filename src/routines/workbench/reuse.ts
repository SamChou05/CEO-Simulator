import { inputLimit, validText, type Editor, type Entry, type Version } from './model'

type ReuseOption = { id: string; label: string; value: string; match: string | null }

function fieldsOf(version: Version) {
  const ids = version?.fieldIds
  const labels = version?.routine?.fields
  if (
    !Array.isArray(ids) ||
    !Array.isArray(labels) ||
    ids.length < 1 ||
    ids.length > 6 ||
    ids.length !== labels.length ||
    !Number.isSafeInteger(version.revision) ||
    version.revision < 1
  )
    return

  const fields = new Map<string, string>()
  const names = new Set<string>()
  for (let index = 0; index < ids.length; index++) {
    const id = ids[index]
    const label = labels[index]
    if (
      typeof id !== 'string' ||
      !id ||
      id.trim() !== id ||
      /[\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(id) ||
      fields.has(id) ||
      typeof label !== 'string' ||
      !label.trim() ||
      !validText(label, 60) ||
      /[\p{Cc}\p{Bidi_Control}]/u.test(label)
    )
      return
    const name = label.trim().toLowerCase()
    if (names.has(name)) return
    names.add(name)
    fields.set(id, label)
  }
  return fields
}

function reuseInputs(entry: Entry, from: Version, current: Version) {
  const fields = fieldsOf(from)
  const destinations = fieldsOf(current)
  const inputs = entry?.inputs
  if (
    !fields ||
    !destinations ||
    !Array.isArray(inputs) ||
    inputs.length !== fields.size ||
    (entry.revision === undefined ? 1 : entry.revision) !== from.revision
  )
    return

  const options: ReuseOption[] = []
  let index = 0
  for (const [id, label] of fields) {
    const value = inputs[index++]
    if (typeof value !== 'string' || !validText(value, inputLimit)) return
    if (value.trim()) options.push({ id, label, value, match: destinations.has(id) ? id : null })
  }
  return { options, destinations }
}

export function reuseOptions(entry: Entry, from: Version, current: Version): ReuseOption[] {
  return reuseInputs(entry, from, current)?.options ?? []
}

export function reuseEntry(
  entry: Entry,
  from: Version,
  current: Version,
  selected: ReadonlyMap<string, string>,
): Editor | undefined {
  if (!selected?.size || typeof selected[Symbol.iterator] !== 'function') return
  const inputs = reuseInputs(entry, from, current)
  if (!inputs) return

  const { options, destinations } = inputs
  const sourceValues = new Map(options.map(({ id, value }) => [id, value]))
  const values = new Map<string, string>()
  for (const [source, destination] of selected) {
    const value = sourceValues.get(source)
    if (value === undefined || !destinations.has(destination) || values.has(destination)) return
    values.set(destination, value)
  }

  const fields: Editor['fields'] = []
  for (const [id, label] of destinations) {
    const value = values.get(id)
    if (value !== undefined) fields.push({ id, label, value })
  }
  if (fields.length) return { title: '', output: '', fields }
}
