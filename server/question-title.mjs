// Leave room for the ellipsis without cutting a UTF-16 pair in half.
export function short(s) {
  if (s.length <= 100) return s
  return s.slice(0, s.codePointAt(98) > 0xffff ? 98 : 99) + '…'
}

export function matchesPeerTitle(title, message) {
  return title === short(message) || (message.length > 100 && title === message.slice(0, 99) + '…')
}

// Peer escalations may have truncated titles. Relay tool requests carry a
// request ID and op even for ordinary questions, so check the method instead.
export function plainQuestion(issue) {
  return issue.kind === 'question' &&
    !issue.closed &&
    !issue.peerQuestion &&
    !issue.claudeHandoff &&
    issue.message == null &&
    issue.questions == null &&
    issue.permissions == null &&
    (issue.method == null || issue.method === 'relay') &&
    typeof issue.title === 'string'
    ? issue.title.trim()
    : ''
}

// The shared decision uses the saved title. Use the same text in
// the preview, the original note and the first revision of an edited note.
export function decisionText(title, answer) {
  // A pending escalation saved by an older version may still contain
  // half a character at the old cutoff. Leave the reviewed issue intact.
  if (title.length === 100 && /[\uD800-\uDBFF]…$/.test(title)) title = title.slice(0, 98) + '…'
  return title + ' ' + answer
}
