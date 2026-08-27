import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import { check } from './validation.mjs'

export function one(items, key, message) {
  const matches = items.filter((item) => item.id === key)
  check(matches.length === 1, message)
  return matches[0]
}

// Compare existing directories by identity. This follows symlinks and
// respects the volume's actual case rules. An older attempt can refer to
// a checkout that has since disappeared, so retain its normalized path.
function checkoutId(path) {
  const stat = statSync(path, { bigint: true, throwIfNoEntry: false })
  if (!stat) return resolve(path)
  check(stat.isDirectory(), 'Review the project checkouts before sharing.')
  return stat.dev + ':' + stat.ino
}

export function checkIsolation(projects, p, destination, target, worker, attempt) {
  check(p.cwd && destination.cwd, 'Both projects need an available checkout.')
  const roots = [p.cwd, worker?.cwd, attempt?.cwd].filter(Boolean).map(checkoutId)
  check(
    ![destination.cwd, target.cwd].some((path) => path && roots.includes(checkoutId(path))),
    'Choose a different project and checkout for this result.',
  )
  // Worker IDs are project-local. A Codex thread binding is workspace-wide.
  for (const agent of [worker, target]) {
    if (!agent?.codex) continue
    const bindings = projects.flatMap((project) => project.workers.filter((w) => w.codex === agent.codex))
    check(
      bindings.length === 1,
      'This Codex thread is linked to more than one agent. Review its project before sharing.',
    )
  }
}
