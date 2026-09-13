import { lstat } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import * as checkout from './checks/checkout.mjs'
import { changedPaths } from './handoff-files.mjs'
import { requestDigest } from './request-digest.mjs'
import { git } from './git.mjs'

const history = (cwd, args) =>
  git(cwd, ['--no-replace-objects', '-c', 'core.commitGraph=false', ...args], 8192)

// Legacy grafts can invent parent links even with replacement refs disabled.
// A shallow boundary can hide a real ancestor but cannot create a new one.
async function historyScope(cwd) {
  const output = await history(cwd, [
    'rev-parse',
    '--is-shallow-repository',
    '--path-format=absolute',
    '--git-path',
    'info/grafts',
  ])
  const [shallow, grafts] = output.split('\n')
  if (!['true', 'false'].includes(shallow) || !grafts || output !== shallow + '\n' + grafts + '\n')
    throw new Error()
  const grafted = await lstat(grafts).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (grafted) throw new Error()
  return shallow === 'true'
}

async function inclusion(cwd, base, head, shallow) {
  if (base === head) return 'included'
  if (typeof base !== 'string' || base.length !== head.length || !/^[a-f0-9]+$/.test(base)) return 'unknown'
  try {
    if ((await history(cwd, ['cat-file', '-t', base])) !== 'commit\n') return 'unknown'
    // The range head..base is empty exactly when head includes base. Unlike
    // merge-base, this also distinguishes unrelated histories from Git errors.
    const first = await history(cwd, ['rev-list', '--max-count=1', base, '^' + head, '--'])
    if (!first) return 'included'
    if (!shallow && first === base + '\n') return 'missing'
  } catch {
    // Missing objects and unreadable history are not proof of absence.
  }
  return 'unknown'
}

function observation({ branch, revision, dirty }) {
  return { branch, revision, dirty }
}

// Pin the complete source-side delta, not only the final commit's diff.
// A missing commit can still have no verifiable files or no unique merge base.
// In those cases comparison remains available without offering a gate.
async function candidate(scope, source, target, revision) {
  try {
    const bases = await history(target.cwd, ['merge-base', '--all', revision, target.revision])
    const base = bases.trim()
    if (base.length !== revision.length || !/^[a-f0-9]+$/.test(base)) return
    const paths = await changedPaths(target.cwd, base, revision)
    if (!paths.size || paths.size > 8192 || [...paths.values()].includes('160000')) return
    const files = [...paths.keys()].slice(0, 12).filter((file) => file.length <= 512)
    return {
      revision,
      base,
      files,
      count: paths.size,
      binding: requestDigest([scope, source, target, revision, base]),
    }
  } catch {
    return
  }
}

export async function compareCheckouts(root, sourceCwd, targetCwd, recorded, scope) {
  const inspect = () => Promise.all([sourceCwd, targetCwd].map((cwd) => checkout.inspectCheckout(root, cwd)))
  try {
    if (sourceCwd === targetCwd) throw new Error()
    const [source, target] = await inspect()
    const shallow = await historyScope(targetCwd)
    const check = (revision) => inclusion(targetCwd, revision, target.revision, shallow)
    const current = check(source.revision)
    const [sourceInTarget, recordedInTarget] = await Promise.all([
      current,
      recorded?.revision === source.revision ? current : check(recorded?.revision),
    ])
    const requirements = []
    if (scope && !shallow) {
      const revisions = new Set()
      if (recordedInTarget === 'missing') revisions.add(recorded.revision)
      if (sourceInTarget === 'missing') revisions.add(source.revision)
      for (const revision of revisions) {
        const option = await candidate(scope, source, target, revision)
        if (option) requirements.push(option)
      }
    }
    if (shallow !== (await historyScope(targetCwd)) || !isDeepStrictEqual([source, target], await inspect()))
      throw new Error()
    return {
      source: observation(source),
      target: observation(target),
      recordedInTarget,
      sourceInTarget,
      ...(requirements.length && { requirements, targetIdentity: target.identity }),
    }
  } catch {
    throw new Error('Could not verify both project checkouts. Check their branches and try again.')
  }
}

export async function matchesRequiredCheckout(target, pin) {
  return (
    target.identity === pin.identity &&
    target.branch === pin.branch &&
    !(await historyScope(target.cwd).catch(() => true))
  )
}

// Ancestry obtained through grafts or a shallow boundary must never release
// work. The receiving worktree and branch stay pinned as HEAD advances.
export async function requiredCheckout(root, cwd, pin) {
  const target = await checkout.inspectCheckout(root, cwd)
  if (!(await matchesRequiredCheckout(target, pin)))
    throw new Error('Restore the reviewed destination checkout, branch and history before rechecking.')
  return target
}
