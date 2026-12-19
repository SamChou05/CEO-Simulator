import { ArrowRight, CodeXml, FileDiff, GitCompare } from 'lucide-react'
import { resumeMatches } from '../../server/accounts/routing.mjs'
import { identifier, ownedAttempt, timestamp } from '../../server/attempt-evidence.mjs'
import { unique } from '../records'
import type { Project, Worker } from '../types'

const clock = new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' })
const limit = 8

// Only interpret explicit fences. The trailing block may still be arriving.
// Never render surrounding prose, Markdown links or HTML from the message.
function lastBlock(text: string) {
  if (typeof text !== 'string' || text.length > 65536) return
  let fence = ''
  let block: { diff: boolean; lines: string[] } | undefined
  for (const line of text.split(/\r?\n/)) {
    if (!fence) {
      const start = /^ {0,3}(`{3,}|~{3,})[ \t]*([^ \t]*)/.exec(line)
      if (!start) continue
      fence = start[1]
      // Skip unlabelled text, but still consume the closing fence. Otherwise
      // it can look like the start of a block containing the next paragraph.
      block = /^[\w.+#-]{1,24}$/.test(start[2])
        ? { diff: /^(diff|patch)$/i.test(start[2]), lines: [] }
        : undefined
    } else if (line.trim().startsWith(fence) && /^ {0,3}(`+|~+)[ \t]*$/.test(line)) fence = ''
    else block?.lines.push(line)
  }
  if (fence && block?.lines.at(-1) === '') block.lines.pop()
  if (!block?.lines.some((line) => line.trim())) return
  return block
}

function chatCode(p: Project, w: Worker) {
  const run = w.run
  if (!run?.task || run.delivery || !Array.isArray(w.chat)) return
  const row = w.chat.at(-1)
  if (row?.role !== 'agent' || row.planningReply || !identifier(row.id) || !timestamp(row.at)) return
  const block = lastBlock(row.text)
  if (!block) return
  const match = ownedAttempt(p, { task: run.task, worker: w.id, attempt: run.key, turn: run.turn })
  if (!match) return
  const { task, attempt } = match
  if (
    task.worker !== w.id ||
    task.status !== 'working' ||
    task.planOnly ||
    task.attempts?.at(-1) !== attempt ||
    attempt.status !== 'working' ||
    attempt.endedAt != null ||
    attempt.planning ||
    !timestamp(attempt.startedAt) ||
    !resumeMatches(w, attempt) ||
    attempt.cwd !== (w.cwd || p.cwd)
  )
    return

  // The host appends a user row keyed by this attempt on turn confirmation.
  // A timestamp alone can't separate an older reply from this assignment.
  const input = unique(w.chat, run.key)
  if (
    input?.role !== 'user' ||
    !timestamp(input.at) ||
    input.at < attempt.startedAt ||
    row.at < input.at ||
    unique(w.chat, row.id) !== row ||
    p.notes.some((n) => n.worker === w.id && n.source === row.id)
  )
    return
  return { ...block, at: row.at }
}

function tone(line: string) {
  if (/^(--- |\+\+\+ |@@|diff --git )/.test(line)) return 'header'
  if (line.startsWith('+')) return 'add'
  if (line.startsWith('-')) return 'remove'
}

export function DeskCode({
  project: p,
  worker: w,
  changes,
}: {
  project: Project
  worker: Worker
  changes: () => void
}) {
  const run = w.run
  if (
    p.demo ||
    p.activityStale ||
    p.storageHold ||
    w.archived ||
    w.threadAccountMismatch ||
    w.provider === 'claude' ||
    !(w.cwd || p.cwd) ||
    !unique(p.workers, w.id) ||
    !run?.turn ||
    run.checking ||
    run.checkingStop ||
    run.stop ||
    run.stopIssue ||
    run.finishing ||
    run.planning
  )
    return null

  const preview = chatCode(p, w)
  const Icon = preview?.diff ? FileDiff : CodeXml
  return (
    <div className="desk-code">
      {preview && (
        <figure>
          <figcaption>
            <Icon size={15} aria-hidden />
            <strong>{preview.diff ? 'Diff' : 'Code'} from agent chat</strong>
            <time dateTime={new Date(preview.at).toISOString()} title={new Date(preview.at).toLocaleString()}>
              Message started {clock.format(preview.at)}
            </time>
          </figcaption>
          {preview.lines.length > limit && <small>Last {limit} lines</small>}
          <pre tabIndex={0} aria-label="Agent chat excerpt" dir="ltr">
            <code>
              {preview.lines.slice(-limit).map((line, index) => (
                <span key={index} data-tone={preview.diff ? tone(line) : undefined}>
                  {line.length > 240 ? line.slice(0, 240) + '…' : line}
                </span>
              ))}
            </code>
          </pre>
        </figure>
      )}
      <button type="button" onClick={changes}>
        <GitCompare size={17} aria-hidden />
        <span>
          View current changes
          <small>{w.cwd && w.cwd !== p.cwd ? 'Worktree' : 'Project checkout'} · All contributors</small>
        </span>
        <ArrowRight size={15} aria-hidden />
      </button>
    </div>
  )
}
