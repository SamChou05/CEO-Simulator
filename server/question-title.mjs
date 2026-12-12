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
