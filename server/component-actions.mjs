import { validOperation } from './component-contract.mjs'
import { privateText } from './files/private.mjs'
import { safePath } from './files/preview.mjs'
import { inspect } from './git.mjs'
import { origin } from './github/index.mjs'
import { uniqueWorker } from './worker-location.mjs'

// A result has to fit in the guest's state even after JSON escaping.
const limit = 8000
const fileLimit = 12
function preview(path, field, value, truncated) {
  const result = { path, [field]: value, truncated: !!truncated }
  if (JSON.stringify(result).length <= limit) return result
  result.truncated = true
  let low = 0,
    high = Math.min(value.length, limit)
  while (low < high) {
    const n = Math.ceil((low + high) / 2)
    result[field] = value.slice(0, n)
    if (JSON.stringify(result).length <= limit) low = n
    else high = n - 1
  }
  result[field] = value.slice(0, low).replace(/[\ud800-\udbff]$/, '')
  return result
}

async function read(action, path) {
  const file = await action({ type: 'readFile', path })
  if (file.binary || privateText(file.text)) throw new Error()
  return file
}

function shareablePatch(patch) {
  const { diff } = patch
  // Git inspects the current index again when producing a patch. Never
  // forward a newly detected rename or an additional path from that read.
  if (patch.binary || !diff.startsWith('diff --git ') || /\n(?:diff --|rename from |copy from )/.test(diff))
    return false
  if (/^(?:(?:new file|deleted file|old|new) mode|index \S+) 120000$/m.test(diff)) return false
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(diff)) return false
  // Git prefixes removed lines and sometimes includes context in hunk titles.
  return !privateText(diff.replace(/^(?:[-+ ]|@@ [^\n@]+ @@ )/gm, ''))
}

// Git's ordinary Changes view can include sensitive paths and old contents.
// Check each selected file on both sides before sharing anything with JS.
async function changes(p, action, path = '') {
  if (path && !safePath(path)) throw new Error()
  const rows = p.demo ? (await action({ type: 'changes' })).files : [...(await inspect(p.cwd)).rows.values()]
  const selection = path ? rows.filter((row) => row.path === path) : rows
  if (path && !selection.length) throw new Error()
  let diff = ''
  let truncated = false
  for (const row of selection.slice(0, fileLimit)) {
    try {
      // A rename would silently expand a single-path grant to a second path.
      if (!safePath(row.path) || row.oldPath) throw new Error()
      if (!p.demo && row.status !== 'deleted') await read(action, row.path)
      const patch = await action({ type: 'diff', path: row.path })
      if (!shareablePatch(patch)) throw new Error()
      diff += patch.diff
      truncated ||= !!patch.truncated
      if (diff.length > limit) break
    } catch {
      if (path) throw new Error()
      truncated = true
    }
  }
  return preview(path, 'diff', diff, truncated || selection.length > fileLimit)
}

async function github(action, expectedRepo) {
  if (
    typeof expectedRepo !== 'string' ||
    !expectedRepo ||
    expectedRepo.length > 140 ||
    privateText(expectedRepo)
  )
    throw new Error()
  // githubAction resolves the current origin and checks this approval before invoking gh.
  const list = await action({ type: 'githubList', state: 'open', repo: expectedRepo })
  if (privateText(list.repo) || list.repo.toLowerCase() !== expectedRepo.toLowerCase()) throw new Error()
  const result = { repo: list.repo, items: [], truncated: !!list.truncated }
  for (const { kind, number, title, author } of list.items) {
    if (privateText(title) || privateText(author)) {
      result.truncated = true
      continue
    }
    result.items.push({ kind, number, title, author })
    if (JSON.stringify(result).length > limit) {
      result.items.pop()
      result.truncated = true
      break
    }
  }
  return result
}

