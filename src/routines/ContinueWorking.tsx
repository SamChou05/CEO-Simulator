import {
  ArrowUpRight,
  FileText,
  ListChecks,
  MessageSquare,
  PanelsTopLeft,
  Paperclip,
  PenLine,
} from 'lucide-react'
import type { ResumableDraft } from './resumeDrafts'
import './continue-working.css'

const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const kinds = { file: 'File', message: 'Message', routine: 'Routine setup', app: 'App setup' }
const icons = { file: FileText, message: MessageSquare, routine: ListChecks, app: PanelsTopLeft }

export function draftKind({ target }: ResumableDraft) {
  return typeof target === 'number' ? 'Reply ' + (target + 1) : kinds[target]
}

export function DraftIcon({ target }: ResumableDraft) {
  const Icon = typeof target === 'number' ? PenLine : icons[target]
  return <Icon size={16} aria-hidden="true" />
}

type Props = {
  drafts: ResumableDraft[]
  open: (draft: ResumableDraft) => void
  browse: () => void
}

export function ContinueWorking({ drafts, open, browse }: Props) {
  if (!drafts.length) return null
  const today = new Date().toDateString()
  return (
    <section className="continue-working" aria-label="Continue working">
      <div className="continue-title">
        <h3>Continue working</h3>
        <button type="button" onClick={browse}>
          All drafts <ArrowUpRight size={14} aria-hidden="true" />
        </button>
      </div>
      {drafts.slice(0, 3).map((draft) => {
        const when = new Date(draft.updated)
        return (
          <button
            type="button"
            key={draft.id}
            aria-label={draftKind(draft) + ' · ' + draft.title + (draft.attached ? ' · Attachment' : '')}
            onClick={() => open(draft)}
          >
            <DraftIcon {...draft} />
            <strong dir="auto" title={draft.title}>
              {draft.title}
            </strong>
            {draft.attached && <Paperclip size={14} role="img" aria-label="Attachment" />}
            <span>{draftKind(draft)}</span>
            {Number.isFinite(when.getTime()) && (
              <time dateTime={when.toISOString()} title={when.toLocaleString()}>
                {when.toDateString() === today ? time.format(when) : date.format(when)}
              </time>
            )}
          </button>
        )
      })}
    </section>
  )
}
