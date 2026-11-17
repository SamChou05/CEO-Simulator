import { execFile, execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { constants, realpathSync, lstatSync } from 'node:fs'
import { lstat, mkdir, open, readlink, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const fileLimit = 500
const previewLimit = 256 * 1024
const diffOptions = [
  'diff',
  '--no-ext-diff',
  '--no-textconv',
  '--no-color',
  '--find-renames',
  '--src-prefix=a/',
  '--dst-prefix=b/',
  '--ignore-submodules=all',
]

// Do not let the launching shell redirect Git to another index or checkout.
// Literal pathspecs matter even for legitimate names such as '[id].tsx'.
export function gitEnvironment() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
  return Object.assign(env, {
    LC_ALL: 'C',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_LITERAL_PATHSPECS: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_NO_LAZY_FETCH: '1',
  })
}

export async function git(cwd, args, limit = 16 * 1024 * 1024, stdin) {
  try {
    const result = run(
      'git',
      [
        '--no-pager',
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'diff.autoRefreshIndex=false',
        ...args,
      ],
      {
        cwd,
        env: gitEnvironment(),
        timeout: args[0] === 'worktree' ? 120000 : 20000,
        encoding: args[0] === 'cat-file' ? 'buffer' : 'utf8',
        maxBuffer: limit,
      },
    )
    if (stdin !== undefined) {
      // Git may stop reading early after recognizing binary input.
      result.child.stdin.on('error', () => {})
      result.child.stdin.end(stdin)
    }
    return (await result).stdout
  } catch (err) {
    if (stdin !== undefined && err.code === 1) return err.stdout
    if (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      if (limit === previewLimit) return err.stdout
      throw new Error('Too many changes for a single preview. Narrow the checkout before inspecting it.')
    }
    if (err.killed) throw new Error('Git did not finish in time. Check the repository and try again.')
    throw new Error(err.stderr?.toString().trim() || 'Cannot access the local Git checkout.')
  }
}

export async function createWorktree(cwd, name, root = join(homedir(), '.codex', 'worktrees')) {
  await verifyCheckout(cwd)
  let head
  try {
    head = (await git(cwd, ['rev-parse', '--verify', 'HEAD^{commit}'])).trim()
  } catch {
    throw new Error(
      'An isolated worktree needs a committed HEAD. Create a first commit or use the shared checkout.',
    )
  }
  const slug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, 32)
      .replace(/^-+|-+$/g, '') || 'agent'
  const key = 'relay-' + slug + '-' + randomUUID().slice(0, 10)
  const branch = 'codex/' + key
  const dir = join(root, key)
  const path = join(dir, basename(cwd))
  await mkdir(root, { recursive: true, mode: 0o700 })
  await mkdir(dir, { mode: 0o700 })
  // Pin to the selected commit. Never copy uncommitted files, merge a
  // worker's changes, or remove its branch or checkout on archive.
  await git(cwd, ['worktree', 'add', '--quiet', '-b', branch, path, head])
  return { cwd: await realpath(path), branch }
}

export async function verifyCheckout(cwd) {
  const actual = (await git(cwd, ['rev-parse', '--show-toplevel'])).replace(/\n$/, '')
  if (actual !== cwd || (await realpath(cwd)) !== cwd)
    throw new Error('The configured checkout has moved. Open it again at its current path.')
}

