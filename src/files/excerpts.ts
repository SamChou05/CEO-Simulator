import type { Action } from '../types'
import type { DropTarget } from './agentDrop'
import { checkoutChanged, validCheckoutId } from '../../server/files/scope.mjs'

export type Preview = { path: string; text: string; binary: boolean; size: number; truncated: boolean }
export type Excerpt = {
  source: Preview
  start: number
  end: number
  snippet: string
  citation: string
  context: string
}
export type Selection = { excerpt: Excerpt; add: boolean; target?: DropTarget }

export const excerptLimit = 6
export const contextLimit = 12000

export function sourceLines(text: string) {
  const rows = text.split(/\r\n?|\n/)
  if (!rows.at(-1)) rows.pop()
  return rows
}

export function citationFor(path: string, start: number, end: number) {
  return path + '#L' + start + (end > start ? '-L' + end : '')
}

export function fenced(snippet: string) {
  // A longer fence keeps snippets containing fenced code blocks intact.
  let length = 3
  for (const run of snippet.matchAll(/~+/g)) length = Math.max(length, run[0].length + 1)
  const fence = '~'.repeat(length)
  return [fence, snippet, fence].join('\n')
}

export function cite(source: Preview, start: number, end: number, snippet: string): Excerpt {
  const citation = citationFor(source.path, start, end)
  const context = 'Source excerpt from ' + citation + '\n' + fenced(snippet)
  return { source, start, end, snippet, citation, context }
}

export function combine(excerpts: Excerpt[]) {
  const paths = [...new Set(excerpts.map((item) => item.source.path))]
  const context = excerpts.map((item) => item.context).join('\n\n')
  return { paths, context }
}

export function addWarning(excerpts: Excerpt[], next: Excerpt) {
  if (excerpts.some((item) => item.citation === next.citation))
    return 'The file changed. Remove the old excerpt in review.'
  if (excerpts.length >= excerptLimit) return 'Remove an excerpt to add another.'
  if (combine([...excerpts, next]).context.length > contextLimit)
    return 'Select fewer lines. The 12,000-character limit includes citations.'
  return ''
}

export function unchanged(source: Preview, current?: Preview) {
  return (
    !!current &&
    !current.binary &&
    current.path === source.path &&
    current.text === source.text &&
    current.size === source.size &&
    current.truncated === source.truncated
  )
}

// Bind every follow-up read (including search retries) to the original list.
// The action transport carries error messages, not typed error codes.
export function checkedRead(act: Action, checkoutId: string | undefined, expire: () => void): Action {
  return async (type, data) => {
    try {
      if (!validCheckoutId(checkoutId)) throw new Error(checkoutChanged)
      return await act(type, { ...data, checkoutId })
    } catch (error) {
      if (error instanceof Error && error.message.includes(checkoutChanged)) expire()
      throw error
    }
  }
}

// Read once per distinct file via the same checkout, ignore and private-content
// checks as the viewer. Compare each pick against its original bounded preview.
export async function readSources(act: Action, worker: string, paths: string[]) {
  const fresh = new Map<string, Preview>()
  await Promise.all(
    [...new Set(paths)].map(async (path) => {
      try {
        const source: Preview = await act('readFile', { worker, path })
        if (
          source.path === path &&
          !source.binary &&
          typeof source.text === 'string' &&
          source.text.length <= 256 * 1024
        )
          fresh.set(path, source)
      } catch {
        // Missing and newly restricted files are both unavailable.
      }
    }),
  )
  return fresh
}

export async function checkExcerpts(act: Action, worker: string, excerpts: Excerpt[]) {
  const fresh = await readSources(
    act,
    worker,
    excerpts.map(({ source }) => source.path),
  )
  return excerpts.filter(({ source }) => !unchanged(source, fresh.get(source.path)))
}
