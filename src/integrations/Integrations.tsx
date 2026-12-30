import { ArrowUpRight, Plug, Plus, RefreshCw, ShieldCheck, X } from 'lucide-react'
import { useCallback, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { deskRequest } from '../desks/data'
import { deskNames } from '../desks/types'
import './integrations.css'

type Props = { space: string; close: () => void }
type Connection = {
  id: string
  space?: string
  name: string
  url: string
  revision: number
  status: 'connected' | 'disconnected'
  tools: { name: string; description: string; enabled: boolean }[]
}
type View =
  | { kind: 'custom'; connection?: Connection }
  | { kind: 'linear'; id: string; url: string }
  | { kind: 'permissions'; connection: Connection }
  | { kind: 'disconnect' | 'refresh'; connection: Connection }
type Request =
  | { action: 'list' | 'authorize' }
  | { action: 'poll' | 'cancel'; id: string }
  | { action: 'connect'; name: string; url: string; token?: string }
  | { action: 'refresh' | 'disconnect'; id: string; revision: number }
  | { action: 'permissions'; id: string; revision: number; enabled: string[] }

const failures = {
  list: 'Could not load integrations. Try reloading the list.',
  authorize: 'Could not start Linear sign-in. Try connecting again.',
  cancel: 'Could not confirm cancellation. Reload the list to check the connection.',
  poll: 'Could not confirm Linear sign-in. Reload the list before trying again.',
  connect: 'Could not confirm the connection. Check the server address and re-enter any required token.',
  refresh: 'Could not refresh tools. Reload the list and check the connection.',
  disconnect: 'Could not confirm disconnection. Reload the list and review the connection.',
  permissions: 'Could not confirm permissions. Reload the list and review the latest tools.',
}

const learn = { name: 'Microsoft Learn', url: 'https://learn.microsoft.com/api/mcp' }
const nextStep = 'Open tab → Connected app → Read from app.'
const linearEndpoint = 'https://mcp.linear.app/mcp/readonly'

function notifyPanes() {
  window.dispatchEvent(new Event('relay-integrations-changed'))
  try {
    const sender = new BroadcastChannel('relay-integrations')
    sender.postMessage('changed')
    sender.close()
  } catch {
    // The local event still works when the browser disables cross-tab messaging.
  }
}

function validConnection(item: Connection, space: string) {
  return (
    typeof item?.id === 'string' &&
    !!item.id &&
    (item.space === undefined || item.space === space) &&
    typeof item.name === 'string' &&
    typeof item.url === 'string' &&
    !!secureURL(item.url) &&
    Number.isSafeInteger(item.revision) &&
    (item.status === 'connected' || item.status === 'disconnected') &&
    Array.isArray(item.tools) &&
    item.tools.every(
      (tool) =>
        typeof tool?.name === 'string' &&
        typeof tool.description === 'string' &&
        typeof tool.enabled === 'boolean',
    ) &&
    new Set(item.tools.map((tool) => tool.name)).size === item.tools.length
  )
}

function secureURL(value: string) {
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' && !url.username && !url.password) return url
  } catch {
    return
  }
}

function Permissions({
  connection,
  busy,
  cancel,
  save,
}: {
  connection: Connection
  busy: boolean
  cancel: () => void
  save: (enabled: string[]) => void
}) {
  const description = useId()
  const [enabled, setEnabled] = useState(() =>
    connection.tools.filter((tool) => tool.enabled).map((tool) => tool.name),
  )
  const changed = connection.tools.some((tool) => tool.enabled !== enabled.includes(tool.name))
  return (
    <>
      <h2 tabIndex={-1}>
        Read permissions · <bdi>{connection.name}</bdi>
      </h2>
      <p>{connection.url}</p>
      <p>
        Only selected tools can run in this workspace. Relay does not support writes. Custom servers declare
        their own tools read-only. Allow tools only from servers you trust.
      </p>
      {!connection.tools.length && <p>No read tools available. Refresh tools to check again.</p>}
      {connection.tools.map((tool, index) => (
        <label className="mcp-tool" key={tool.name}>
          <input
            type="checkbox"
            aria-label={tool.name}
            aria-describedby={description + index}
            disabled={busy}
            checked={enabled.includes(tool.name)}
            onChange={(event) =>
              setEnabled(
                event.target.checked ? [...enabled, tool.name] : enabled.filter((name) => name !== tool.name),
              )
            }
          />
          <span>
            <strong dir="auto">{tool.name}</strong>
            <small dir="auto" id={description + index}>
              {tool.description}
            </small>
          </span>
        </label>
      ))}
      <div className="mcp-actions">
        <button className="btn" disabled={busy} onClick={cancel}>
          Cancel
        </button>
        <button className="btn primary" disabled={busy || !changed} onClick={() => save(enabled)}>
          Save permissions
        </button>
      </div>
    </>
  )
}

