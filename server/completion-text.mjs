// Shared with the editor. The preview never creates a message or reads the queue.
function excerpt(value, size) {
  if (value.length <= size) return value.toWellFormed()
  // A rule must not send half a surrogate pair to another CLI thread.
  const end = /[\ud800-\udbff]/.test(value[size - 1]) ? size - 1 : size
  return value.slice(0, end).toWellFormed() + '…'
}

export function completionText(rule, task) {
  return [
    'Automatic update · Completed “' + excerpt(task.title, 240) + '”',
    rule.note,
    rule.includeResult === true &&
      typeof task.result === 'string' &&
      task.result &&
      'Report\n' + excerpt(task.result, 2400),
  ]
    .filter(Boolean)
    .join('\n\n')
}

// Treat the filter as a literal substring. A malformed saved filter must
// never fall back to sharing every task with a teammate.
export function validTitleFilter(value) {
  return (
    typeof value === 'string' &&
    value.isWellFormed() &&
    value.trim().length > 0 &&
    value.length <= 100 &&
    !/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(value)
  )
}

const fold = (value) => value.normalize('NFC').toLowerCase()
export function matchesCompletionTitle(title, filter) {
  return (
    filter === undefined ||
    (typeof title === 'string' && validTitleFilter(filter) && fold(title).includes(fold(filter.trim())))
  )
}
