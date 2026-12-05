import { digest } from './digest'
import { contextLimit, sourceLines, type Preview } from './files/excerpts'
import { livePatch, type CurrentLine, type GitScope } from './GitJump'
import { quote, safeReviewPath } from './gitReviewDraft'
import { terminalTarget } from './terminal/location'
import type { Action, ChangedFile, Panel, Project } from './types'

export type ChangeLine = {
  kind: 'hunk' | 'add' | 'remove' | 'context' | 'note'
  text: string
  before?: number
  after?: number
}

export type Question = {
  mode: 'review' | 'explain'
  line: CurrentLine
  last: number
  text: string
}

// Preserve both sides of the change. Use parsed rows instead of copied DOM
// text, which may include controls, saved comments and unsaved edits.
export function selectedChange(
  rows: ChangeLine[],
  head: number,
  limit: number,
  selection?: [number, number],
) {
  let next = head + 1
  while (next < rows.length && rows[next].kind !== 'hunk') next++
  const [start, end] = selection ?? [head + 1, next - 1]
  if (!(start > head && start <= end && end < next))
    throw new Error('Select code within this change, or clear the selection to use the whole change.')
  if (end >= limit) throw new Error('Load the rest of this change or select fewer lines.')
  const picked = rows.slice(start, end + 1).filter((row) => row.before || row.after)
  if (!picked.some((line) => line.kind === 'add' || line.kind === 'remove'))
    throw new Error('Include an added or removed line in the selection.')
  const text = picked
    .map(({ text, before, after }) => {
      const label = !after ? '-' + before : !before ? '+' + after : ' ' + before + ' → ' + after
      return label + '  ' + quote(text)
    })
    .join('\n')
  if (text.length > contextLimit) throw new Error('Select fewer lines to fit the 12,000-character limit.')
  // Even a selection of only removed lines needs a verifiable current hunk.
  const current = rows.slice(head + 1, next).filter((row) => row.after)
  if (!current.length) throw new Error('This change has no current lines to verify.')
  if (current.length > contextLimit)
    throw new Error('This change is too large to verify. Select lines in Files instead.')
  const line = { after: current[0].after!, text: current[0].text }
  return { start, end, count: picked.length, line, last: current.at(-1)!.after!, text }
}

type Source = {
  state: GitScope
  file: ChangedFile
  base: string
  worker: string
  assignee: string
  patch: string
  verified: Panel
}

// Retain only identifiers, patch metadata and fingerprints while a task
// editor is open. In particular, do not close over the project or full diff.
function verifyPatch(
  scope: GitScope,
  file: ChangedFile,
  base: string,
  worker: string,
  owner: string,
  target: string,
  hash: string,
) {
  return async (act: Action, p: Project, recipient: string) => {
    if (
      terminalTarget(p, owner) !== target ||
      !terminalTarget(p, recipient, { root: p.cwd, cwd: scope.cwd, branch: scope.branch })
    )
      return false
    const current = await livePatch(scope, file, act, worker, base)
    return (await digest(current)) === hash
  }
}

export async function questionDraft(
  act: Action,
  p: Project,
  { worker, assignee, state, file, base, patch, verified }: Source,
  question: Question,
): Promise<Panel> {
  const { path } = file
  const location = verified.diffLocation
  const { branch, cwd, revision, comparison } = state
  if (
    !location ||
    location.path !== path ||
    !safeReviewPath(path) ||
    !terminalTarget(p, assignee, { root: p.cwd, cwd, branch })
  )
    throw new Error('Choose a current checkout with an available agent.')
  const { checkoutId } = location
  const source: Preview = await act('readFile', { worker, path, checkoutId })
  if (source?.path !== path || !location.matches?.(source))
    throw new Error('The current lines changed or are outside the file preview. Refresh Changes.')
  const start = question.line.after
  const end = question.last
  const snippet = sourceLines(source.text)
    .slice(start - 1, end)
    .join('\n')
  const hash = await digest(patch)
  const reference = Object.entries({
    Path: path,
    'Previous path': file.oldPath,
    Checkout: cwd,
    Branch: branch,
    HEAD: revision,
    'Base ref': comparison?.kind === 'branch' ? base : undefined,
    Base: comparison?.revision,
  }).flatMap(([label, value]) => (value ? [label + ' ' + quote(value)] : []))
  const explain = question.mode === 'explain'
  return {
    kind: 'task',
    worker: assignee,
    file: path,
    evidenceKind: 'review',
    contextDraft: [...reference, '', 'Working diff (− old, + current, old → current)', question.text].join(
      '\n',
    ),
    reviewDraft: {
      key: 'git-question:' + hash + ':' + question.mode,
      title: explain ? 'Explain this Git change' : 'Review this Git change',
      context: '',
      files: path,
      expected: explain
        ? 'Explain the behavior before and after this change. Do not edit files.'
        : 'Report potential regressions with line references and suggest tests. Do not edit files.',
    },
    fileEvidence: {
      project: p.id,
      worker,
      cwd,
      checkoutId,
      ranges: [{ path, start, end, digest: await digest(snippet) }],
      verifyDiff: verifyPatch(
        { branch, cwd, revision, comparison },
        file,
        base,
        worker,
        verified.worker || '',
        location.target,
        hash,
      ),
    },
  }
}
