import { recipientKey } from '../../server/delegation-target.mjs'
import type { Project } from '../types'

// An in-memory snapshot of the thread, including whether it uses the shared
// checkout. The Files reader separately verifies the actual Git identity.
export function threadTarget(p: Project, worker?: string) {
  const matches = p.workers.filter((w) => w.id === worker)
  if (
    matches.length !== 1 ||
    matches[0].archived ||
    matches[0].modules?.sandbox === 'no-checkout' ||
    (!p.demo && !p.cwd)
  )
    return
  const [owner] = matches
  return JSON.stringify([p.id, !!p.demo, p.cwd, owner.cwd, recipientKey(p, owner)])
}
