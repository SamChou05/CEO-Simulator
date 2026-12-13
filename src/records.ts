// A saved reference can't pick between two records with the same ID.
export function uniqueById<T extends { id: string }>(records: T[]) {
  const byId = new Map<string, T | undefined>()
  if (!Array.isArray(records)) return []
  for (const row of records) {
    if (typeof row?.id !== 'string' || !row.id.trim()) continue
    byId.set(row.id, byId.has(row.id) ? undefined : row)
  }
  return [...byId.values()].filter((row): row is T => !!row)
}

// For a single stored link, require exactly one matching record.
export function unique<T extends { id: string }>(rows: T[], id?: string) {
  if (!id) return
  const matches = rows.filter((row) => row.id === id)
  return matches.length === 1 ? matches[0] : undefined
}

// Generated IDs are normally distinct at a glance. Imported IDs may
// share a prefix or suffix, so never shorten them into identical labels.
export function displayId(ids: string[]) {
  const prefix = (id: string) => id.slice(0, 8)
  const suffix = (id: string) => id.slice(-8)
  if (new Set(ids.map(prefix)).size === ids.length) return prefix
  if (new Set(ids.map(suffix)).size === ids.length) return suffix
  return (id: string) => id
}
