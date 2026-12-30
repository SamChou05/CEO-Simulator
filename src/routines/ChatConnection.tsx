import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUpRight, RefreshCw } from 'lucide-react'
import { codexStatus } from '../codexStatus'
import type { useDesignAccount } from '../design/DesignAccount'
import type { Snapshot } from '../types'
import './draft-revision.css'
import './chat-connection.css'

export type ChatConnection = Pick<Snapshot, 'online' | 'signedIn' | 'accountChanged' | 'error'> & {
  disconnected: boolean
  reconnect: () => Promise<unknown>
}

export function selectedConnection(
  connection: ChatConnection,
  selection: ReturnType<typeof useDesignAccount>,
) {
  // A pool's top-level flags may describe a different, connected profile.
  const profile =
    selection.single && !selection.account
      ? connection
      : selection.choices.find((item) => item.id === (selection.account ?? 'default'))
  if (!profile)
    return {
      issue: 'Account unavailable',
      help: 'Choose another account in the message box or restore the original profile and restart Relay.',
    }
  if (connection.disconnected)
    return {
      issue: 'Reconnecting to Relay',
      help: 'Relay is checking the local connection. You can keep writing while it reconnects.',
    }
  const status = codexStatus(profile)
  return {
    issue: profile.online && profile.signedIn && !profile.accountChanged ? undefined : status.label,
    help: status.help,
  }
}

export function ChatConnectionDialog({
  connection,
  status,
  name,
  multiple,
  close,
}: {
  connection: ChatConnection
  status: ReturnType<typeof selectedConnection>
  name: string
  multiple: boolean
  close: (advanced?: boolean) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const back = useRef<HTMLButtonElement>(null)
  const [checking, check] = useState(false)
  const [feedback, report] = useState('')
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    back.current?.focus()
    return () => el.close()
  }, [])
  // WebKit can drop focus when the focused Reconnect button goes away.
  useLayoutEffect(() => {
    const el = dialog.current
    if (el?.open && !el.contains(document.activeElement)) back.current?.focus()
  }, [status.issue, checking])
  async function retry() {
    if (checking) return
    check(true)
    report('')
    try {
      await connection.reconnect()
      report('Connection checked.')
    } catch {
      report('Couldn’t reconnect. Check the account and try again.')
    } finally {
      check(false)
    }
  }
  return createPortal(
    <dialog
      ref={dialog}
      className="draft-review chat-connection-dialog"
      aria-label="Codex connection"
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
    >
      <header>
        <img src="/relay.svg" alt="" width={20} />
        <strong>Codex connection</strong>
      </header>
      <div role="status">
        <strong>
          <bdi>{name}</bdi> · {status.issue ?? 'Connected'}
        </strong>
        <p>
          {checking
            ? 'Checking Codex…'
            : status.issue
              ? status.help
              : 'Ready to send. Your message stays in the chat until you send it.'}
        </p>
        {!checking && status.issue && feedback && <p>{feedback}</p>}
      </div>
      {status.issue && (
        <p>
          {multiple ? 'Reconnecting checks all configured accounts. ' : ''}Queued work may resume. Your
          message won’t be sent.
        </p>
      )}
      <footer>
        <button type="button" className="link" onClick={() => close(true)}>
          Advanced settings <ArrowUpRight size={13} />
        </button>
        <button
          ref={back}
          type="button"
          className={status.issue ? 'btn' : 'btn primary'}
          onClick={() => close()}
        >
          Back to chat
        </button>
        {status.issue && (
          <button type="button" className="btn primary" onClick={retry} aria-disabled={checking}>
            <RefreshCw size={14} /> Reconnect
          </button>
        )}
      </footer>
    </dialog>,
    document.body,
  )
}
