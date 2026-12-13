export const short = (s) => (s.length > 100 ? s.slice(0, 99) + '…' : s)

// Peer escalations may have truncated titles. Relay tool requests carry a
// request ID and op even for ordinary questions, so check the method instead.
export function plainQuestion(issue) {
  return issue.kind === 'question' &&
    !issue.closed &&
    !issue.peerQuestion &&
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
  return title + ' ' + answer
}
