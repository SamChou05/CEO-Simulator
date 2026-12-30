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
import type { WorkspaceDraft } from './workspaceDrafts'
import './continue-working.css'

export type TodayDraft = ResumableDraft | WorkspaceDraft
const workspaceKinds = {
  entry: 'Entry',
  proposal: 'Proposal',
  full: 'Unsent',
  tools: 'Unsent',
  routine: 'Unsent',
  layout: 'Layout',
  design: 'Design',
}

const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const kinds = { file: 'File', message: 'Message', routine: 'Routine setup', app: 'App setup' }
const icons = { file: FileText, message: MessageSquare, routine: ListChecks, app: PanelsTopLeft }

export function draftKind(draft: TodayDraft) {
  if (draft.target === 'workspace') return workspaceKinds[draft.kind]
  const { target } = draft
  return typeof target === 'number' ? 'Reply ' + (target + 1) : kinds[target]
}

export function DraftIcon(draft: TodayDraft) {
  if (draft.target === 'workspace') {
    const Icon =
      draft.kind === 'entry'
        ? FileText
        : draft.kind === 'proposal'
          ? ListChecks
          : draft.kind === 'layout' || draft.kind === 'design'
            ? PanelsTopLeft
            : PenLine
    return <Icon size={16} aria-hidden="true" />
  }
  const { target } = draft
  const Icon = typeof target === 'number' ? PenLine : icons[target]
  return <Icon size={16} aria-hidden="true" />
}

type Props = {
  drafts: TodayDraft[]
  open: (draft: TodayDraft) => void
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
        const workspace = draft.target === 'workspace' ? draft.workspace : undefined
        return (
          <button
            type="button"
            key={draft.id}
            aria-label={
              draftKind(draft) +
              ' · ' +
              draft.title +
              (workspace ? ' · ' + workspace : '') +
              (draft.attached ? ' · Attachment' : '')
            }
            onClick={() => open(draft)}
          >
            <DraftIcon {...draft} />
            <strong dir="auto" title={draft.title}>
              {draft.title}
            </strong>
            {draft.attached && <Paperclip size={14} role="img" aria-label="Attachment" />}
            {workspace && (
              <span className="continue-workspace" dir="auto" title={workspace}>
                {workspace}
              </span>
            )}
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