function LinearLink({ url }: { url: string }) {
  const field = useRef<HTMLInputElement>(null)
  const [help, setHelp] = useState('')
  const handlers = (
    window as Window & { webkit?: { messageHandlers?: { saveDraft?: object; closePane?: object } } }
  ).webkit?.messageHandlers
  const native = !!(handlers?.saveDraft || handlers?.closePane)
  function copy() {
    field.current?.focus()
    field.current?.select()
    try {
      if (document.execCommand('copy')) {
        setHelp('Link copied. Paste it into your browser.')
        return
      }
    } catch {}
    setHelp('Link selected. Press Command-C, then paste it into your browser.')
  }
  return (
    <>
      {native ? (
        <button type="button" className="btn primary" onClick={copy}>
          Copy sign-in link
        </button>
      ) : (
        <a className="btn primary" href={url} target="_blank" rel="noopener noreferrer">
          Open Linear <ArrowUpRight size={16} />
        </a>
      )}
      <label>
        Sign-in link
        <input
          aria-label="Sign-in link"
          ref={field}
          readOnly
          value={url}
          onFocus={(event) => event.currentTarget.select()}
        />
        <small aria-live="polite">
          {help ||
            (native
              ? 'Copy this link and open it in your browser.'
              : 'Use this link if the sign-in window does not open.')}
        </small>
      </label>
    </>
  )
}

export default function Integrations(props: Props) {
  return <WorkspaceIntegrations key={props.space} {...props} />
}

