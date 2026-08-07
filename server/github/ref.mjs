const invalid = 'Invalid GitHub reference. Choose a repository and a valid issue or pull request number.'

// A saved reference identifies an item. Only the checkout's origin authorizes a read.
export function githubRef(value) {
  if (value === undefined || value === null) return value
  if (typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value)))
    throw new Error(invalid)

  // Read only the three own data fields, ignoring inherited values and accessors.
  const repo = Object.getOwnPropertyDescriptor(value, 'repo')?.value
  const kind = Object.getOwnPropertyDescriptor(value, 'kind')?.value
  const number = Object.getOwnPropertyDescriptor(value, 'number')?.value
  const parts = typeof repo === 'string' && /^([a-z0-9][a-z0-9-]{0,38})\/([a-z0-9._-]{1,100})$/i.exec(repo)
  if (
    !parts ||
    parts[1].endsWith('-') ||
    parts[2] === '.' ||
    parts[2] === '..' ||
    (kind !== 'issue' && kind !== 'pr') ||
    !Number.isSafeInteger(number) ||
    number < 1 ||
    number > 2147483647
  )
    throw new Error(invalid)
  return { repo, kind, number }
}

// The caller supplies the already verified PR URL. Keep its canonical
// spelling, even when the comment uses a different case for the repository.
/** @param {string} prUrl @param {unknown} value */
export function discussionUrl(prUrl, value) {
  if (typeof value !== 'string') return
  const prefix = prUrl + '#discussion_r'
  const suffix = value.slice(prefix.length)
  if (/^[1-9]\d{0,19}$/.test(suffix) && value.slice(0, prefix.length).toLowerCase() === prefix.toLowerCase())
    return prefix + suffix
}
