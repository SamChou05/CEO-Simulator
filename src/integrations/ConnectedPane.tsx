import { useEffect, useRef, useState } from 'react'
import { Plug, RefreshCw, Search } from 'lucide-react'
import { blockedPaneText } from '../../server/pane-sharing.mjs'
import { deskRequest } from '../desks/data'
import Integrations from './Integrations'
import './connected-pane.css'

type Tool = {
  name: string
  description: string
  enabled: boolean
  inputSchema: Record<string, unknown>
}
type Connection = {
  id: string
  name: string
  url: string
  revision: number
  status: 'connected' | 'disconnected'
  tools: Tool[]
}
type Choice = { key: string; connection: Connection; origin: string; tool: Tool }
type Result = { text: string; receipt: string }
type Draft = { key: string; values: Record<string, string>; json: string }
type Field = {
  type: 'string' | 'integer' | 'number' | 'boolean'
  description?: string
  enum?: string[]
  minimum?: number
  maximum?: number
}
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

function omitLinks(text: string) {
  return text.replace(/(?:https?:\/\/|\bwww\.)\S+/giu, '[link omitted]')
}

function choices(connections: Connection[]) {
  const available: Choice[] = []
  for (const connection of connections) {
    if (connection.status !== 'connected') continue
    const url = new URL(connection.url)
    if (url.protocol !== 'https:' || url.username || url.password || blockedPaneText(connection.name))
      continue
    for (const tool of connection.tools) {
      if (tool.enabled !== true || !object(tool.inputSchema)) continue
      // A schema may document its fields with web links. Never interpret that
      // prose as markup or change the tool's argument names or enum choices.
      const { $schema, ...schema } = tool.inputSchema
      const description = omitLinks(tool.description)
      const encoded = JSON.stringify(schema, (key, value) =>
        key === 'description' && typeof value === 'string' ? omitLinks(value) : value,
      )
      if (blockedPaneText(tool.name) || blockedPaneText(description) || blockedPaneText(encoded)) continue
      const key = JSON.stringify([connection.id, connection.revision, tool.name])
      available.push({
        key,
        connection,
        origin: url.origin,
        tool: { ...tool, description, inputSchema: JSON.parse(encoded) },
      })
    }
  }
  return available
}

function simple(value: unknown): value is Field {
  return (
    object(value) &&
    typeof value.type === 'string' &&
    ['string', 'integer', 'number', 'boolean'].includes(value.type) &&
    (value.description === undefined || typeof value.description === 'string') &&
    (value.enum === undefined ||
      (value.type === 'string' &&
        Array.isArray(value.enum) &&
        value.enum.every((s) => typeof s === 'string')))
  )
}

function inputs(schema: Tool['inputSchema']) {
  const required = Array.isArray(schema.required) ? schema.required.filter((s) => typeof s === 'string') : []
  const fields = object(schema.properties) ? Object.entries(schema.properties) : []
  const custom =
    (!fields.length && schema.additionalProperties !== false) ||
    required.some((name) => !fields.some(([key]) => key === name)) ||
    fields.some(([, field]) => !simple(field)) ||
    ['oneOf', 'anyOf', 'allOf', '$ref', 'patternProperties'].some((key) => Object.hasOwn(schema, key))
  return { required, fields: custom ? undefined : (fields as [string, Field][]) }
}

function preview(
  { fields, required }: ReturnType<typeof inputs>,
  values: Record<string, string>,
  json: string,
): { args?: Record<string, unknown>; error?: string } {
  let args: Record<string, unknown> = Object.create(null)
  if (fields) {
    for (const [key, field] of fields) {
      if (!Object.hasOwn(values, key) || values[key] === '') continue
      const value = values[key]
      if (field.type === 'string') args[key] = value
      else if (field.type === 'boolean') args[key] = value === 'true'
      else {
        const number = Number(value)
        if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim()) || !Number.isFinite(number))
          return { error: 'Enter a number for ' + key + '.' }
        if (field.type === 'integer' && !Number.isSafeInteger(number))
          return { error: 'Enter a whole number for ' + key + '.' }
        if (typeof field.minimum === 'number' && number < field.minimum)
          return { error: key + ' must be at least ' + field.minimum + '.' }
        if (typeof field.maximum === 'number' && number > field.maximum)
          return { error: key + ' must be at most ' + field.maximum + '.' }
        args[key] = number
      }
    }
  } else {
    try {
      args = JSON.parse(json)
      if (!object(args)) throw new Error()
    } catch {
      return { error: 'Enter one JSON object with the tool’s inputs.' }
    }
  }
  const missing = required.filter((key) => !Object.hasOwn(args, key))
  if (missing.length) return { error: 'Enter ' + missing.join(', ') + ' to continue.' }
  try {
    const encoded = JSON.stringify(args)
    if (encoded.length > 16000) return { error: 'Keep the inputs under 16,000 JSON characters.' }
    if (blockedPaneText(encoded)) return { error: 'Remove credentials, URLs or unsafe characters.' }
    return { args }
  } catch {
    return { error: 'Use fewer nested inputs.' }
  }
}

