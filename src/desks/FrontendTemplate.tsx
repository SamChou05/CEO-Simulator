import { rejectDuplicateFields } from '../design/templates/rejectDuplicateFields'
import { useLayoutEffect, useRef, useState } from 'react'
import { validFrontend } from '../../server/frontend-spec.mjs'
import type { Frontend } from '../frontends/protocol'
import { useDesign } from '../design/WorkspaceDesign'
import { apiScope } from '../design/componentActions'

const format = 'relay-frontend-template'
const maxBytes = 384 * 1024

// The envelope excludes installation IDs, history, approvals and stored data.
// Compatibility depends on the destination's actual capabilities. A pure
// calculator can travel between any two workspaces.
function decode(bytes: ArrayBuffer, space?: string): Frontend {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  const doc = JSON.parse(text)
  if (
    !doc ||
    doc.format !== format ||
    doc.version !== 1 ||
    Object.keys(doc).length !== 3 ||
    !validFrontend(doc.app, space)
  ) {
    throw Error('Choose a valid frontend template with permissions available in this workspace.')
  }
  rejectDuplicateFields(text, doc)
  return doc.app
}

export default function FrontendTemplate({ close }: { close: () => void }) {
  const { frontend: f, space, preview: tools, project } = useDesign()!
  const [selected, choose] = useState<Frontend>()
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const job = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => job.current?.abort(), [space, project?.id, f.preview, tools])
  const previewing = !!f.preview || !!tools
  const blocked = busy || previewing
  async function run(operation: (signal: AbortSignal) => Promise<void>) {
    if (job.current || blocked) return
    const controller = new AbortController()
    job.current = controller
    wait(true)
    fail('')
    try {
      await operation(controller.signal)
    } catch (e) {
      if (!controller.signal.aborted)
        fail(e instanceof Error && !(e instanceof SyntaxError) ? e.message : 'Invalid template file.')
    } finally {
      job.current = null
      wait(false)
    }
  }
  function select(file: File) {
    choose(undefined)
    void run(async (signal) => {
      if (file.size > maxBytes) throw Error('Choose a template under 384 KiB.')
      const bytes = await file.arrayBuffer()
      signal.throwIfAborted()
      choose(decode(bytes, space))
    })
  }
  function preview(app: Frontend) {
    void run(async (signal) => {
      const { preflight } = await import('../frontends/runtime')
      signal.throwIfAborted()
      await preflight(app, signal)
      signal.throwIfAborted()
      f.propose(app)
      close()
    })
  }
  function download() {
    if (!f.current || blocked) return
    const template = JSON.stringify({ format, version: 1, app: f.current })
    const href = URL.createObjectURL(new Blob([template], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = href
    link.download = 'relay-frontend.json'
    document.body.append(link)
    try {
      link.click()
    } finally {
      link.remove()
      setTimeout(() => URL.revokeObjectURL(href), 1000)
    }
  }
  return (
    <div className="workspace-transfer">
      <p>
        Import a full workspace interface. Inspect its code and permissions, then try it before keeping it.
      </p>
      <input
        type="file"
        hidden
        ref={input}
        aria-label="Frontend template file"
        disabled={blocked}
        accept=".json,application/json"
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) select(file)
        }}
      />
      <button type="button" className="btn" disabled={blocked} onClick={() => input.current?.click()}>
        Choose frontend file
      </button>
      {previewing && <p>Keep or discard the current preview first.</p>}
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">Checking template…</p>}
      {selected && (
        <>
          <strong>{selected.name}</strong>
          <p>{selected.summary}</p>
          {!selected.apis.length ? (
            <p>No host permissions requested.</p>
          ) : (
            selected.apis.map((api) => (
              <p key={api.id}>
                <b>{api.id}</b> · {apiScope(api, space)}
              </p>
            ))
          )}
          {f.id && selected.apis.some((api) => api.resources.includes('store')) && (
            <p>
              After you keep this interface, approved calls with matching API IDs can read or replace existing
              stored data. A new workspace starts with separate storage.
            </p>
          )}
          <details>
            <summary>Inspect frontend code</summary>
            <pre tabIndex={0} dir="ltr">
              {selected.source}
            </pre>
            {selected.apis.map((api) => (
              <pre tabIndex={0} dir="ltr" key={api.id}>
                {JSON.stringify(api, null, 2)}
              </pre>
            ))}
          </details>
          <button className="btn primary" type="button" disabled={blocked} onClick={() => preview(selected)}>
            Preview frontend
          </button>
        </>
      )}
      {f.current && (
        <>
          <strong>Export {f.current.name}</strong>
          <p>
            This shares the saved TSX and API code, including any text written directly into source. Records,
            grants and history stay here.
          </p>
          <button className="btn" type="button" disabled={blocked} onClick={download}>
            Export frontend
          </button>
        </>
      )}
    </div>
  )
}
