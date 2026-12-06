import { validCheckoutId } from '../server/files/scope.mjs'
import { agentLabels } from './agentLabel'
import { relativeFile } from './files/shortcuts'
import type { Preview } from './files/excerpts'
import type { Changes } from './Git'
import type { Action, Project } from './types'

export type Checkout = { id: string; label: string; cwd: string; skin?: number }
export type Side = { source?: Preview; notice?: string; error?: string }

export function checkouts(p: Project) {
  if (!p.cwd || p.demo) return []
  const names = agentLabels(p.workers)
  const counts = new Map<string, number>()
  for (const { id } of p.workers) counts.set(id, (counts.get(id) || 0) + 1)
  const options: Checkout[] = [{ id: '', label: 'Shared checkout', cwd: p.cwd }]
  for (const w of p.workers) {
    if (!w.id || !w.cwd || w.cwd === p.cwd || counts.get(w.id) !== 1) continue
    const label = (names.get(w.id) || w.name) + (w.archived ? ' (archived)' : '')
    options.push({ id: w.id, label, cwd: w.cwd, skin: w.skin })
  }
  return options
}

async function local(act: Action, item: Checkout) {
  try {
    const state: Changes = await act('changes', { worker: item.id, base: '', target: '' })
    if (state.cwd !== item.cwd || state.comparison || !state.branch) throw new Error('Checkout changed.')
    return state
  } catch (error) {
    throw new Error(item.label + ' · ' + (error instanceof Error ? error.message : 'Checkout unavailable.'))
  }
}

function paths(state: Changes) {
  return new Set(
    state.files.flatMap((f) => (f.oldPath ? [f.path, f.oldPath] : [f.path])).filter(relativeFile),
  )
}

// The union includes local edits on either side and the exact delta between
// their HEADs. A rename contributes both paths, never a cross-path pairing.
export async function worktreeChanges(act: Action, left: Checkout, right: Checkout) {
  const [a, b] = await Promise.all([local(act, left), local(act, right)])
  const first = paths(a),
    second = paths(b)
  let commits = new Set<string>()
  let warning = ''
  const base = a.revision,
    target = b.revision
  if (base && target && base !== target) {
    try {
      const delta: Changes = await act('changes', { worker: right.id, base, target })
      if (delta.cwd !== b.cwd || delta.comparison?.revision !== base || delta.comparison.target !== target)
        throw new Error()
      commits = paths(delta)
      if (delta.truncated) warning = 'Only some paths are listed.'
    } catch {
      warning = 'Couldn’t list differences between commits. Showing local edits.'
    }
  }
  if (a.truncated || b.truncated) warning += ' Local changes may be incomplete.'
  const groups = [
    { label: 'Edited in both', paths: [...first].filter((path) => second.has(path)) },
    {
      label: 'Other local edits',
      paths: [...first, ...second].filter((path) => first.has(path) !== second.has(path)),
    },
    {
      label: 'Different commits',
      paths: [...commits].filter((path) => !first.has(path) && !second.has(path)),
    },
  ]
  const readers = [reader(left.id, a), reader(right.id, b)]
  return { states: [a, b], groups, warning: warning.trim(), readers }
}

// Once each side is identified, keep all subsequent files in the same
// checkout until the user explicitly refreshes or changes the pair.
function reader(worker: string, state: Changes) {
  let checkoutId: string | undefined
  return async (act: Action, path: string): Promise<Side> => {
    if (!relativeFile(path)) return { notice: 'Choose a relative, non-private path.' }
    const file = state.files.find((item) => item.path === path)
    if (file?.binary) return { notice: 'Binary file' }
    if (file?.status === 'deleted') return { notice: 'Deleted locally' }
    try {
      const list = await act('listFiles', { worker, query: path.slice(0, 256), checkoutId })
      if (
        !validCheckoutId(list?.checkoutId) ||
        list.branch !== state.branch ||
        (checkoutId && list.checkoutId !== checkoutId)
      )
        return { error: 'Checkout changed. Refresh to compare again.' }
      checkoutId = list.checkoutId
      if (list.files.filter((item: { path: string }) => item.path === path).length !== 1)
        return {
          notice: list.truncated
            ? 'Path unavailable in this partial list.'
            : 'Missing, ignored or private file',
        }
      const source: Preview = await act('readFile', { worker, path, checkoutId })
      if (source.path !== path || typeof source.text !== 'string' || source.text.length > 256 * 1024)
        return { error: 'Couldn’t verify this file. Refresh to try again.' }
      if (source.binary) return { notice: 'Binary file' }
      return { source }
    } catch (error) {
      return { error: error instanceof Error ? error.message : 'Couldn’t read this file.' }
    }
  }
}
