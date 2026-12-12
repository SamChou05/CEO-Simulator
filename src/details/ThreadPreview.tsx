import {
  CheckCircle2,
  ChevronRight,
  CircleDashed,
  CircleHelp,
  CirclePause,
  CircleX,
  Clock3,
} from 'lucide-react'
import { date } from './format'
import './thread-preview.css'

const states = {
  completed: [CheckCircle2, 'Completed'],
  interrupted: [CirclePause, 'Interrupted'],
  failed: [CircleX, 'Failed'],
  unfinished: [CircleDashed, 'Unfinished'],
  unknown: [CircleHelp, 'Unknown'],
} as const

type Turn = {
  id: string
  at?: number
  status: keyof typeof states
  prompt?: string
  reply?: string
  files: string[]
  truncated: boolean
}

export type ThreadRecord = {
  id: string
  observedAt: number
  turns: Turn[]
  truncated: boolean
}

function Timestamp({ at }: { at: number }) {
  const instant = new Date(at)
  if (!Number.isFinite(instant.getTime())) return <>Time unavailable</>
  return (
    <time dateTime={instant.toISOString()} title={instant.toLocaleString()}>
      {date(at)}
    </time>
  )
}

function PreviewTurn({ turn, latest }: { turn: Turn; latest: boolean }) {
  const [Icon, status] = states[turn.status]
  // Keep the collapsed disclosure's accessible name brief, too.
  const excerpt = (turn.prompt || turn.reply)?.replace(/^(.{100}).+$/su, '$1…')
  return (
    <details open={latest}>
      <summary>
        <ChevronRight size={15} aria-hidden />
        <span className="tp-status" data-status={turn.status}>
          <Icon size={14} aria-hidden />
          {status}
        </span>
        {turn.at != null && <Timestamp at={turn.at} />}
        {excerpt && (
          <span className="tp-excerpt" dir="auto">
            {excerpt}
          </span>
        )}
      </summary>
      <div className="tp-body">
        {turn.prompt && (
          <div>
            <strong>Prompt</strong>
            <p dir="auto">{turn.prompt}</p>
          </div>
        )}
        {turn.reply ? (
          <div>
            <strong>Reply</strong>
            <p dir="auto">{turn.reply}</p>
          </div>
        ) : (
          <p className="tp-note">
            {turn.prompt ? 'No reply in this preview.' : 'No prompt or reply in this preview.'}
          </p>
        )}
        {turn.files.length > 0 && (
          <div>
            <strong>Recorded files ({turn.files.length})</strong>
            <ul>
              {turn.files.map((file) => (
                <li key={file}>
                  <code dir="ltr">{file}</code>
                </li>
              ))}
            </ul>
          </div>
        )}
        {turn.truncated && <p className="tp-note">Parts of this turn were shortened or omitted.</p>}
      </div>
    </details>
  )
}

// Discovery returns bounded excerpts, newest first. Keep external content
// literal, including Markdown links and file names, until a thread is opened.
export function ThreadPreview({ record }: { record: ThreadRecord }) {
  return (
    <section className="thread-preview" key={record.id} aria-label="Recent turns">
      <div className="tp-observed">
        <Clock3 size={13} aria-hidden />
        <span>
          Observed <Timestamp at={record.observedAt} />
        </span>
      </div>
      {record.turns.map((turn, index) => (
        <PreviewTurn key={turn.id} turn={turn} latest={index === 0} />
      ))}
      {!record.turns.length ? (
        <p className="tp-note">No turns available to preview.</p>
      ) : (
        record.truncated && <p className="tp-note">Only part of the thread history is shown.</p>
      )}
    </section>
  )
}
