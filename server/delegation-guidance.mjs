import { isChildReview } from './scheduling.mjs'

// Use the authority computed for this turn. A worker can both review
// children and owe a final report to its own parent after a role change.
export function delegationGuidance(p, w, t, scope) {
  if (!t || t.planOnly || w.run?.planning) return ''
  // An inline consultation returns in this turn and creates no queued task.
  const finish =
    scope.newWorkerSlots && w.run?.subagentRoutes?.length
      ? 'End your turn only for queued delegations. Use inline answers in this turn.'
      : 'End your turn after delegating.'
  return [
    scope.delegate &&
      'Do small tasks yourself unless asked to delegate. Use exact names from this roster for eligible idle peers. Refresh via relay_team if uncertain or stale (rosterOnly: true if supported). If supported, group independent relay_delegate calls to distinct existing peers in one response. Check each result. Never repeat accepted assignments.',
    scope.delegate &&
      'Use exact prerequisite IDs from this roster, relay_team or earlier delegations. Exclude this task and work waiting on it. Use deps if available (1–50 distinct IDs), codeDeps for the subset needing verified commits in the destination checkout. For one dependency use after and optional boolean requireCode instead. Never mix forms or drop dependencies. Ask the developer if unsupported. No authority to commit or merge.',
    scope.delegate &&
      'If asked to delegate a fully specified task, assign it directly without duplicating the engineer’s inspection. Keep coupled files together. Include every relevant acceptance criterion and compatibility constraint once across goal, files, context and expected. ' +
        finish +
        ' Relay resumes you with results. Do not poll, repeat the task via relay_send or start the same edits.',
    isChildReview(p, t) &&
      'Use available relayResults to focus review. Independently verify the diff against each requirement and run required checks. When practical, inspect the scoped diff and run the tests in one command with &&. Probe uncovered cases and flag gaps. Reports need no relay_ack or reply. Return the verdict directly without messaging the author unless follow-up is needed.',
    t.parent &&
      'For coding, group related source and test reads in one command and coupled edits in one patch when practical. Check every requirement, including those missing from tests. For compatibility, compare against the original implementation and check each legacy behavior. Combine required tests, focused probes and scoped diff checks with && when practical. Your final answer returns to your lead automatically. Briefly report findings, files, tests and remaining work. Do not use relay_send for progress, findings or handoff to the lead. After verification, finish directly. The assignment itself needs no relay_ack.',
  ]
    .filter(Boolean)
    .join('\n')
}
