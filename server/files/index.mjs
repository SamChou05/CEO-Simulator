import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { dispatchBranches, git, verifyCheckout } from '../git.mjs'
import { examples } from './demo.mjs'
import { readPreview, regularFile, safePath } from './preview.mjs'
import { literalPattern, searchFiles } from './search.mjs'
import { stale } from './pages.mjs'

const unavailable =
  'Choose a regular file in this checkout. Missing, ignored and private files are unavailable.'
const fileLimit = 2000
const listLimit = 1024 * 1024

async function checkout(project, cwd) {
  // Verify the registered worktree relationship in both directions. An agent's
  // old directory may have been replaced with a different valid repository.
  try {
    if (cwd !== project && !dispatchBranches(project, project).has(cwd)) throw new Error()
    const branch = dispatchBranches(project, cwd).get(cwd)
    await verifyCheckout(cwd)
    return branch
  } catch {
    throw new Error('This checkout is missing, moved or no longer part of the project.')
  }
}

// The Git adapter disables hooks, optional writes and pathspec expansion. The
// status tag distinguishes untracked entries without running diff filters.
async function candidates(cwd, { query = '', scope = '', exact = false } = {}) {
  // Match complete path components, including in demo and on case-insensitive
  // filesystems. A trailing slash explicitly selects descendants only.
  const prefix = scope.endsWith('/') ? scope : scope + '/'
  const includes = (path) =>
    (!scope || path === scope || (!exact && path.startsWith(prefix))) &&
    (!query || path.toLowerCase().includes(query))
  const entries = new Map()
  let omitted = 0
  if (!cwd) {
    for (const path of examples.keys())
      if (includes(path)) entries.set(path, path === 'tests/session.test.ts')
    return { entries, omitted }
  }
  const args = ['ls-files', '-z', '-t', '--cached', '--others', '--exclude-standard', '--']
  if (scope) args.push(scope.replace(/\/$/, ''))
  const raw = await git(cwd, args, exact ? 64 * 1024 : 16 * 1024 * 1024)
  for (let start = 0; start < raw.length;) {
    const end = raw.indexOf('\0', start)
    if (end < 0) throw new Error('Incomplete file list.')
    const path = raw.slice(start + 2, end)
    if (includes(path)) {
      if (safePath(path)) entries.set(path, raw[start] === '?')
      else omitted++
      if (entries.size + omitted > 200_000) throw new Error('Too many files.')
    }
    start = end + 1
  }
  return { entries, omitted }
}

async function listFiles(cwd, query, branch) {
  const { entries } = await candidates(cwd, { query })
  const paths = [...entries.keys()].sort()
  const files = []
  const parents = new Map()
  let total = 0
  let bytes = 0
  // A Git index may retain deleted paths, submodules or links. Check in small
  // batches to avoid a promise per file in large repositories.
  for (let i = 0; i < paths.length; i += 32) {
    const batch = paths.slice(i, i + 32)
    const available = await Promise.all(
      batch.map((path) => !cwd || regularFile(join(cwd, path), parents).catch(() => false)),
    )
    for (const [index, path] of batch.entries()) {
      if (!available[index]) continue
      total++
      if (files.length >= fileLimit || bytes >= listLimit) continue
      const row = { path, untracked: entries.get(path) }
      bytes += Buffer.byteLength(JSON.stringify(row)) + 1
      if (bytes <= listLimit) files.push(row)
    }
  }
  return { files, branch: branch.slice(0, 256), total, truncated: files.length < total }
}

// A checkout can be replaced in the same location under the same branch.
async function searchIdentity(project, cwd, worker) {
  if (!cwd && project.demo) return 'demo'
  const current = worker && project.workers.find((w) => w.id === worker)
  if (project.demo || (worker && !current) || (current?.cwd || project.cwd) !== cwd) throw new Error(stale)
  const branch = await checkout(project.cwd, cwd)
  try {
    const ids = []
    for (const target of [cwd, join(cwd, '.git')]) {
      const { dev, ino, birthtimeNs } = await lstat(target, { bigint: true })
      ids.push([dev, ino, birthtimeNs].join(':'))
    }
    return JSON.stringify([project.cwd, cwd, branch, ...ids])
  } catch {
    throw new Error(stale)
  }
}

// Bound checkout verification, Git listings and content scans together.
let searching = 0
async function runSearch(project, cwd, pattern, { worker = '', scope = '', cursor }) {
  if (
    scope !== '' &&
    (typeof scope !== 'string' || scope.length > 4097 || !scope.trim() || !safePath(scope.replace(/\/$/, '')))
  )
    throw new Error(
      'Use an exact folder or file path relative to this checkout. Private paths are unavailable.',
    )
  if (cursor !== undefined && (typeof cursor !== 'string' || !cursor || cursor.length > 128))
    throw new Error(stale)
  if (searching >= 4) throw new Error('Other searches are running. Try again in a moment.')
  searching++
  try {
    const checkoutId = await searchIdentity(project, cwd, worker)
    const files = await candidates(cwd, { scope }).catch(() => {
      throw new Error('Could not search this checkout. Check its availability and size, then try again.')
    })
    const binding = [project.id, worker, checkoutId, scope]
    const result = await searchFiles(cwd, files, pattern, binding, cursor)
    if (checkoutId !== (await searchIdentity(project, cwd, worker))) throw new Error(stale)
    return result
  } finally {
    searching--
  }
}

export async function filesAction(p, a) {
  if (!['listFiles', 'readFile', 'searchFiles'].includes(a.type)) throw new Error('Unknown file action.')
  const { worker = '', query = '', path } = a
  const selected = worker && p.workers.find((w) => w.id === worker)
  if (typeof worker !== 'string' || (worker && !selected)) throw new Error('Choose an agent in this project.')
  if (a.type === 'listFiles' && (typeof query !== 'string' || query.length > 256))
    throw new Error('Filter by up to 256 characters.')
  if (a.type === 'readFile' && !safePath(path)) throw new Error(unavailable)

  const cwd = p.demo ? undefined : selected?.cwd || p.cwd
  if (a.type === 'searchFiles') return runSearch(p, cwd, literalPattern(query, a.caseSensitive), a)
  const branch = p.demo ? 'main' : await checkout(p.cwd, cwd)
  if (a.type === 'listFiles') {
    try {
      return await listFiles(cwd, query.trim().toLowerCase(), branch)
    } catch {
      // Git and filesystem errors can include absolute paths or private data.
      throw new Error('Could not list this checkout. Try a narrower filter or refresh the file list.')
    }
  }

  if (p.demo) {
    const text = examples.get(path)
    if (text === undefined) throw new Error(unavailable)
    return { path, text, binary: false, truncated: false, size: Buffer.byteLength(text) }
  }
  try {
    // A previous listing does not authorize a read. Check the exact path again
    // against the current index and ignore rules, including after a refresh.
    const { entries } = await candidates(cwd, { scope: path, exact: true })
    if (entries.has(path)) return await readPreview(cwd, path)
  } catch {
    throw new Error(unavailable)
  }
  throw new Error(unavailable)
}
