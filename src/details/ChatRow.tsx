import { memo, useMemo } from 'react'
import {
  BookmarkPlus,
  Check,
  GitFork,
  ListPlus,
  Quote,
  Share2,
  SquareSlash,
  MessageSquarePlus,
} from 'lucide-react'
import type { Panel, TurnSettings, Worker } from '../types'
import { Avatar } from '../Avatar'
import { Rich } from './Panel'
import type { chatClock } from './format'

const ChatMarkdown = memo(Rich)
const ChatTime = memo(function ChatTime({ at, clock }: { at: number; clock: ReturnType<typeof chatClock> }) {
  const { title, label } = clock(at)
  return (
    <span className="rd-muted rd-fill" title={title}>
      {label}
    </span>
  )
})

export type ChatActions = {
  file: (id: string, target: string, address: string) => void
  open: (panel: Panel) => void
  save: (id: string) => void
  prompt: (id: string, bubble: Element | null) => void
  quote: (bubble: Element | null, message: Pick<Worker['chat'][number], 'role' | 'text'>) => void
  begin: (id: string, button: HTMLElement, share?: boolean) => void
  fork: (id: string) => void
}

type ChatRowProps = TurnSettings &
  Pick<Worker['chat'][number], 'id' | 'text' | 'at' | 'role'> & {
    fileRoot?: string
    fileTarget?: string
    name: string
    clock: ReturnType<typeof chatClock>
    canQuote: boolean
    canCite: boolean
    canShare: boolean
    canFork: boolean
    busy: boolean
    picking: boolean
    saved: string | null
    source?: (element: HTMLElement | null) => void
    searchable: boolean
    hidden?: boolean
    actions: React.RefObject<ChatActions>
    picker?: React.ReactNode
    planning?: React.ReactNode
    editor?: React.ReactNode
  }

// Find can mount the whole thread. Compare visible fields and current
// permissions by value, without retaining a snapshot or comparing by ID alone.
export const ChatRow = memo(function ChatRow(row: ChatRowProps) {
  const { id, text, role, source, searchable, fileRoot, fileTarget, actions } = row
  const files = useMemo(
    () =>
      fileRoot && fileTarget
        ? {
            root: fileRoot,
            target: fileTarget,
            open: (address: string) => actions.current.file(id, fileTarget, address),
          }
        : undefined,
    [id, fileRoot, fileTarget, actions],
  )
  const user = role === 'user'
  return (
    <div
      data-find-hidden={row.hidden ? id : undefined}
      data-find-row={searchable || undefined}
      className={'rd-chat ' + (source ? 'rd-highlight' : '')}
      ref={source}
    >
      {!row.hidden && header(row)}
      {row.picker}
      {user ? (
        <div className="rd-chat-user rd-copy" data-find-text>
          {text}
        </div>
      ) : (
        (row.planning ?? <ChatMarkdown text={text} files={files} />)
      )}
      {row.editor}
    </div>
  )
})

function header(row: ChatRowProps) {
  const { id, text, at, role, name, clock, actions } = row
  const user = role === 'user'
  const { canQuote, canFork, canCite, busy, picking, saved } = row
  return (
    <div className="rd-inline rd-wrap">
      {!user && <Avatar model={row.model} effort={row.effort} speed={row.speed} size={22} />}
      <span className="rd-name">{name}</span>
      <ChatTime at={at} clock={clock} />
      {canFork && (
        <button
          type="button"
          className="rd-icon rd-bookmark"
          title="Fork from this reply"
          aria-label="Fork from this reply"
          disabled={busy}
          onClick={() => actions.current.fork(id)}
        >
          <GitFork size={15} />
        </button>
      )}
      {canCite && (
        <button
          type="button"
          className="rd-icon rd-bookmark"
          title="New task from reply"
          aria-label="New task from reply"
          disabled={picking}
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => actions.current.begin(id, event.currentTarget)}
        >
          <ListPlus size={15} />
        </button>
      )}
      {row.canShare && (
        <button
          type="button"
          className="rd-icon rd-bookmark"
          title="Share reply with an agent"
          aria-label="Share reply with an agent"
          disabled={picking || busy}
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => actions.current.begin(id, event.currentTarget, true)}
        >
          <Share2 size={14} />
        </button>
      )}
      {canQuote && (user || canCite) && (
        <button
          type="button"
          className="rd-icon rd-bookmark"
          title={user ? 'Save as prompt' : 'Annotate reply'}
          aria-label={user ? 'Save as prompt' : 'Annotate reply'}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => actions.current.prompt(id, e.currentTarget.closest('.rd-chat'))}
        >
          {user ? <SquareSlash size={14} /> : <MessageSquarePlus size={14} />}
        </button>
      )}
      {canQuote && (
        <button
          type="button"
          className="rd-icon rd-bookmark"
          title="Quote reply"
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => actions.current.quote(event.currentTarget.closest('.rd-chat'), { role, text })}
        >
          <Quote size={14} />
        </button>
      )}
      {saved !== null ? (
        <button className="rd-link" onClick={() => actions.current.open({ kind: 'brief', id: saved })}>
          <Check size={13} />
          In brief
        </button>
      ) : (
        <button
          className="rd-icon rd-bookmark"
          title="Save to project brief"
          onClick={() => actions.current.save(id)}
        >
          <BookmarkPlus size={15} />
        </button>
      )}
    </div>
  )
}
