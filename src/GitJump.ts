import { validCheckoutId } from '../server/files/scope.mjs'
import { sourceLines, type Preview } from './files/excerpts'
import { relativeFile } from './files/shortcuts'
import { terminalTarget } from './terminal/location'
import type { Action, ChangedFile, Panel, Project } from './types'
import type { Changes, Diff } from './Git'

export type CurrentLine = { after: number; text: string }

const commit = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/

// The renderer tolerates partial and unfamiliar formats. Navigation needs
// one complete unified patch and trustworthy new-side offsets.
export function validLines(patch: Diff, path?: string, line?: CurrentLine, preview?: string[]) {
  if (patch.truncated || patch.binary || /[\0\ufffd]|\r(?!\n)/.test(patch.diff)) return false
  const rows = patch.diff.replace(/\r?\n$/, '').split(/\r?\n/)
  if (!rows[0].startsWith('diff --git ')) return false
  let before = 0,
    after = 0,
    oldLeft = 0,
    newLeft = 0,
    found = false
  let current = '',
    hunk = false,
    selectedHunk = false
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i]
    if (row.startsWith('diff --git ') || row.startsWith('@@@')) return false
    if (row.startsWith('@@ ')) {
      const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(row)
      if (!header || !current || oldLeft || newLeft) return false
      const start = +header[1],
        end = +header[3]
      oldLeft = Number(header[2] ?? 1)
      newLeft = Number(header[4] ?? 1)
      // An empty side numbers the line immediately before the change.
      const oldStart = start + (oldLeft ? 0 : 1)
      const newStart = end + (newLeft ? 0 : 1)
      if (
        ![oldStart + oldLeft, newStart + newLeft].every(Number.isSafeInteger) ||
        !oldStart ||
        !newStart ||
        oldStart < before ||
        oldStart - before !== newStart - after
      )
        return false
      before = oldStart
      after = newStart
      hunk = true
      selectedHunk = !!line && line.after >= after && line.after < after + newLeft
    } else if (!hunk) {
      if (/(?:mode|^index \S+) (?:120000|160000)$/.test(row) || row === '+++ /dev/null') return false
      if (row.startsWith('+++ ')) {
        if (current || !row.startsWith('+++ b/') || !rows[i - 1].startsWith('--- ')) return false
        current = row.slice(6).replace(/\t$/, '')
      }
    } else if (row === '\\ No newline at end of file') continue
    else {
      if (!/^[ +\-]/.test(row)) return false
      if (row[0] !== '+') {
        if (--oldLeft < 0) return false
        before++
      }
      if (row[0] !== '-') {
        if (--newLeft < 0) return false
        // Repeated lines (including blanks and braces) need their surrounding
        // hunk to match too. Never relocate one by searching for its text.
        if (preview && selectedHunk && preview[after - 1] !== row.slice(1)) return false
        if (!line || (line.after === after && line.text === row.slice(1))) found = true
        after++
      }
    }
  }
  return found && !oldLeft && !newLeft && (!path || path === current)
}

export function matchesLine(source: Preview, line: CurrentLine, patch?: Diff) {
  // Git numbers LFs. The viewer also splits bare CR, so fail closed there.
  if (source.binary || /\r(?!\n)/.test(source.text) || !Number.isSafeInteger(line.after)) return false
  const rows = sourceLines(source.text)
  if (source.truncated && !source.text.endsWith('\n')) rows.pop()
  return (
    line.after > 0 &&
    rows[line.after - 1] === line.text &&
    (!patch || validLines(patch, source.path, line, rows))
  )
}

function safeEntry(state: Changes, file: ChangedFile) {
  // The summary can be partial because of an unrelated large file.
  // Require this exact entry and its complete patch on both reads.
  const rows = state.files.filter((item) => item.path === file.path)
  const current = rows[0]
  return (
    rows.length === 1 &&
    !current.binary &&
    ['modified', 'renamed', 'added', 'untracked'].includes(current.status) &&
    current.status === file.status &&
    current.oldPath === file.oldPath &&
    current.staged === file.staged &&
    current.unstaged === file.unstaged &&
    current.additions === file.additions &&
    current.deletions === file.deletions
  )
}

