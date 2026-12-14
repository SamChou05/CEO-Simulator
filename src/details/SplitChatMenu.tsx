import { Columns2, ChevronDown, Pin } from 'lucide-react'
import { Avatar } from '../Avatar'
import { uniqueById } from '../records'
import { splitChats } from '../splitChatTarget'
import { turnAccounts } from '../TurnSettings'
import { useSplitPins } from '../useSplitPins'
import type { Worker } from '../types'
import { usePanel } from './context'
import './split-chat-menu.css'

export function SplitChatMenu({
  w,
  label,
  dismiss,
}: {
  w: Worker
  label: (id: string) => string
  dismiss: () => void
}) {
  const { p, open, splitPane, snapshot } = usePanel()
  const { pinned } = useSplitPins(p, turnAccounts(snapshot))
  if (splitPane) return null
  const roster = uniqueById(p.workers).filter((agent) => !agent.archived)
  if (!roster.includes(w) || roster.length < 2) return null
  const peers = roster.filter((peer) => peer !== w)
  peers.sort((a, b) => Number(pinned(w, b)) - Number(pinned(w, a)))
  return (
    <details className="thread-split-picker">
      <summary>
        <Columns2 size={15} aria-hidden />
        Split chats
        <ChevronDown size={13} aria-hidden />
      </summary>
      <div role="group" aria-label="Split chats with">
        {peers.map((peer) => {
          const target = splitChats(p, w, peer)
          const pin = pinned(w, peer)
          return (
            <button
              type="button"
              key={target.split?.address}
              aria-description={pin ? 'Pinned pair' : undefined}
              title={label(peer.id) + ' · ' + peer.role}
              onClick={() => {
                dismiss()
                open(target)
              }}
            >
              <Avatar skin={peer.skin} size={19} />
              <span>
                <bdi>{label(peer.id)}</bdi>
                <small className="rd-muted rd-ellipsis">{peer.role}</small>
              </span>
              {pin && <Pin size={13} color="var(--active)" aria-hidden />}
            </button>
          )
        })}
      </div>
    </details>
  )
}