// Obtain all branch labels from the selected repository in one metadata read.
// Never accept Git's fallback to an ancestor repository after a checkout moves.
export function dispatchBranches(project, cwd) {
  const missing =
    'Git checkout is missing, moved, or no longer part of this project. Restore it before resuming.'
  let raw
  try {
    if (!isAbsolute(cwd) || realpathSync(cwd) !== cwd) throw new Error(missing)
    const metadata = lstatSync(join(cwd, '.git'))
    if (!metadata.isDirectory() && !metadata.isFile()) throw new Error(missing)
    raw = execFileSync('git', ['worktree', 'list', '--porcelain', '-z'], {
      cwd,
      env: gitEnvironment(),
      timeout: 5000,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch {
    throw new Error(missing)
  }
  const branches = new Map()
  for (const record of raw.split('\0\0')) {
    const fields = record.split('\0')
    if (!fields[0].startsWith('worktree ') || fields.some((line) => line.startsWith('prunable'))) continue
    const path = fields[0].slice('worktree '.length)
    const branch = fields
      .find((line) => line.startsWith('branch refs/heads/'))
      ?.slice('branch refs/heads/'.length)
    const head = fields.find((line) => line.startsWith('HEAD '))?.slice(5, 13)
    if (branch || (fields.includes('detached') && head)) branches.set(path, branch || head)
  }
  if (!branches.has(cwd) || !branches.has(project)) throw new Error(missing)
  return branches
}

function parseStatus(raw) {
  const parts = raw.split('\0')
  const rows = new Map()
  const recreated = new Set()
  let branch, head
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (part.startsWith('# branch.head ')) {
      branch = part.slice(14)
      continue
    }
    if (part.startsWith('# branch.oid ')) {
      head = part.slice(13)
      continue
    }
    if (!part || part[0] === '#') continue
    const untracked = part[0] === '?'
    const [kind, xy] = part.split(' ', 2)
    // Porcelain v2's fixed fields end before the raw, NUL-terminated
    // pathname. Rename records then include the original pathname.
    const path = untracked
      ? part.slice(2)
      : part
          .split(' ')
          .slice(kind === '2' ? 9 : kind === 'u' ? 10 : 8)
          .join(' ')
    const oldPath = kind === '2' ? parts[++i] : undefined
    const status = untracked
      ? 'untracked'
      : kind === 'u'
        ? 'conflict'
        : oldPath
          ? 'renamed'
          : xy.includes('A')
            ? 'added'
            : xy.includes('D')
              ? 'deleted'
              : 'modified'
    const staged = !untracked && xy[0] !== '.'
    const unstaged = untracked || xy[1] !== '.'
    const previous = rows.get(path)
    if (untracked && previous) {
      // A staged removal followed by a recreated file has both flags.
      previous.unstaged = true
      previous.status = 'modified'
      recreated.add(path)
    } else rows.set(path, { path, oldPath, status, staged, unstaged, additions: 0, deletions: 0 })
  }
  return { branch: branch === '(detached)' ? head.slice(0, 8) : branch, head, rows, recreated }
}

// Removing a path from the index then recreating it leaves Git reporting both
// a staged deletion and an untracked file. Compare the two sides through
// stdin without staging the replacement or writing a temporary index.
async function compareReplacement(cwd, state, row, preview) {
  const blob = await git(cwd, ['cat-file', 'blob', state.head + ':' + row.path])
  const options = preview ? [] : ['--numstat']
  const text = await git(
    cwd,
    [...state.overrides, ...diffOptions, '--no-index', ...options, '--', '-', './' + row.path],
    previewLimit,
    blob,
  )
  if (!preview) {
    const [added, deleted] = text.split('\t')
    row.additions = Number(added) || 0
    row.deletions = Number(deleted) || 0
    row.binary = added === '-'
    return !!text
  }
  const name = row.path.replaceAll('\n', '\\n')
  const patch = text
    .replace(/^diff --git .*$/m, () => 'diff --git a/' + name + ' b/' + name)
    .replace(/^--- .*\n\+\+\+ .*$/m, () => '--- a/' + name + '\n+++ b/' + name)
  return {
    diff: patch,
    binary: /^Binary files .* differ$/m.test(text),
    truncated: Buffer.byteLength(text) >= previewLimit - 4,
  }
}
function parseCounts(raw, rows) {
  const parts = raw.split('\0')
  const renames = new Map([...rows.values()].filter((r) => r.oldPath).map((r) => [r.oldPath, r]))
  const present = new Set()
  for (let i = 0; i < parts.length; i++) {
    if (!parts[i]) continue
    const [added, deleted, ...rest] = parts[i].split('\t')
    let path = rest.join('\t')
    if (!path) {
      // Numstat emits "counts NUL old NUL new NUL" for a rename.
      i++
      path = parts[++i]
    }
    const row = rows.get(path) || renames.get(path)
    if (!row) continue
    present.add(row.path)
    if (added === '-' || deleted === '-') row.binary = true
    else {
      row.additions += Number(added)
      row.deletions += Number(deleted)
    }
  }
  return present
}

// Untracked paths are absent from git diff. Read only a fresh status entry
// and never follow a symlink or open a pipe, device, or nested repository.
async function untracked(cwd, row, preview) {
  const target = resolve(cwd, row.path)
  const parent = await realpath(dirname(target))
  const rel = relative(cwd, parent)
  if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel))
    throw new Error('File is outside the checkout')
  const info = await lstat(target)
  let data,
    truncated = false
  if (info.isSymbolicLink()) data = Buffer.from(await readlink(target))
  else if (info.isFile()) {
    const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const bytes = Buffer.alloc(Math.min(info.size, previewLimit))
      const { bytesRead } = await file.read(bytes, 0, bytes.length, 0)
      data = bytes.subarray(0, bytesRead)
      truncated = info.size > bytesRead
    } finally {
      await file.close()
    }
  } else return { diff: 'Preview unavailable for this entry.' }
  if (data.subarray(0, 8192).includes(0)) {
    row.binary = true
    return { diff: '', binary: true }
  }
  const content = data.toString('utf8')
  let count = 0
  for (const byte of data) if (byte === 10) count++
  if (data.length && data.at(-1) !== 10) count++
  row.additions = count
  if (!preview) return { truncated }
  const mode = info.isSymbolicLink() ? '120000' : info.mode & 0o111 ? '100755' : '100644'
  const name = row.path.replaceAll('\n', '\\n')
  const patch = ['diff --git a/' + name + ' b/' + name, 'new file mode ' + mode]
  if (count) {
    patch.push(
      '--- /dev/null',
      '+++ b/' + name,
      '@@ -0,0 +1,' + count + ' @@',
      '+' + content.replace(/\n$/, '').replaceAll('\n', '\n+'),
    )
    if (!truncated && !content.endsWith('\n')) patch.push('\\ No newline at end of file')
  }
  const text = patch.join('\n') + '\n'
  return { diff: text.slice(0, previewLimit), truncated: truncated || text.length > previewLimit }
}

