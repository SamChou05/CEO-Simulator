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

// A note edit accepts only new text at a pinned revision. Old clients can
// resend the original source fields, but an edit never replaces that source.
export function actionDigest(request) {
  // Older servers hashed unknown fields even when they ignored them. Their
  // reassignment receipts cannot confirm that a note was actually queued.
  if (request.moveCommit !== undefined || request.removeMoveCommit !== undefined)
    return requestDigest(['reviewed-move-commit', request])
  if ((request.type === 'reassign' || request.type === 'editTask') && request.moveNote !== undefined)
    return requestDigest([request.type + '-with-note', request])
  if (request.type === 'note' && request.id !== undefined) {
    const { type, key, project, id, text, expectedRevision } = request
    return requestDigest({ type, key, project, id, text, expectedRevision })
  }
  return requestDigest(request)
}

// Bind new mutation results to the whole reviewed request. A successful
// request may be retried after its target is edited, archived or removed.
// Legacy records retain their existing action-specific replay rules.
export function actionReceipt(request, result) {
  return { result, actionRequest: actionDigest(request) }
}

export function checkActionReplay(request, receipt) {
  if (receipt.actionRequest && receipt.actionRequest !== actionDigest(request))
    throw new Error('This request key belongs to a different action. Review the latest state and try again.')
}
