const checkpointLimit = 131072
const identifierLimit = 128
const depthLimit = 64

function validIdentifier(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= identifierLimit && value.trim() === value
  )
}

// Parsed JSON can still contain an overflowing number or an own __proto__ key.
// Mirror the guest's data and depth limits for record checkpoints.
function validData(value: unknown, depth: number): boolean {
  if (depth > depthLimit) return false
  if (typeof value === 'number') return Number.isFinite(value)
  if (value === null || typeof value !== 'object') return true
  if (Array.isArray(value)) return value.every((item) => validData(item, depth + 1))
  return Object.entries(value).every(([key, item]) => key !== '__proto__' && validData(item, depth + 1))
}

function validRecordCheckpoint(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return false
  const keys = Object.keys(value)
  if (keys.length !== 3 || !keys.every((key) => ['version', 'root', 'records'].includes(key))) return false
  const { version, root, records } = value as Record<string, unknown>
  if (version !== 1 || !Array.isArray(root) || !Array.isArray(records) || !records.length) return false

  const pairs = new Set<string>()
  for (const row of records) {
    if (!Array.isArray(row) || row.length !== 3) return false
    const [recordId, field] = row
    if (!validIdentifier(recordId) || !validIdentifier(field)) return false
    const pair = JSON.stringify([recordId, field])
    if (pairs.has(pair)) return false
    pairs.add(pair)
  }
  return validData(value, 0)
}

export function validCheckpoint(raw: unknown, { allowEmptyLegacy = false } = {}): raw is string {
  if (typeof raw !== 'string' || raw.length > checkpointLimit) return false
  try {
    const value: unknown = JSON.parse(raw)
    if (Array.isArray(value)) return allowEmptyLegacy || value.length > 0
    return validRecordCheckpoint(value)
  } catch {
    return false
  }
}