export async function inspect(cwd, { evidence = false } = {}) {
  await verifyCheckout(cwd)
  // Status and diff can otherwise invoke arbitrary clean filters (including
  // filters that write local caches). Inspect the checkout's bytes directly.
  const keys = (await git(cwd, ['config', '--null', '--name-only', '--list'])).split('\0')
  const drivers = new Set(
    keys
      .filter((k) => /^filter\..+\.(clean|process|required)$/.test(k))
      .map((k) => k.slice(0, k.lastIndexOf('.'))),
  )
  const overrides = [...drivers].flatMap((k) => [
    '-c',
    k + '.clean=',
    '-c',
    k + '.process=',
    '-c',
    k + '.required=false',
  ])
  const raw = await git(cwd, [
    ...overrides,
    'status',
    '--porcelain=v2',
    '-z',
    '--branch',
    evidence ? '--untracked-files=normal' : '--untracked-files=all',
    '--renames',
    evidence ? '--ignore-submodules=none' : '--ignore-submodules=all',
  ])
  const state = parseStatus(raw)
  const unborn = state.head === '(initial)'
  if (unborn)
    state.head = evidence ? undefined : (await git(cwd, ['hash-object', '-t', 'tree', '/dev/null'])).trim()
  return { ...state, overrides, unborn }
}