function ReadTool({
  space,
  choice,
  draft,
  edit,
}: {
  space: string
  choice: Choice
  draft?: Draft
  edit: (draft: Draft) => void
}) {
  const { connection, tool, origin, key: toolKey } = choice
  const values: Record<string, string> = draft?.key === toolKey ? draft.values : {}
  const json = draft?.key === toolKey ? draft.json : '{}'
  const [result, setResult] = useState<Result>()
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const request = useRef<AbortController | null>(null)
  const form = inputs(tool.inputSchema)
  const { args, error } = preview(form, values, json)
  useEffect(() => () => request.current?.abort(), [])

  function clear() {
    setResult(undefined)
    setNotice('')
  }

  function cancel() {
    request.current?.abort()
    request.current = null
    setBusy(false)
    setNotice('Stopped waiting. The app may already have received the request.')
  }

  async function run() {
    if (!args || request.current) return
    clear()
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    try {
      const { id, revision } = connection
      const { result } = await deskRequest(
        '/integrations',
        { space, action: 'call', id, revision, tool: tool.name, args },
        controller.signal,
      )
      if (controller.signal.aborted) return
      if (
        typeof result?.text !== 'string' ||
        typeof result.receipt !== 'string' ||
        !result.receipt.trim() ||
        blockedPaneText(result.text) ||
        blockedPaneText(result.receipt)
      )
        setNotice('Relay could not safely show this result. Check the source app.')
      else if (!result.text.trim()) setNotice('The app returned no text.')
      else setResult(result)
    } catch (error) {
      if (controller.signal.aborted) return
      // Never repeat a remote error, which could contain an access token.
      const message = error instanceof Error ? error.message : ''
      if (
        /^(This connection changed|The tools changed|Enable this read tool|Access denied|Reconnect this app)/.test(
          message,
        )
      )
        setNotice('Access changed. Review this app’s permissions in Integrations, then refresh tools.')
      else if (/^Result hidden/.test(message))
        setNotice('Relay hid a potentially sensitive result. Check the source app.')
      else if (/^(Too many results|The app returned no readable text)/.test(message))
        setNotice('No readable result. Try a narrower search.')
      else setNotice('Could not read from this app. Check your inputs and connection, then retry.')
    } finally {
      if (!controller.signal.aborted) {
        request.current = null
        setBusy(false)
      }
    }
  }

  return (
    <>
      {tool.description && <p className="pane-tool-note">{tool.description}</p>}
      {form.fields ? (
        form.fields.map(([key, field]) => {
          const required = form.required.includes(key)
          const props = {
            disabled: busy,
            required,
            value: Object.hasOwn(values, key) ? values[key] : '',
            onChange(event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) {
              clear()
              edit({ key: toolKey, values: { ...values, [key]: event.target.value }, json })
            },
          }
          return (
            <label key={key}>
              {key}
              {!required && ' (optional)'}
              {field.type === 'boolean' || field.enum ? (
                <select {...props}>
                  <option value="">{required ? 'Choose…' : 'Use app default'}</option>
                  {field.type === 'boolean' ? (
                    <>
                      <option value="true">Yes</option>
                      <option value="false">No</option>
                    </>
                  ) : (
                    field.enum?.map((value) => (
                      <option key={value} value={value}>
                        {value}
                      </option>
                    ))
                  )}
                </select>
              ) : (
                <input
                  {...props}
                  autoComplete="off"
                  spellCheck={false}
                  inputMode={field.type === 'string' ? 'text' : 'decimal'}
                  placeholder={
                    field.type === 'integer' ? 'Whole number' : field.type === 'number' ? 'Number' : undefined
                  }
                />
              )}
              {field.description && <small>{field.description}</small>}
            </label>
          )
        })
      ) : (
        <>
          <details>
            <summary>Input schema</summary>
            <pre>{JSON.stringify(tool.inputSchema, null, 2)}</pre>
          </details>
          <label>
            Inputs (JSON)
            <textarea
              rows={5}
              autoComplete="off"
              spellCheck={false}
              value={json}
              disabled={busy}
              onChange={(event) => {
                clear()
                edit({ key: toolKey, values, json: event.target.value })
              }}
            />
          </label>
        </>
      )}
      {error ? (
        <p className="pane-tool-note" role="status">
          {error}
        </p>
      ) : (
        <div className="mcp-preview">
          <strong>Send to {origin}</strong>
          <pre>{JSON.stringify({ name: tool.name, arguments: args }, null, 2)}</pre>
        </div>
      )}
      <div className="pane-tool-actions">
        <button type="button" className="btn primary" disabled={!args || busy} onClick={run}>
          {busy ? 'Reading…' : 'Run read tool'}
        </button>
        {busy && (
          <button className="btn" type="button" onClick={cancel}>
            Cancel
          </button>
        )}
        {result && (
          <button className="btn" type="button" onClick={clear}>
            Clear result
          </button>
        )}
      </div>
      {notice && (
        <p role="status" className="pane-tool-note">
          {notice}
        </p>
      )}
      {result && (
        <>
          <p className="pane-tool-note" role="status">
            Result from {connection.name}. To share it, select this result in Ask across panes.
          </p>
          <pre
            className="mcp-result"
            data-pane-owner={result.receipt}
            data-pane-source={result.text}
            tabIndex={-1}
          >
            {result.text}
          </pre>
        </>
      )}
    </>
  )
}

