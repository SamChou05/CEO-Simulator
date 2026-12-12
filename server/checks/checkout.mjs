import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { git, inspect } from '../git.mjs'

// Only these local validation messages may enter task records. Git errors
// can contain configuration values, and filesystem errors can reveal paths.
class CheckoutIssue extends Error {}

const moved = 'The checkout is missing, moved or no longer registered in this project.'
const changed = 'The checkout changed during inspection. Review it again.'
const needsBranch = 'Choose a local branch with a committed HEAD to run a check.'
const busy = 'Finish the Git operation in this checkout before running a check.'
const operations = new Set([
  'MERGE_HEAD',
  'MERGE_AUTOSTASH',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'REBASE_HEAD',
  'BISECT_START',
  'REBASE-APPLY',
  'REBASE-MERGE',
  'SEQUENCER',
  'INDEX.LOCK',
  'HEAD.LOCK',
])

async function directory(path) {
  if (!isAbsolute(path) || /[\r\n\uFFFD]/.test(path) || (await realpath(path)) !== path)
    throw new CheckoutIssue(moved)
  const stat = await lstat(path, { bigint: true })
  if (!stat.isDirectory()) throw new CheckoutIssue(moved)
  return [path, String(stat.dev), String(stat.ino), String(stat.birthtimeNs)]
}

// A loose ref can legitimately be absent when it has been packed. If it
// exists, neither the file nor any of its parent directories may be aliases.
async function metadataFile(path) {
  const file = await lstat(path).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (file && (!file.isFile() || (await realpath(path)) !== path)) throw new CheckoutIssue(moved)
  return !!file
}

// Git supports both absolute and relative paths in linked worktree metadata.
// Verify both pointers. A copied .git file can point at another worktree's index.
async function pointer(path, prefix = '') {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > 8192) throw new CheckoutIssue(moved)
    const text = (await file.readFile('utf8')).replace(/\r?\n$/, '')
    const value = text.slice(prefix.length)
    if (!text.startsWith(prefix) || !value || /[\r\n\uFFFD]/.test(value)) throw new CheckoutIssue(moved)
    return resolve(dirname(path), value)
  } finally {
    await file.close()
  }
}

async function location(cwd) {
  const base = await directory(cwd)
  const dot = join(cwd, '.git')
  const metadata = await lstat(dot)
  if (!metadata.isDirectory() && !metadata.isFile()) throw new CheckoutIssue(moved)
  const admin = metadata.isFile() ? await pointer(dot, 'gitdir: ') : dot
  const worktree = await directory(admin)
  const common = admin === dot ? admin : await pointer(join(admin, 'commondir'))
  if (
    admin !== dot &&
    (dirname(admin) !== join(common, 'worktrees') || (await pointer(join(admin, 'gitdir'))) !== dot)
  )
    throw new CheckoutIssue(moved)
  const repository = admin === dot ? worktree : await directory(common)
  if (!(await lstat(join(admin, 'HEAD'))).isFile()) throw new CheckoutIssue(moved)
  await Promise.all([
    metadataFile(join(common, 'config')),
    metadataFile(join(common, 'packed-refs')),
    metadataFile(join(admin, 'config.worktree')),
  ])
  const paths = await git(cwd, [
    'rev-parse',
    '--show-toplevel',
    '--absolute-git-dir',
    '--path-format=absolute',
    '--git-common-dir',
  ])
  if (paths !== [cwd, admin, common, ''].join('\n')) throw new CheckoutIssue(moved)
  return { admin, common, base, worktree, repository }
}

