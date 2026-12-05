import { digest } from '../digest'
import { lineFingerprint } from './lineFingerprint'
import { unique } from '../records'
import type { Action, Project } from '../types'
import {
  checkedRead,
  citationFor,
  cite,
  combine,
  contextLimit,
  excerptLimit,
  readSources,
  sourceLines,
  type Excerpt,
  type Preview,
} from './excerpts'

type Range = { path: string; start: number; end: number; digest: string }

// Symbol keys survive a refreshed draft spread, while staying out of the
// serialized panel key, persisted state and task payload.
export const checkoutLifetime = Symbol('checkoutLifetime')

// Only this metadata travels with the editable panel. The original source text
// stays in contextDraft and the viewer, never in the evidence record.
export type FileEvidence = {
  project: string
  worker: string
  cwd: string
  checkoutId?: string
  // Local only. Retire even a response that left the server before a checkout switch.
  [checkoutLifetime]?: AbortSignal
  ranges: Range[]
  // A local edit is reviewed against a single complete file, including
  // surrounding lines. Never relocate or refresh just one side of an edit.
  editHash?: string
  // A working-tree review also depends on the original base and removed lines.
  // The verifier lives only in this tab, never in the task or its evidence.
  verifyDiff?: (act: Action, p: Project, worker: string) => Promise<boolean>
}
export type CapturedExcerpt = Excerpt & { range: Range }
export type FileEvidenceCheck = {
  status: 'current' | 'changed' | 'unavailable' | 'checkout'
  message: string
  reviewId?: string
  refresh?: { context: string; edited: boolean; fileEvidence: FileEvidence }
}

export async function captureRange({ source, start, end, snippet }: Excerpt): Promise<Range> {
  return { path: source.path, start, end, digest: await digest(snippet) }
}

function sameCheckout(p: Project, worker: string, evidence: FileEvidence) {
  if (evidence[checkoutLifetime]?.aborted || p.id !== evidence.project || typeof evidence.worker !== 'string')
    return false
  const owner = unique(p.workers, worker)
  const original = unique(p.workers, evidence.worker)
  if (!owner || owner.archived || (evidence.worker && !original)) return false
  if (p.demo) return evidence.cwd === ''
  return !!p.cwd && (original?.cwd || p.cwd) === evidence.cwd && (owner.cwd || p.cwd) === evidence.cwd
}

function validRange(range: Range) {
  if (!range) return false
  const { path, start, end, digest } = range
  return (
    typeof path === 'string' &&
    path.length <= 4096 &&
    path === path.trim() &&
    !/[,\\\x00-\x1f]/.test(path) &&
    path.split('/').every((part) => part && part !== '.' && part !== '..') &&
    Number.isInteger(start) &&
    Number.isInteger(end) &&
    start >= 1 &&
    end >= start &&
    end <= 256 * 1024 &&
    end - start <= contextLimit &&
    typeof digest === 'string' &&
    /^[0-9a-f]{64}$/.test(digest)
  )
}

// Context is editable, so it cannot establish the file, location or digest.
// Only use a unique, authenticated block as a target for a proposed replacement.
async function originalBlock(source: Preview, range: Range, context: string) {
  const { path, start, end } = range
  const label = 'Source excerpt from ' + citationFor(path, start, end) + '\n'
  const offset = context.indexOf(label)
  if (offset < 0 || offset !== context.lastIndexOf(label)) return
  const lines = context.slice(offset + label.length).split('\n', end - start + 2)
  const snippet = lines.slice(1).join('\n')
  if (snippet.length > contextLimit || (await digest(snippet)) !== range.digest) return
  const block = cite(source, start, end, snippet).context
  const suffix = context[offset + block.length]
  if (context.startsWith(block, offset) && (!suffix || suffix === '\n')) return { offset, block, snippet }
}

// Delimit both ends so a shorter line cannot match the middle of a longer
// one. Searching the bounded preview avoids hashing every sliding window.
function locate(rows: string[], snippet: string) {
  if (!rows.length) return 0
  const file = '\n' + rows.join('\n') + '\n'
  const needle = '\n' + snippet + '\n'
  const first = file.indexOf(needle)
  if (first < 0) return 0
  if (file.indexOf(needle, first + 1) >= 0) return -1
  return file.slice(0, first).split('\n').length
}

const wrongCheckout: FileEvidenceCheck = {
  status: 'checkout',
  message:
    'The original project or checkout no longer matches the selected agent. Reopen Files and select the lines again.',
}
const unavailable: FileEvidenceCheck = {
  status: 'unavailable',
  message: 'Could not verify all source excerpts. Reopen Files to check the original lines.',
}
const changedDiff: FileEvidenceCheck = {
  status: 'changed',
  message:
    'The Git change could not be verified. Return to Changes, refresh the diff and select the lines again.',
}

