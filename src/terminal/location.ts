import { validCheckoutId } from '../../server/files/scope.mjs'
import { parseLocation } from '../files/location'
import type { Action, Panel, Project } from '../types'

type Catalog = { root?: string; cwd: string; branch: string }

// Terminal output is untrusted. The whole selection must be one location.
// More unusual Git names can still be opened literally in the Files filter.
export function terminalAddress(text: string) {
  const [location] = parseLocation(text)
  if (location && /^[\p{L}\p{M}\p{N}@+._/\[\]-]+$/u.test(location.path)) return text
}

// The terminal is scoped to the configured checkout, even if a command
// changed its own working directory. A shared agent keeps its task identity.
export function terminalTarget(p: Project, worker = '', catalog?: Catalog) {
  if (!p.id || !p.cwd || p.demo) return
  const owners = worker ? p.workers.filter((w) => w.id === worker) : []
  if (worker && (owners.length !== 1 || owners[0].archived)) return
  const owner = owners[0]
  const cwd = owner?.cwd || p.cwd
  const branch = owner?.cwd ? owner.branch : p.branch
  if (catalog && (catalog.root !== p.cwd || catalog.cwd !== cwd || (branch && branch !== catalog.branch)))
    return
  return JSON.stringify([p.id, p.cwd, worker, owner?.cwd, branch])
}

export async function terminalFile(
  p: Project,
  worker: string,
  catalog: Catalog,
  input: string,
  act: Action,
): Promise<Panel> {
  const target = terminalTarget(p, worker, catalog)
  const { branch } = catalog
  // Detached and truncated display labels cannot uniquely identify a ref.
  if (!target || !branch)
    throw new Error('Check the terminal checkout and refresh actions before opening Files.')
  if (branch.length >= 256 || /^[0-9a-f]{8}$/.test(branch))
    throw new Error('This branch label cannot verify the checkout. Choose the file directly in Files.')
  if (!terminalAddress(input)) throw new Error('Select one relative location, like src/app.ts:42.')
  const candidates = parseLocation(input)
  const location = candidates[0]
  const source = p.workers.find((w) => w.id === worker)?.cwd ? worker : ''
  const list = await act('listFiles', { worker: source, query: location.path })
  if (!validCheckoutId(list?.checkoutId) || list.branch !== branch)
    throw new Error('The terminal checkout changed. Refresh actions and select the location again.')

  // Never resolve an address to a different path, even if it is the only
  // match. A capped listing might be hiding a literal filename or prefix.
  const names = new Set([input, ...candidates.map((c) => c.path)])
  const matches = list.files.filter(({ path }: { path: string }) => names.has(path))
  if (list.truncated !== false || matches.length > 1 || (matches.length && matches[0].path !== location.path))
    throw new Error('This location is ambiguous. Choose the exact file in Files and use Go to line.')
  if (!matches.length)
    throw new Error('File unavailable. Check the path and capitalization in this checkout.')
  return {
    kind: 'files',
    worker: worker || undefined,
    file: location.path,
    terminalLocation: { target, branch, checkoutId: list.checkoutId, location },
  }
}
