// Generated IDs are normally distinct at a glance. Imported IDs may
// share a prefix or suffix, so never shorten them into identical labels.
/** @param {string[]} ids */
export function displayId(ids) {
  const prefix = (id) => id.slice(0, 8)
  const suffix = (id) => id.slice(-8)
  if (new Set(ids.map(prefix)).size === ids.length) return prefix
  if (new Set(ids.map(suffix)).size === ids.length) return suffix
  return (id) => id
}
