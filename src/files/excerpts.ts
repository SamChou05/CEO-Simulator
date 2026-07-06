import type { Action } from '../types'

export type Preview = { path: string; text: string; binary: boolean; size: number; truncated: boolean }
export type Excerpt = { source: Preview; citation: string; context: string }
export type Selection = { excerpt: Excerpt; add: boolean }

export const excerptLimit = 6
export const contextLimit = 12000

export function cite(
  source: Preview,
  start: number,
  end: number,
  snippet: string,
  partial: boolean,
): Excerpt {
  const citation = source.path + '#L' + start + (end > start ? '-L' + end : '')
  // A longer fence keeps snippets containing fenced code blocks intact.
  let length = 3
  for (const run of snippet.matchAll(/~+/g)) length = Math.max(length, run[0].length + 1)
  const fence = '~'.repeat(length)
  const label = 'Source excerpt from ' + citation + (partial ? ' (last line truncated)' : '')
  return { source, citation, context: [label, fence, snippet, fence].join('\n') }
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

// Read once per distinct file via the same checkout, ignore and private-content
// checks as the viewer. Compare each pick against its original bounded preview.
export async function checkExcerpts(act: Action, worker: string, excerpts: Excerpt[]) {
  const { paths } = combine(excerpts)
  const fresh = new Map<string, Preview>()
  await Promise.all(
    paths.map(async (path) => {
      try {
        fresh.set(path, await act('readFile', { worker, path }))
      } catch {
        // Missing and newly restricted files are both unavailable.
      }
    }),
  )
  return excerpts.filter(({ source }) => !unchanged(source, fresh.get(source.path)))
}