// A branch means changes since that branch and HEAD diverged. A specific
// commit means a direct comparison to that snapshot. Both include local
// changes, even on an isolated worktree. No ref is fetched or checked out.
async function branchRefs(cwd) {
  const rows = await git(cwd, [
    'for-each-ref',
    '--format=%(refname)%00%(objectname)%00%(symref)',
    'refs/heads',
    'refs/remotes',
  ])
  return rows
    .trimEnd()
    .split('\n')
    .flatMap((line) => {
      const [value, revision, symbolic] = line.split('\0')
      if (!value || symbolic) return []
      return [
        {
          value,
          revision,
          name: value.replace(/^refs\/(heads|remotes)\//, ''),
          kind: value.startsWith('refs/heads/') ? 'local' : 'remote',
        },
      ]
    })
}
async function recentCommits(cwd, head) {
  const lines = await git(cwd, ['log', '--no-show-signature', '--format=%H%x00%s', '-n', '16', head, '--'])
  return lines
    .trimEnd()
    .split('\n')
    .flatMap((line) => {
      const [value, title] = line.split('\0')
      if (!value || value === head) return []
      return [{ value, name: value.slice(0, 8) + ' · ' + (title || '').slice(0, 80), kind: 'commit' }]
    })
}

const hash = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
async function resolveBase(cwd, base, head, refs) {
  // Never pass arbitrary revision syntax, filenames or options to Git.
  if (typeof base !== 'string') throw new Error('Choose a valid branch or commit.')
  if (hash.test(base)) {
    try {
      const revision = (
        await git(cwd, ['rev-parse', '--verify', '--end-of-options', base + '^{commit}'])
      ).trim()
      if (revision === base) return { kind: 'commit', name: base.slice(0, 8), revision }
    } catch {
      /* A stored revision may have been pruned. */
    }
    throw new Error('This commit is unavailable in this checkout. Choose another base.')
  }
  const available = refs ?? (await branchRefs(cwd))
  const branch = available.find((b) => b.value === base) || available.find((b) => b.name === base)
  if (!branch) throw new Error('This branch is unavailable. Refresh and choose a valid comparison base.')
  try {
    const revision = (await git(cwd, ['merge-base', branch.revision, head])).trim()
    return { kind: 'branch', name: branch.name, revision }
  } catch {
    throw new Error('No common commit is available with this branch. Try a different base.')
  }
}

async function againstBase(cwd, state, base, target, refs) {
  const exact = target !== undefined && target !== null && target !== ''
  if (
    exact &&
    (typeof base !== 'string' || !hash.test(base) || typeof target !== 'string' || !hash.test(target))
  )
    throw new Error('A run comparison requires two full commit IDs.')
  if (!exact && state.unborn) throw new Error('A branch comparison needs a committed HEAD.')
  const comparison = await resolveBase(cwd, base, state.head, refs)
  if (exact) comparison.target = (await resolveBase(cwd, target, state.head)).revision
  const revisions = exact ? [comparison.revision, comparison.target] : [comparison.revision]
  const names = await git(cwd, [
    ...state.overrides,
    ...diffOptions,
    '--name-status',
    '-z',
    ...revisions,
    '--',
  ])
  const parts = names.split('\0')
  const rows = new Map()
  const recreated = new Set()
  for (let i = 0; parts[i]; i++) {
    const code = parts[i][0]
    const oldPath = code === 'R' ? parts[++i] : undefined
    const path = parts[++i]
    const local = exact ? undefined : state.rows.get(path)
    const modified = { A: 'added', D: 'deleted', R: 'renamed', U: 'conflict' }[code] || 'modified'
    const status = local?.status === 'conflict' ? 'conflict' : modified
    rows.set(path, {
      path,
      oldPath,
      status,
      additions: 0,
      deletions: 0,
      staged: !!local?.staged,
      unstaged: !!local?.unstaged,
    })
  }
  // Never fold today's staged, modified, or untracked paths into a
  // recorded commit pair, even when the same paths changed in that run.
  if (exact) return { ...state, rows, recreated, comparison, revisions }
  for (const row of state.rows.values()) {
    if (row.status !== 'untracked' && !state.recreated.has(row.path)) continue
    // A file deleted since the base may now be present as an untracked
    // replacement. Diff its actual bytes against the original blob.
    if (rows.get(row.path)?.status === 'deleted') {
      rows.get(row.path).status = 'modified'
      recreated.add(row.path)
    } else if (!rows.has(row.path)) {
      rows.set(row.path, { ...row, status: 'untracked' })
    }
  }
  return { ...state, rows, recreated, comparison, head: comparison.revision, revisions }
}

export async function changes(cwd, base = '', target = '') {
  const current = await inspect(cwd)
  const [refs, commits] = current.unborn
    ? [[], []]
    : await Promise.all([branchRefs(cwd), recentCommits(cwd, current.head)])
  const state =
    (base ?? '') === '' && (target ?? '') === ''
      ? current
      : await againstBase(cwd, current, base, target, refs)
  const { branch, rows, overrides, revisions = [current.head] } = state
  const files = [...rows.values()].slice(0, fileLimit)
  let truncated = rows.size > fileLimit
  if (files.some((row) => row.status !== 'untracked')) {
    const present = parseCounts(
      await git(cwd, [...overrides, ...diffOptions, '--numstat', '-z', ...revisions, '--']),
      rows,
    )
    // --name-status can include a stale stat entry without an index
    // refresh. --numstat compares content, including 0/0 mode changes.
    if (state.comparison)
      for (const row of files) if (row.status === 'modified' && !present.has(row.path)) rows.delete(row.path)
  }
  for (const row of files) {
    if (state.recreated.has(row.path)) {
      const changed = await compareReplacement(cwd, state, row, false)
      if (!changed && state.comparison) rows.delete(row.path)
      continue
    }
    if (row.status !== 'untracked') continue
    try {
      if ((await untracked(cwd, row, false)).truncated) truncated = true
    } catch {
      truncated = true
    }
  }
  return {
    branch,
    cwd,
    files: files.filter((row) => rows.has(row.path)),
    truncated,
    revision: current.unborn ? undefined : current.head,
    bases: [...refs, ...commits],
    comparison: state.comparison,
  }
}

export async function diff(cwd, path, base = '', target = '') {
  const current = await inspect(cwd)
  const state =
    (base ?? '') === '' && (target ?? '') === '' ? current : await againstBase(cwd, current, base, target)
  const { rows, overrides, revisions = [current.head] } = state
  const row = rows.get(path)
  if (!row) throw new Error('Select a changed file in this checkout. Refresh if it has moved.')
  if (state.recreated.has(path)) return compareReplacement(cwd, state, row, true)
  if (row.status === 'untracked') return untracked(cwd, row, true)
  const paths = row.oldPath ? [row.oldPath, row.path] : [row.path]
  const text = await git(cwd, [...overrides, ...diffOptions, ...revisions, '--', ...paths], previewLimit)
  const binary = /^Binary files .* differ$/m.test(text)
  return { diff: text, binary, truncated: Buffer.byteLength(text) >= previewLimit - 4 }
}
