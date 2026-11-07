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

const reviewedGuidance = (request) =>
  (request.type === 'note' && request.guidance !== undefined) ||
  (['note', 'deleteNote'].includes(request.type) && request.expectedSuggestion !== undefined)

const deferredSkip = (request) => request.moveNote != null && Object.hasOwn(request.moveNote, 'skipDeferred')

const deferredSelection = (request) =>
  request.moveNote != null && Object.hasOwn(request.moveNote, 'onlyDeferred')

const pendingOmissions = (request) =>
  request.moveNote != null && Object.hasOwn(request.moveNote, 'omitPendingResults')

const briefGuard = (request) =>
  request.type === 'confirmMoveBrief' ||
  request.type === 'confirmMoveBriefs' ||
  (request.moveNote != null && Object.hasOwn(request.moveNote, 'holdForBrief'))

// A note edit accepts only new text at a pinned revision. Old clients can
// resend the original source fields, but an edit never replaces that source.
export function actionDigest(request) {
  if (request.claudePatch !== undefined) return requestDigest(['claude-patch-v1', request])
  if (request.reviewedText !== undefined) return requestDigest(['reviewed-text-v1', request])
  if (request.finalReview !== undefined || request.finalCheck !== undefined)
    return requestDigest(['final-review-check-v1', request])
  // Older servers hashed unknown fields even when they ignored them. Their
  // receipts cannot confirm that the corresponding checks actually ran.
  // Newer choices take precedence, including when combined with a brief guard.
  if (request.completionUpdate !== undefined) return requestDigest(['task-completion-update-v1', request])
  if (Object.hasOwn(request, 'expectedReplyDismissal'))
    return requestDigest(['move-dismiss-replies-v1', request])
  if (pendingOmissions(request)) return requestDigest(['move-pending-results-v1', request])
  if (deferredSelection(request)) return requestDigest(['move-only-deferred-v1', request])
  if (briefGuard(request)) return requestDigest(['move-brief-guard-v1', request])
  if (deferredSkip(request)) return requestDigest(['reviewed-move-skip-deferred', request])
  if ((request.type === 'reassign' || request.type === 'editTask') && request.expectedMoveBrief !== undefined)
    return requestDigest(['reviewed-move-brief', request])
  if (request.moveCommit !== undefined || request.removeMoveCommit !== undefined)
    return requestDigest(['reviewed-move-commit', request])
  if ((request.type === 'reassign' || request.type === 'editTask') && request.moveNote !== undefined)
    return requestDigest([request.type + '-with-note', request])
  if (reviewedGuidance(request)) return requestDigest(['reviewed-guidance', request])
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
  if (request.type === 'applyClaudePatch' && !receipt.actionRequest)
    throw new Error('This request key cannot confirm a reviewed Claude branch.')
  if ((request.finalReview !== undefined || request.finalCheck !== undefined) && !receipt.actionRequest)
    throw new Error('This request key cannot confirm a final check.')
  if (request.type === 'deliverSeparately' && !receipt.actionRequest)
    throw new Error('This request key cannot confirm a separate delivery.')
  if (request.completionUpdate !== undefined && !receipt.actionRequest)
    throw new Error('This request key cannot confirm the assignment’s completion update.')
  if (
    (request.type === 'completionRule' || request.type === 'createCompletionRules') &&
    !receipt.actionRequest
  )
    throw new Error('This request key cannot confirm a completion rule.')
  if (request.type === 'resolve' && request.expectedAnswerVersion !== undefined && !receipt.actionRequest)
    throw new Error('This request key cannot confirm the reviewed question.')
  if (pendingOmissions(request) && !receipt.actionRequest)
    throw new Error('This request key cannot confirm the pending prerequisite selection.')
  if (briefGuard(request) && !receipt.actionRequest)
    throw new Error('This request key cannot confirm the shared guidance choice.')
  if ((deferredSkip(request) || deferredSelection(request)) && !receipt.actionRequest)
    throw new Error('This request key cannot confirm the queued message choice.')
  if (reviewedGuidance(request) && !receipt.actionRequest)
    throw new Error('This request key cannot confirm the reviewed guidance.')
  if (receipt.actionRequest && receipt.actionRequest !== actionDigest(request))
    throw new Error('This request key belongs to a different action. Review the latest state and try again.')
}