async function binding(root, cwd) {
  const project = await location(root)
  const target = root === cwd ? project : await location(cwd)
  if (project.common !== target.common) throw new CheckoutIssue(moved)
  const entries = await readdir(target.admin)
  if (entries.some((name) => operations.has(name.toUpperCase()))) throw new CheckoutIssue(busy)
  await metadataFile(join(target.admin, 'index'))

  // dispatchBranches returns display labels. A detached commit's short ID
  // can also be a real branch name, so require the full, direct symbolic ref.
  const raw = await git(cwd, ['--no-replace-objects', 'worktree', 'list', '--porcelain', '-z'])
  const records = raw.split('\0\0').map((row) => row.split('\0'))
  function registered(path) {
    const matches = records.filter(([first]) => first === 'worktree ' + path)
    if (matches.length !== 1 || matches[0].some((field) => field.startsWith('prunable')))
      throw new CheckoutIssue(moved)
    return matches[0]
  }
  if (root !== cwd) registered(root)
  const fields = registered(cwd)
  const ref = fields.find((field) => field.startsWith('branch refs/heads/'))?.slice(7)
  const revision = fields.find((field) => field.startsWith('HEAD '))?.slice(5)
  if (
    !ref ||
    ref.includes('\uFFFD') ||
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision) ||
    /^0+$/.test(revision)
  )
    throw new CheckoutIssue(needsBranch)
  await metadataFile(join(target.common, ref))
  if (
    (await metadataFile(join(target.common, ref + '.lock'))) ||
    (await metadataFile(join(target.common, 'packed-refs.lock')))
  )
    throw new CheckoutIssue(busy)
  const [direct, head] = await Promise.all([
    git(cwd, ['symbolic-ref', '--quiet', '--no-recurse', 'HEAD']),
    git(cwd, ['--no-replace-objects', 'rev-parse', '--verify', 'HEAD^{commit}']),
  ])
  if (direct !== ref + '\n')
    throw new CheckoutIssue('The branch changed or HEAD refers to an indirect branch.')
  if (head !== revision + '\n') throw new CheckoutIssue(changed)
  const home = homedir()
  const actualHome = await directory(await realpath(home))
  const identity = createHash('sha256')
    .update(JSON.stringify([project, target, home, actualHome, process.env.XDG_CONFIG_HOME]))
    .digest('hex')
  return { cwd, branch: ref.slice('refs/heads/'.length), revision, identity }
}

async function verifyIndex(cwd) {
  if (await git(cwd, ['for-each-ref', '--count=1', '--format=%(refname)', 'refs/replace/']))
    throw new CheckoutIssue('Git replacement objects prevent verifying this revision.')
  // -v lowercases assume-unchanged entries and marks sparse entries with S.
  const files = await git(cwd, ['ls-files', '-v', '--stage', '-z'])
  for (const file of files.split('\0')) {
    if (!file) continue
    if (!file.startsWith('H '))
      throw new CheckoutIssue(
        'Resolve conflicts and remove skip-worktree or assume-unchanged flags before checking.',
      )
    if (file.startsWith('H 160000 ')) throw new CheckoutIssue('Checks do not cover submodule worktrees.')
  }
  return createHash('sha256').update(files).digest('hex')
}

// Evidence covers Git-visible changes, including nonignored untracked files.
// Ignored inputs (e.g. node_modules) and symlink targets are outside this check.
// Callers must compare all four fields again at each execution boundary.
async function inspectState(root, cwd, requireClean) {
  try {
    const before = await binding(root, cwd)
    const index = await verifyIndex(cwd)
    const state = await inspect(cwd, { evidence: true })
    if (requireClean && state.rows.size)
      throw new CheckoutIssue(
        'This checkout has staged, unstaged or untracked changes. Review them before checking.',
      )
    const after = await binding(root, cwd)
    // inspect uses the short SHA as a display label for the Git sentinel
    // "(detached)", which is also a legal local branch name.
    const label = before.branch === '(detached)' ? before.revision.slice(0, 8) : before.branch
    if (
      state.head !== before.revision ||
      state.branch !== label ||
      after.identity !== before.identity ||
      after.branch !== before.branch ||
      after.revision !== before.revision ||
      (await verifyIndex(cwd)) !== index
    )
      throw new CheckoutIssue(changed)
    return { checkout: after, dirty: state.rows.size > 0 }
  } catch (error) {
    if (error instanceof CheckoutIssue) throw error
    if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error?.code)) throw new Error(moved)
    throw new Error('Could not verify the checkout. Check Git configuration and repository access.')
  }
}

export async function checkCheckout(root, cwd) {
  return (await inspectState(root, cwd, true)).checkout
}

// Read-only comparisons can report local edits. Only checkCheckout above
// may authorize a task check or verify a clean checkout for dispatch.
export async function inspectCheckout(root, cwd) {
  const { checkout, dirty } = await inspectState(root, cwd, false)
  return { ...checkout, dirty }
}