const errors = {
  readFile: 'Could not read this file. Choose a regular, non-private text file in the project.',
  gitDiff: 'Could not read these changes. Choose a changed, non-private text file in the project.',
  githubIssues: 'Could not list issues and pull requests. Check the GitHub origin and gh sign-in.',
  createTask: 'Could not confirm the assignment. Check the recipient and task queue before trying again.',
  launchAgent:
    'Could not confirm the new agent. Check the name, Codex connection and project before trying again.',
}

function scope(workspace, project) {
  const projects = workspace.projects.filter((p) => p.id === project)
  if (typeof project !== 'string' || !project || projects.length !== 1)
    throw new Error('Project unavailable. Refresh and try again.')
  const [p] = projects
  const cwd = p.cwd
  const current = () => {
    if (!workspace.projects.includes(p) || project !== p.id || cwd !== p.cwd)
      throw new Error('Project changed. Refresh and try again.')
  }
  return { p, current }
}

// Local Git metadata for the host review dialog. No gh or network call.
export async function componentOrigin(workspace, project) {
  const { p, current } = scope(workspace, project)
  try {
    if (p.demo || !p.cwd) throw new Error()
    const repo = await origin(p.cwd)
    current()
    if (privateText(repo)) throw new Error()
    return repo
  } catch {
    throw new Error('Could not verify this project’s GitHub origin.')
  }
}

// Only the host can submit a reviewed operation. Never spread guest fields
// into an action. The coordinator owns write receipts, replay and dispatch.
export async function componentAction(workspace, body) {
  const { project, key, operation: op, expectedIsolated, expectedTaskOwner, expectedRepo } = body ?? {}
  if (
    !validOperation(op) ||
    op.kind === 'api' ||
    typeof key !== 'string' ||
    !/^[\w-]{1,128}$/.test(key) ||
    Object.keys(body).some(
      (k) =>
        !['project', 'key', 'operation', 'expectedIsolated', 'expectedTaskOwner', 'expectedRepo'].includes(k),
    ) ||
    (op.kind !== 'launchAgent' && expectedIsolated !== undefined) ||
    (op.kind !== 'createTask' && expectedTaskOwner !== undefined) ||
    (op.kind !== 'githubIssues' && expectedRepo !== undefined)
  )
    throw new Error('Invalid component request.')
  const { p, current } = scope(workspace, project)
  const action = async (fields) => {
    current()
    const result = await workspace.action({ ...fields, project, key })
    current()
    return result
  }
  try {
    switch (op.kind) {
      case 'readFile': {
        const file = await read(action, op.path)
        return preview(op.path, 'text', file.text, file.truncated)
      }
      case 'gitDiff': {
        const result = await changes(p, action, op.path)
        current()
        return result
      }
      case 'githubIssues':
        if (p.demo) throw new Error()
        return await github(action, expectedRepo)
      case 'launchAgent': {
        if (workspace.runtimeWrites.hold(p) || expectedIsolated !== !!p.isolated) throw new Error()
        const worker = await action({
          type: 'worker',
          name: op.name,
          role: op.role,
          isolated: expectedIsolated,
          receiveDelegation: false,
          ...(!p.demo && { accountId: 'default', expectedProvider: 'codex' }),
        })
        if (worker !== key) throw new Error()
        return { worker }
      }
      case 'createTask': {
        const owner = uniqueWorker(p, op.worker)
        if (
          workspace.runtimeWrites.hold(p) ||
          !owner ||
          owner.archived ||
          owner.provider === 'claude' ||
          (p.demo
            ? expectedTaskOwner !== undefined
            : typeof expectedTaskOwner !== 'string' || !/^[a-f0-9]{64}$/.test(expectedTaskOwner))
        )
          throw new Error()
        const task = await action({
          type: 'task',
          title: op.title,
          worker: op.worker,
          ...(!p.demo && { expectedTaskOwner }),
          ...(!p.demo && owner.lead && { delegation: { mode: 'off' } }),
        })
        if (task !== key) throw new Error()
        return { task, worker: op.worker }
      }
    }
  } catch {
    // Tool errors may include absolute paths, stderr or token-bearing URLs.
    throw new Error(errors[op.kind])
  }
}
