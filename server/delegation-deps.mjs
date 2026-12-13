import { assignmentVersion } from './assignment-version.mjs'
import { tools } from './codex.mjs'
import { rememberDelegates } from './delegation-target.mjs'
import { codeDependencies } from './handoffs.mjs'
import { terminal, validateDeps } from './scheduling.mjs'
import { check } from './validation.mjs'

// Pin the assignments shown in this turn. Progress and completion leave
// assignmentVersion unchanged. A successful relay_team refreshes open rows.
const observed = new WeakMap()
export function rememberDelegationScope(p, run) {
  rememberDelegates(p, run)
  if (!run?.leadGrant) return
  const versions = observed.get(run) || new Map()
  const active = new Set(p.workers.filter((w) => !w.archived).map((w) => w.id))
  for (const task of p.tasks)
    if (!terminal(task) && active.has(task.worker)) versions.set(task.id, assignmentVersion(task))
  observed.set(run, versions)
}

export function rememberChild(run, child) {
  observed.get(run)?.set(child.id, assignmentVersion(child))
}

const fields = tools.find((t) => t.name === 'relay_delegate').inputSchema.properties

export function exactId(id) {
  return typeof id === 'string' && id.length > 0 && id.trim() === id && !/[\x00-\x1f\x7f]/.test(id)
}

function ids(value, name, minimum) {
  check(
    Array.isArray(value) &&
      value.length >= minimum &&
      value.length <= 50 &&
      new Set(value).size === value.length &&
      Array.from(value).every(exactId),
    name + ' must be a list of ' + minimum + ' to 50 distinct, exact task IDs.',
  )
  return value
}

function parse(args) {
  // Imported final-line actions and older clients can bypass the schema.
  check(
    Object.keys(args).every((key) => Object.hasOwn(fields, key)),
    'Unknown relay_delegate field. Check the tool arguments.',
  )
  if (args.deps !== undefined || args.codeDeps !== undefined) {
    check(
      args.after === undefined && args.requireCode === undefined,
      'Use deps and optional codeDeps or after and optional requireCode. Do not mix them.',
    )
    return {
      deps: ids(args.deps, 'deps', 1),
      codeDeps: args.codeDeps === undefined ? [] : ids(args.codeDeps, 'codeDeps', 0),
    }
  }
  check(
    args.requireCode === undefined || typeof args.requireCode === 'boolean',
    'requireCode must be a boolean',
  )
  check(!args.requireCode || args.after !== undefined, 'Prerequisite task ID is required')
  check(args.after === undefined || exactId(args.after), 'after must be one exact prerequisite task ID.')
  const deps = args.after === undefined ? [] : [args.after]
  return { deps, codeDeps: args.requireCode ? deps : [] }
}

function version(p, key, expected, requireSeen = false) {
  const matches = p.tasks.filter((t) => t.id === key)
  check(matches.length === 1, 'Choose an unambiguous prerequisite task ID in this project.')
  // Completed results leave the open roster and can still be referenced by
  // exact ID. Reject a changed assignment even if it has since completed.
  if (requireSeen && !terminal(matches[0]))
    check(expected, 'Check relay_team to confirm open prerequisite task IDs before delegating.')
  const current = assignmentVersion(matches[0])
  check(
    expected === undefined || expected === current,
    'A prerequisite assignment changed. Check relay_team before delegating again.',
  )
  return current
}

export function delegationPrerequisites(p, run, args) {
  const requested = parse(args)
  const deps = validateDeps(p, requested.deps, run.task)
  const codeDeps = codeDependencies(p, deps, requested.codeDeps)
  const seen = observed.get(run)
  const versions = deps.map((id) => version(p, id, seen?.get(id), args.deps !== undefined))
  // A refreshed roster must not silently retarget an in-flight request.
  // newTask also rechecks cancellation, cycles and code eligibility at commit.
  const recheck = () => deps.forEach((id, index) => version(p, id, versions[index]))
  return { deps, codeDeps, recheck }
}
