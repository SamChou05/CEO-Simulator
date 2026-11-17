import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { checkCheckout } from './checks/checkout.mjs'
import { safePath } from './files/preview.mjs'
import { previewMerge, validateDiff } from './integration-merge.mjs'
import { git, gitEnvironment } from './git.mjs'
import { changedPaths, checkoutIssue } from './handoff-files.mjs'
import { checkRequiredRevision } from './handoffs.mjs'
import { matchesRequiredCheckout } from './move-checkout-git.mjs'

const flags = ['--no-replace-objects', '-c', 'core.commitGraph=false', '-c', 'submodule.recurse=false']
const state = ({ branch, revision }) => ({ branch, revision })
const footprint = (cwd, modes = new Map()) => ({ cwd, modes, stamps: new Map() })
const regular = (mode) => ['000000', '100644', '100755'].includes(mode)
const equal = (a, b) => a.branch === b.branch && a.revision === b.revision && a.identity === b.identity

export async function confirm(root, expected) {
  await Promise.all(
    expected.map(async (entry) => {
      const current = await checkCheckout(root, entry.cwd)
      if (!equal(entry, current) || !(await matchesRequiredCheckout(current, entry)))
        throw new Error('A checkout changed. Refresh the inspection.')
    }),
  )
}

async function reviewFiles(source, target, ref, resolutions, publish) {
  const before = footprint(source.cwd)
  const budget = { paths: 200, bytes: 65536, until: performance.now() + 10000 }
  if ((await checkRequiredRevision(source.cwd, ref, source, before, budget)) || checkoutIssue(before))
    throw new Error()
  const files = [...before.modes.keys()]
  const old = await changedPaths(target.cwd, source.revision, ref.base)
  if (!files.every((path) => safePath(path) && regular(before.modes.get(path)) && regular(old.get(path))))
    throw new Error()
  const diff = await git(
    target.cwd,
    [
      ...flags,
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--no-color',
      '--no-renames',
      '--src-prefix=a/',
      '--dst-prefix=b/',
      '--ignore-submodules=none',
      ref.base,
      source.revision,
      '--',
    ],
    256 * 1024 + 1,
  )
  validateDiff(diff)
  const result = { source: state(source), target: state(target), base: ref.base, files, diff }
  const divergent = target.revision !== ref.base
  if (divergent) {
    // Do not let a resolution introduce a new filter or merge driver.
    if (files.some((name) => name.split('/').at(-1).toLowerCase() === '.gitattributes')) throw new Error()
    const other = await changedPaths(target.cwd, ref.base, target.revision)
    result.overlaps = files.filter((file) => other.has(file))
    for (const file of result.overlaps) {
      const mode = other.get(file)
      // Only content overlaps are editable. A delete, rename, type change
      // or permission decision requires manual integration outside Relay.
      if (
        mode === '000000' ||
        mode !== before.modes.get(file) ||
        (old.get(file) !== '000000' && mode !== old.get(file))
      )
        throw new Error()
      old.set(file, mode)
    }
  } else if (resolutions !== undefined) throw new Error()

  // Filters may transform data or invoke a repository-configured process on checkout.
  const attrs = divergent ? ['filter', 'merge', 'conflict-marker-size'] : ['filter']
  for (const revision of new Set([ref.base, source.revision, target.revision])) {
    const attributes = await git(target.cwd, [
      ...flags,
      'check-attr',
      '--source=' + revision,
      '-z',
      ...attrs,
      '--',
      ...files,
    ])
    if (
      attributes !==
      files.flatMap((path) => attrs.map((attr) => path + '\0' + attr + '\0unspecified\0')).join('')
    )
      throw new Error()
  }
  const destination = footprint(target.cwd, old)
  if (checkoutIssue(destination))
    result.reason =
      'A destination path conflicts with the recorded change. Inspect ignored files and file types.'
  const pack =
    divergent && !result.reason
      ? await previewMerge(target.cwd, result, before.modes, resolutions, publish)
      : undefined
  return { result, footprints: [before, destination], pack }
}

export async function inspectIntegration(
  { root, sourceCwd, targetCwd, requirement, request },
  resolutions,
  publish,
) {
  const [source, target] = await Promise.all([sourceCwd, targetCwd].map((cwd) => checkCheckout(root, cwd)))
  if (
    source.revision !== requirement.ref.revision ||
    source.branch !== requirement.source[1] ||
    target.branch !== request.branch ||
    target.revision !== request.revision ||
    target.revision === source.revision ||
    source.branch === target.branch ||
    [source, target].some((entry) => /[\p{Cc}\p{Cf}]/u.test(entry.branch) || entry.branch.length > 256)
  )
    throw new Error('A branch or revision changed. Restore the recorded source and refresh the inspection.')
  const { result, footprints, pack } = await reviewFiles(
    source,
    target,
    requirement.ref,
    resolutions,
    publish,
  ).catch(() => {
    throw new Error(
      'Cannot safely preview this change. Check history, file types, filters, private content and size, or integrate manually.',
    )
  })
  await confirm(root, [source, target])
  if (!result.reason && footprints.some(checkoutIssue))
    throw new Error('A file changed. Refresh the inspection.')
  return { source, target, result, footprints, pack }
}

// Lock both branch tips at their reviewed IDs and the destination HEAD. A two-tree
// checkout preserves local edits and refuses untracked collisions, including
// ignored paths. Never reset, stash or guess at a rollback after an I/O failure.
export async function updateCheckout({ source, target, footprints }, revision) {
  const child = spawn(
    'git',
    [
      '--no-pager',
      '-c',
      'core.hooksPath=/dev/null',
      ...flags,
      'update-ref',
      '-m',
      revision === source.revision ? 'Relay: approved local fast-forward' : 'Relay: approved local merge',
      '--stdin',
    ],
    {
      cwd: target.cwd,
      env: gitEnvironment(),
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: 45000,
    },
  )
  child.stdin.on('error', () => {})
  const done = once(child, 'close').then(
    ([status]) => status,
    () => -1,
  )
  const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  async function expect(reply) {
    if ((await replies.next()).value !== reply + ': ok') throw new Error()
  }
  try {
    child.stdin.write(
      'start\nupdate HEAD ' +
        revision +
        ' ' +
        target.revision +
        '\nverify refs/heads/' +
        source.branch +
        ' ' +
        source.revision +
        '\nprepare\n',
    )
    await expect('start')
    await expect('prepare')
    for (const { cwd, branch } of [source, target]) {
      if ((await git(cwd, ['symbolic-ref', '--no-recurse', 'HEAD'])) !== 'refs/heads/' + branch + '\n')
        throw new Error()
    }
    if (footprints.some(checkoutIssue)) throw new Error()
    await git(target.cwd, [...flags, 'read-tree', '-um', target.revision, revision])
    child.stdin.end('commit\n')
    await expect('commit')
    if ((await done) !== 0) throw new Error()
  } finally {
    if (!child.stdin.writableEnded) child.stdin.end('abort\n')
    await done
  }
}
