import {
  ArrowUpRight,
  FileText,
  ListChecks,
  MessageSquare,
  PanelsTopLeft,
  Paperclip,
  PenLine,
} from 'lucide-react'
import { useState } from 'react'
import { usePendingRoutineBackups } from './workbench/recovery'
import { duplicateLabels } from './draftLabels'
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

export function draftLabels(drafts: TodayDraft[]) {
  return duplicateLabels(
    drafts.map((draft) => ({
      id: draft.id,
      title: draft.title,
      updated: draft.updated,
      group: draft.target === 'workspace' ? draft.space + ':' + draft.kind : draftKind(draft),
    })),
  )
}

const graphemes = new Intl.Segmenter()

// Keep the ending in view when a long entry title shares its first words with other reports.
function recentTitle(draft: TodayDraft) {
  const { title } = draft
  if (draft.target !== 'workspace' || draft.kind !== 'entry' || title.length <= 32) return title
  const space = title.lastIndexOf(' ', title.length - 12)
  const cut =
    space >= title.length - 22 ? space : graphemes.segment(title).containing(title.length - 18)!.index
  return (
    <>
      <span>{title.slice(0, cut)}</span>
      <bdi dir="rtl">
        <bdi>{title.slice(cut)}</bdi>
      </bdi>
    </>
  )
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

function PendingBackups({ count, retry }: ReturnType<typeof usePendingRoutineBackups>) {
  const [failed, setFailed] = useState(false)
  return (
    <div className="desk-error" role="alert">
      {count === 1 ? 'One routine draft has' : count + ' routine drafts have'} edits only in this window. The
      draft list may show an older copy.{' '}
      <button type="button" className="link" onClick={() => setFailed(!retry())}>
        Retry backup
      </button>
      {failed && ' Backup failed. Reopen the routine to copy your edits before quitting.'}
    </div>
  )
}

export function ContinueWorking({ drafts, open, browse }: Props) {
  const backups = usePendingRoutineBackups()
  if (!drafts.length && !backups.count) return null
  const today = new Date().toDateString()
  const labels = draftLabels(drafts)
  return (
    <section className="continue-working" aria-label="Continue working">
      <div className="continue-title">
        <h3>Continue working</h3>
        {!!drafts.length && (
          <button type="button" onClick={browse}>
            All drafts <ArrowUpRight size={14} aria-hidden="true" />
          </button>
        )}
      </div>
      {!!backups.count && <PendingBackups {...backups} />}
      {drafts.slice(0, 3).map((draft) => {
        const when = new Date(draft.updated)
        const workspace = draft.target === 'workspace' ? draft.workspace : undefined
        const label = labels.get(draft.id)
        return (
          <button
            type="button"
            key={draft.id}
            aria-label={
              draftKind(draft) +
              ' · ' +
              draft.title +
              (workspace ? ' · ' + workspace : '') +
              (label ? ' · ' + label : '') +
              (draft.attached ? ' · Attachment' : '')
            }
            onClick={() => open(draft)}
          >
            <DraftIcon {...draft} />
            <strong dir="auto" title={draft.title}>
              {recentTitle(draft)}
            </strong>
            {draft.attached && <Paperclip size={14} role="img" aria-label="Attachment" />}
            {workspace && (
              <span className="continue-workspace" dir="auto" title={workspace}>
                {workspace}
              </span>
            )}
            <span>
              {draftKind(draft)}
              {label && ' · ' + label}
            </span>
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
