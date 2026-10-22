import { memo } from 'react'
import { BookmarkPlus, Check, GitFork, ListPlus, Quote } from 'lucide-react'
import type { Panel, Worker } from '../types'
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
  open: (panel: Panel) => void
  save: (id: string) => void
  quote: (bubble: Element | null, message: Pick<Worker['chat'][number], 'role' | 'text'>) => void
  begin: (id: string, button: HTMLElement) => void
  fork: (id: string) => void
}

type ChatRowProps = Pick<Worker['chat'][number], 'id' | 'text' | 'at' | 'role'> & {
  name: string
  skin: number
  clock: ReturnType<typeof chatClock>
  canQuote: boolean
  canCite: boolean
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
  const { id, text, role, source, searchable } = row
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
        (row.planning ?? <ChatMarkdown text={text} />)
      )}
      {row.editor}
    </div>
  )
})

function header(row: ChatRowProps) {
  const { id, text, at, role, name, skin, clock, actions } = row
  const user = role === 'user'
  const { canQuote, canFork, canCite, busy, picking, saved } = row
  return (
    <div className="rd-inline rd-wrap">
      {!user && <Avatar skin={skin} size={22} />}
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