function WorkspaceIntegrations({ space, close }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const pending = useRef<AbortController | null>(null)
  const authorization = useRef<string | null>(null)
  const opener = useRef<HTMLButtonElement | null>(null)
  const [connections, setConnections] = useState<Connection[]>()
  const [view, setView] = useState<View>()
  const [action, setAction] = useState<Request['action']>()
  const busy = !!action
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const abandonSignIn = useCallback(() => {
    if (!authorization.current) return
    void deskRequest('/integrations', { space, action: 'cancel', id: authorization.current }).catch(() => {})
    authorization.current = null
  }, [space])

  const request = useCallback(
    async (body: Request) => {
      if (pending.current) return
      const controller = new AbortController()
      pending.current = controller
      // Keep a stalled request from trapping the user in a disabled dialog.
      const timeout = window.setTimeout(() => controller.abort(), 45000)
      const { action } = body
      setAction(action)
      setError('')
      setNotice('')
      try {
        const { result } = await deskRequest('/integrations', { space, ...body }, controller.signal)
        if (controller.signal.aborted) return
        if (action === 'authorize') {
          const url = secureURL(result.url)
          if (typeof result.id !== 'string' || !result.id) throw Error()
          authorization.current = result.id
          if (!url || url.origin !== 'https://mcp.linear.app' || url.pathname !== '/authorize') throw Error()
          setView({ kind: 'linear', id: result.id, url: url.href })
          return
        }
        if (action === 'poll' && result.pending === true) return
        const next: Connection[] = result.connections
        if (
          !Array.isArray(next) ||
          !next.every((item) => validConnection(item, space)) ||
          new Set(next.map((item) => item.id)).size !== next.length
        )
          throw Error()
        authorization.current = null
        if (action !== 'list' && action !== 'cancel') notifyPanes()
        setConnections(next)
        setView(undefined)
        if (action === 'connect' || action === 'poll')
          setNotice(
            'Connected. All permissions start off. Approve read tools in Permissions, then choose ' +
              nextStep,
          )
        if (body.action === 'permissions')
          setNotice(
            body.enabled.length
              ? 'Permissions saved. Choose ' + nextStep
              : 'Permissions saved. All tools are off.',
          )
        if (action === 'disconnect') setNotice('Connection removed.')
        if (action === 'refresh')
          setNotice(
            'Tools refreshed. All permissions are off. Approve read tools in Permissions, then choose ' +
              nextStep,
          )
      } catch {
        // Never render provider errors, which may contain credentials.
        if (pending.current !== controller) return
        abandonSignIn()
        if (action === 'poll') setView(undefined)
        setError(
          body.action === 'connect' && body.url === learn.url
            ? 'Could not connect to Microsoft Learn. Check your network and try again.'
            : failures[action],
        )
      } finally {
        window.clearTimeout(timeout)
        if (pending.current === controller) {
          pending.current = null
          setAction(undefined)
        }
      }
    },
    [space, abandonSignIn],
  )

  useLayoutEffect(() => {
    const box = dialog.current!
    box.showModal()
    void request({ action: 'list' })
    return () => {
      pending.current?.abort()
      pending.current = null
      abandonSignIn()
      box.close()
    }
  }, [request, abandonSignIn])

  useLayoutEffect(() => {
    if (view?.kind === 'linear') {
      const timer = window.setInterval(() => void request({ action: 'poll', id: view.id }), 2000)
      return () => window.clearInterval(timer)
    }
  }, [request, view])

  // Polling must never move focus away from the sign-in link or Cancel.
  const cancelling = action === 'cancel'
  useLayoutEffect(() => {
    const box = dialog.current!
    if (view) {
      box
        .querySelector<HTMLElement>(
          '.mcp-view input[name="name"], .mcp-view a, .mcp-view > button.primary, .mcp-view h2[tabindex]',
        )
        ?.focus()
    } else if (opener.current && !cancelling) {
      const trigger = opener.current
      opener.current = null
      if (trigger.isConnected) trigger.focus()
      else box.querySelector('button')?.focus()
    }
  }, [view, cancelling])

  useLayoutEffect(() => {
    if (error) dialog.current?.querySelector<HTMLElement>('[role="alert"]')?.focus()
    else if (notice) {
      const status = dialog.current?.querySelector<HTMLElement>('[role="status"]')
      if (!dialog.current?.contains(document.activeElement)) status?.focus()
      else status?.scrollIntoView({ block: 'nearest' })
    }
  }, [error, notice])

  function begin(trigger: HTMLButtonElement, next?: View) {
    opener.current = trigger
    setError('')
    setNotice('')
    if (next) setView(next)
    else void request({ action: 'authorize' })
  }

  function cancel() {
    if (!view) {
      if (!locked) close()
      return
    }
    if (locked) return
    pending.current?.abort()
    pending.current = null
    setAction(undefined)
    setError('')
    setView(undefined)
    if (view.kind === 'linear') {
      authorization.current = null
      void request({ action: 'cancel', id: view.id })
    }
  }

  function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const form = event.currentTarget
    const name = form.elements.namedItem('name') as HTMLInputElement
    const address = form.elements.namedItem('url') as HTMLInputElement
    const secret = form.elements.namedItem('token') as HTMLInputElement
    const token = secret.value.trim()
    secret.value = ''
    const url = secureURL(address.value.trim())
    if (!name.value.trim() || !url || url.hash || url.search || url.port) {
      setError('Enter a name and a public HTTPS URL on port 443 without credentials, a query or a fragment.')
      return
    }
    void request({
      action: 'connect',
      name: name.value.trim(),
      url: address.value.trim(),
      ...(token && { token }),
    })
  }

  const showLearn = connections && !connections.some((item) => item.url === learn.url)
  const locked = busy && (action !== 'list' || !!view) && action !== 'poll' && action !== 'authorize'
  return createPortal(
    <dialog
      ref={dialog}
      className="mcp-dialog"
      aria-label="Integrations"
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault()
        cancel()
      }}
    >
      <div className="mcp-header">
        <span className="mcp-icon">
          <Plug size={21} />
        </span>
        <div>
          <h1>Integrations</h1>
          <p>{deskNames[space as keyof typeof deskNames] ?? 'This workspace'} · Read-only MCP</p>
        </div>
        {(!view || (error && view.kind !== 'custom')) && (
          <button
            className="icon-btn"
            title="Reload integrations"
            aria-label="Reload integrations"
            disabled={busy}
            onClick={() => void request({ action: 'list' })}
          >
            <RefreshCw size={16} />
          </button>
        )}
        <button
          className="icon-btn"
          aria-label={view ? 'Back to integrations' : 'Close integrations'}
          disabled={locked}
          onClick={cancel}
        >
          <X size={18} />
        </button>
      </div>
      <div className="mcp-body">
        {error && (
          <div role="alert" tabIndex={-1}>
            {error}
          </div>
        )}
        {notice && (
          <p role="status" tabIndex={-1}>
            {notice}
          </p>
        )}
        {action === 'list' && <p role="status">Loading integrations…</p>}
        {action === 'authorize' && <p role="status">Starting Linear sign-in…</p>}
        {action === 'connect' && !view && <p role="status">Connecting to Microsoft Learn…</p>}
        {locked && action !== 'connect' && action !== 'list' && <p role="status">Updating integrations…</p>}
        {connections && (
          <div className="mcp-home" hidden={!!view}>
            <section className="mcp-add">
              <h2>Add a connection</h2>
              <p>Choose which tools can read data for this workspace. Relay does not support writes.</p>
              {showLearn && (
                <p>Search public Microsoft documentation with Microsoft Learn. No sign-in required.</p>
              )}
              <div className="mcp-actions">
                {!connections.some((item) => item.url === linearEndpoint) && (
                  <button
                    className="btn primary"
                    disabled={busy}
                    onClick={(event) => begin(event.currentTarget)}
                  >
                    Connect Linear
                  </button>
                )}
                {showLearn && (
                  <button
                    className="btn"
                    disabled={busy}
                    onClick={() => void request({ action: 'connect', ...learn })}
                  >
                    Connect Microsoft Learn
                  </button>
                )}
                <button
                  className="btn"
                  disabled={busy}
                  onClick={(event) => begin(event.currentTarget, { kind: 'custom' })}
                >
                  <Plus size={15} />
                  Add MCP server
                </button>
              </div>
            </section>
            <section aria-label="Connections">
              <h2>Connections · {connections.length}</h2>
              {!connections.length && <p>No servers connected to this workspace yet.</p>}
              {connections.map((connection) => (
                <article key={connection.id} aria-label={connection.name}>
                  <div className="mcp-row">
                    <h3 dir="auto">{connection.name}</h3>
                    <span className="mcp-status" data-status={connection.status}>
                      {connection.status === 'connected' ? 'Connected' : 'Disconnected'}
                    </span>
                  </div>
                  <p>{connection.url}</p>
                  {connection.status === 'disconnected' && (
                    <p>Reconnect and approve read tools again to restore access.</p>
                  )}
                  <div className="mcp-row">
                    <small>
                      {connection.tools.filter((tool) => tool.enabled).length} of {connection.tools.length}{' '}
                      read tools allowed
                    </small>
                    <div className="mcp-actions">
                      {connection.status === 'disconnected' ? (
                        <button
                          className="btn primary"
                          disabled={busy}
                          onClick={(event) =>
                            connection.url === learn.url
                              ? void request({ action: 'connect', ...learn })
                              : begin(
                                  event.currentTarget,
                                  connection.url === linearEndpoint
                                    ? undefined
                                    : { kind: 'custom', connection },
                                )
                          }
                        >
                          Reconnect
                        </button>
                      ) : (
                        <>
                          <button
                            className="btn"
                            disabled={busy}
                            onClick={(event) =>
                              begin(event.currentTarget, { kind: 'permissions', connection })
                            }
                          >
                            Permissions
                          </button>
                          <button
                            className="btn"
                            disabled={busy}
                            onClick={(event) =>
                              connection.tools.some((tool) => tool.enabled)
                                ? begin(event.currentTarget, { kind: 'refresh', connection })
                                : void request({
                                    action: 'refresh',
                                    id: connection.id,
                                    revision: connection.revision,
                                  })
                            }
                          >
                            Refresh tools
                          </button>
                        </>
                      )}
                      <button
                        className="btn mcp-danger"
                        disabled={busy}
                        onClick={(event) => begin(event.currentTarget, { kind: 'disconnect', connection })}
                      >
                        Disconnect
                      </button>
                    </div>
                  </div>
                </article>
              ))}
            </section>
          </div>
        )}
        {view && (
          <div className="mcp-view">
            {view.kind === 'custom' && (
              <form autoComplete="off" onSubmit={connect}>
                <h2>{view.connection ? 'Reconnect MCP server' : 'Add MCP server'}</h2>
                <p className="mcp-warning">
                  <ShieldCheck size={17} />
                  Custom servers self-declare which tools are read-only. Only connect servers you trust with
                  your token and requests.
                </p>
                <label>
                  Server name
                  <input
                    name="name"
                    maxLength={64}
                    defaultValue={view.connection?.name}
                    required
                    readOnly={busy}
                    placeholder="Team knowledge base"
                  />
                </label>
                <label>
                  Server URL
                  <input
                    aria-label="Server URL"
                    name="url"
                    maxLength={1024}
                    defaultValue={view.connection?.url}
                    type="url"
                    required
                    readOnly={busy}
                    spellCheck={false}
                    placeholder="https://example.com/mcp"
                  />
                  <small>Use a public HTTPS address without credentials or query parameters.</small>
                </label>
                <label>
                  Bearer token (optional)
                  <input
                    aria-label="Bearer token (optional)"
                    name="token"
                    type="password"
                    autoComplete="off"
                    readOnly={busy}
                  />
                  <small>
                    Only the name and URL are saved. Relay keeps the token in server memory until restart.
                  </small>
                </label>
                <div className="mcp-actions">
                  <button className="btn" type="button" disabled={busy} onClick={cancel}>
                    Cancel
                  </button>
                  <button className="btn primary" disabled={busy}>
                    {busy ? 'Connecting…' : 'Connect server'}
                  </button>
                </div>
              </form>
            )}
            {view.kind === 'linear' && (
              <>
                <h2>Connect Linear</h2>
                <p>
                  Approve access in your browser, then return here. Keep this window open while you sign in.
                </p>
                <LinearLink url={view.url} />
                <div className="mcp-row">
                  <p role="status">Waiting for Linear…</p>
                  <button className="btn" onClick={cancel}>
                    Cancel
                  </button>
                </div>
              </>
            )}
            {view.kind === 'permissions' && (
              <Permissions
                connection={view.connection}
                busy={busy}
                cancel={cancel}
                save={(enabled) =>
                  void request({
                    action: 'permissions',
                    id: view.connection.id,
                    revision: view.connection.revision,
                    enabled,
                  })
                }
              />
            )}
            {(view.kind === 'disconnect' || view.kind === 'refresh') && (
              <>
                <h2 tabIndex={-1}>
                  {view.kind === 'disconnect' ? 'Disconnect' : 'Refresh tools for'}{' '}
                  <bdi>{view.connection.name}</bdi>?
                </h2>
                <p>{view.connection.url}</p>
                <p>
                  {view.kind === 'disconnect'
                    ? 'This removes the connection and its tool permissions from this workspace.'
                    : 'Refreshing clears all approvals for this server. Review and approve read tools again after the refresh.'}
                </p>
                <div className="mcp-actions">
                  <button className="btn" disabled={busy} onClick={cancel}>
                    Cancel
                  </button>
                  <button
                    className="btn mcp-danger"
                    disabled={busy}
                    onClick={() =>
                      void request({
                        action: view.kind,
                        id: view.connection.id,
                        revision: view.connection.revision,
                      })
                    }
                  >
                    {view.kind === 'disconnect' ? 'Confirm disconnect' : 'Confirm refresh'}
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </dialog>,
    document.body,
  )
}