export function canJump(
  p: Project,
  owner: string,
  state: Changes,
  file: ChangedFile,
  patch: Diff,
  base = '',
  target = '',
  line?: CurrentLine,
) {
  const { branch, cwd, comparison, revision } = state
  if (
    !cwd ||
    !branch ||
    branch.length >= 256 ||
    /^[a-f0-9]{8}$/.test(branch) ||
    !terminalTarget(p, owner, { root: p.cwd, cwd, branch })
  )
    return false
  if (
    target ||
    comparison?.target ||
    !!base !== !!comparison ||
    (!comparison && !file.staged && !file.unstaged) ||
    (comparison?.kind === 'commit' && base !== comparison.revision) ||
    (comparison && !commit.test(comparison.revision))
  )
    return false
  if (!revision ? comparison || !['added', 'untracked'].includes(file.status) : !commit.test(revision))
    return false
  return (
    !file.binary &&
    file.path.length <= 256 &&
    relativeFile(file.path) &&
    !/^[a-z][a-z\d+.-]*:/i.test(file.path) &&
    safeEntry(state, file) &&
    validLines(patch, file.path, line)
  )
}

export type GitScope = Pick<Changes, 'cwd' | 'branch' | 'revision' | 'comparison'>

// Both a file jump and a review draft must still refer to the same patch,
// even if the file names, branch and line counts have stayed the same.
export async function livePatch(
  scope: GitScope,
  file: ChangedFile,
  act: Action,
  worker: string,
  base: string,
) {
  const { comparison } = scope
  const stale = new Error('The checkout or diff changed. Refresh Changes and try again.')
  const live: Changes = await act('changes', { worker, base, target: '' })
  if (
    live.cwd !== scope.cwd ||
    live.branch !== scope.branch ||
    live.revision !== scope.revision ||
    live.comparison?.revision !== comparison?.revision ||
    live.comparison?.kind !== comparison?.kind ||
    live.comparison?.name !== comparison?.name ||
    live.comparison?.target ||
    !safeEntry(live, file)
  )
    throw stale
  const patch: Diff = await act('diff', {
    worker,
    path: file.path,
    base: comparison?.revision || base,
    target: '',
  })
  if (!patch.diff || patch.binary || patch.truncated) throw stale
  return patch.diff
}

// Git has no checkout token. Verify the literal file and bind the Files panel
// to that token, then compare the live working diff with the reviewed copy.
export async function jumpPanel(
  p: Project,
  owner: string,
  state: Changes,
  file: ChangedFile,
  patch: Diff,
  act: Action,
  line?: CurrentLine,
  base = '',
): Promise<Panel> {
  const stale = new Error('The checkout or diff changed. Refresh Changes and try again.')
  const target = terminalTarget(p, owner)
  if (!target || !canJump(p, owner, state, file, patch, base, '', line)) throw stale
  const worker = p.workers.find((w) => w.id === owner)?.cwd ? owner : ''
  const { path } = file
  const { branch } = state
  const list = await act('listFiles', { worker, query: path })
  if (
    !validCheckoutId(list?.checkoutId) ||
    list.branch !== branch ||
    list.truncated !== false ||
    list.files.filter((item: { path: string }) => item.path === path).length !== 1
  )
    throw new Error('This file is unavailable in the current checkout. Refresh Changes.')
  if ((await livePatch(state, file, act, worker, base)) !== patch.diff) throw stale
  return {
    kind: 'files',
    worker: owner || undefined,
    file: path,
    diffLocation: {
      target,
      branch,
      checkoutId: list.checkoutId,
      path,
      ...(line && {
        location: { path, start: line.after, end: line.after },
        matches: (source: Preview) => matchesLine(source, line, patch),
      }),
    },
  }
}