export async function checkFileEvidence(
  act: Action,
  p: Project,
  worker: string,
  evidence: FileEvidence,
  context?: string,
): Promise<FileEvidenceCheck> {
  if (!sameCheckout(p, worker, evidence)) return wrongCheckout
  const { ranges } = evidence
  if (!Array.isArray(ranges) || !ranges.length || ranges.length > excerptLimit || !ranges.every(validRange))
    return unavailable
  if (evidence.verifyDiff) {
    try {
      if (!evidence.checkoutId || !(await evidence.verifyDiff(act, p, worker))) return changedDiff
    } catch {
      return changedDiff
    }
  }
  // An identity mismatch must disable Keep, even if another cited file is
  // missing. Only older, in-memory drafts lack a listing identity.
  let expired = false
  const read =
    evidence.checkoutId === undefined
      ? act
      : checkedRead(act, evidence.checkoutId, () => {
          expired = true
        })
  const sources = await readSources(
    read,
    evidence.worker,
    ranges.map((r) => r.path),
  )
  if (expired || !sameCheckout(p, worker, evidence)) return wrongCheckout
  try {
    if (evidence.editHash !== undefined) {
      const source = sources.get(ranges[0].path)
      if (
        !evidence.checkoutId ||
        ranges.length !== 1 ||
        !source ||
        source.truncated ||
        (await lineFingerprint(ranges[0], source)) !== evidence.editHash
      )
        return {
          status: 'changed',
          message: 'The file changed or is unavailable. Refresh Files and review the edit again.',
        }
    }
    // If every preview failed, distinguish a missing file from an unreachable
    // server before allowing an override. Keep never bypasses checkout identity.
    if (evidence.checkoutId && !sources.size) {
      const listing = await read('listFiles', {
        worker: evidence.worker,
        query: ranges[0].path.slice(0, 256),
      })
      if (listing.checkoutId !== evidence.checkoutId) return wrongCheckout
    }
    const lines = new Map<string, string[]>()
    const citations = ranges.map(({ path, start, end }) => {
      const source = sources.get(path)
      if (!source) return
      let rows = lines.get(path)
      if (!rows) {
        rows = sourceLines(source.text)
        if (source.truncated && !/[\r\n]$/.test(source.text)) rows.pop()
        lines.set(path, rows)
      }
      if (source.truncated && end > rows.length) return
      return { source, rows, text: rows.slice(start - 1, end).join('\n') }
    })
    const result = citations.every((item) => item !== undefined)
      ? await compare(citations, evidence, evidence.verifyDiff ? undefined : context)
      : unavailable
    if (result.status === 'current') return sameCheckout(p, worker, evidence) ? result : wrongCheckout
    // Refreshing only current lines would leave the old side of a diff stale.
    if (evidence.editHash !== undefined) return unavailable
    if (evidence.verifyDiff) return changedDiff
    // Bind Keep to the observed lines and any proposed moves, even when the
    // draft was edited and no refresh is available. Never retain raw previews.
    const reviewId = await digest(
      JSON.stringify([
        evidence.checkoutId,
        result.status,
        citations.map((item, i) => item && [ranges[i].end <= item.rows.length, item.text]),
        result.refresh?.fileEvidence.ranges,
      ]),
    )
    return sameCheckout(p, worker, evidence) ? { ...result, reviewId } : wrongCheckout
  } catch {
    return expired || !sameCheckout(p, worker, evidence) ? wrongCheckout : unavailable
  }
}

async function compare(
  citations: { source: Preview; rows: string[]; text: string }[],
  evidence: FileEvidence,
  context = '',
): Promise<FileEvidenceCheck> {
  const changed: FileEvidenceCheck = {
    status: 'changed',
    message: 'The cited lines changed. Reselect them in Files or keep the captured evidence.',
  }
  const ranges = evidence.ranges.map((range) => ({ ...range }))
  const replacements: { offset: number; block: string; next: string }[] = []
  const moved = new Set<string>()
  const edited = new Set<string>()
  for (const [index, range] of ranges.entries()) {
    const { source, rows, text } = citations[index]
    if (range.end <= rows.length && (await digest(text)) === range.digest) continue
    // Partial files cannot establish uniqueness. Bound the editable input too,
    // allowing space for manual notes and both fences of a long direct excerpt.
    if (source.truncated || !context || context.length > 4 * contextLimit) return changed
    const original = await originalBlock(source, range, context)
    if (!original) return changed
    const target = locate(rows, original.snippet)
    if (target < 0) return changed
    if (!target && (range.end > rows.length || text.length > contextLimit)) return changed
    const start = target || range.start
    const next = cite(source, start, start + range.end - range.start, target ? original.snippet : text)
    ranges[index] = await captureRange(next)
    replacements.push({ offset: original.offset, block: original.block, next: next.context })
    // Once a range has moved, another edited range in that file may point
    // at unrelated text. Do not guess its new position.
    if (target) moved.add(range.path)
    else edited.add(range.path)
    if (moved.has(range.path) && edited.has(range.path)) return changed
  }
  if (!replacements.length)
    return { status: 'current', message: 'All cited lines match the captured source.' }
  if (new Set(ranges.map((r) => citationFor(r.path, r.start, r.end))).size !== ranges.length) return changed
  let refreshed = context
  let boundary = refreshed.length
  for (const { offset, block, next } of replacements.sort((a, b) => b.offset - a.offset)) {
    if (offset + block.length > boundary) return changed
    refreshed = refreshed.slice(0, offset) + next + refreshed.slice(offset + block.length)
    boundary = offset
  }
  if (refreshed.length > Math.max(contextLimit, context.length)) return changed
  // A refresh can leave manual edits in other blocks. Only clear the marker
  // if the entire reference matches the current excerpts in capture order.
  const canonical = ranges.map(({ start, end }, index) => {
    const { source, rows } = citations[index]
    return cite(source, start, end, rows.slice(start - 1, end).join('\n'))
  })
  return {
    status: 'changed',
    message: moved.size
      ? 'Cited lines moved. Review the updated ranges and text before refreshing.'
      : 'Cited lines changed. Review the current text at the original line numbers.',
    refresh: {
      context: refreshed,
      edited: refreshed !== combine(canonical).context,
      fileEvidence: { ...evidence, ranges },
    },
  }
}
