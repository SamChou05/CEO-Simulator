import { identifier } from './attempt-evidence.mjs'
import { ruleAccount } from './completion-address.mjs'

// Share only with the reviewed thread and profile. Queue activity, a new
// assignment and unrelated replies must not invalidate a review.
export function replyAddress(p, worker) {
  if (!worker || worker.archived || !identifier(worker.id) || !identifier(p.id)) return
  const account = ruleAccount(worker)
  if (!account || typeof worker.name !== 'string' || !worker.name.trim()) return
  return JSON.stringify([
    p.id,
    p.cwd,
    !!p.demo,
    worker.id,
    worker.name,
    worker.role,
    account,
    worker.codex,
    worker.cwd,
    worker.branch,
    worker.profileRevision ?? 0,
  ])
}