function Reader({ space }: { space: string }) {
  const [tools, setTools] = useState<Choice[]>()
  // A refresh invalidates results immediately. Keep an unfinished query only
  // when the same tool still has the very same workspace grant.
  const [draft, edit] = useState<Draft>()
  const [selected, select] = useState('')
  const [failed, setFailed] = useState(false)
  const request = useRef<AbortController | null>(null)

  async function refresh() {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setTools(undefined)
    setFailed(false)
    try {
      const { result } = await deskRequest('/integrations', { space, action: 'list' }, controller.signal)
      if (controller.signal.aborted) return
      const next = choices(result.connections)
      edit((current) => (next.some(({ key }) => key === current?.key) ? current : undefined))
      setTools(next)
    } catch {
      if (!controller.signal.aborted) setFailed(true)
    }
  }

  useEffect(() => {
    void refresh()
    window.addEventListener('relay-integrations-changed', refresh)
    let channel: BroadcastChannel | undefined
    try {
      channel = new BroadcastChannel('relay-integrations')
      channel.onmessage = refresh
    } catch {}
    return () => {
      request.current?.abort()
      channel?.close()
      window.removeEventListener('relay-integrations-changed', refresh)
    }
  }, [space])

  const choice = tools?.find(({ key }) => key === selected) ?? tools?.[0]
  return (
    <section className="pane-tool-fields mcp-reader" aria-label="Read from app">
      <div className="pane-tool-heading">
        <h3>Read tools</h3>
        <button type="button" className="btn" onClick={refresh}>
          <RefreshCw size={14} aria-hidden="true" /> Refresh tools
        </button>
      </div>
      {failed ? (
        <p role="alert">Could not load tools. Refresh tools to try again.</p>
      ) : !tools ? (
        <p role="status">Loading tools…</p>
      ) : !choice ? (
        <p role="status">
          No read tools enabled here. Open Integrations to connect an app and choose its tools.
        </p>
      ) : (
        <>
          <label>
            Read tool
            <select value={choice.key} onChange={(event) => select(event.target.value)}>
              {tools.map(({ key, connection, tool }) => (
                <option key={key} value={key}>
                  {connection.name} · {tool.name}
                </option>
              ))}
            </select>
          </label>
          <ReadTool key={choice.key} space={space} choice={choice} draft={draft} edit={edit} />
        </>
      )}
    </section>
  )
}

export default function ConnectedPane({ space, children }: { space: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  const [setup, setSetup] = useState(false)
  return (
    <div className="pane-tool mcp-connected">
      <div className="pane-tool-actions">
        <button className="btn" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Search size={14} aria-hidden="true" /> {open ? 'Hide tools' : 'Read from app'}
        </button>
        <button className="btn" type="button" aria-haspopup="dialog" onClick={() => setSetup(true)}>
          <Plug size={14} aria-hidden="true" /> Integrations
        </button>
      </div>
      {open && <Reader key={space} space={space} />}
      {children}
      {setup && <Integrations key={space} space={space} close={() => setSetup(false)} />}
    </div>
  )
}
