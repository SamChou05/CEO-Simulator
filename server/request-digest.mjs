import { createHash } from 'node:crypto'

// Match exact JSON actions across retries even if object properties were
// serialized in a different order. The receipt stores no second body.
export function requestDigest(a) {
  const data = JSON.stringify(a, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((k) => [k, value[k]]),
        )
      : value,
  )
  return createHash('sha256').update(data).digest('hex')
}
