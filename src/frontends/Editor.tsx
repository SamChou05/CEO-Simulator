import { useSession } from '../desks/data'
import { useLayoutEffect, useRef, useState } from 'react'
import { useDesign } from '../design/WorkspaceDesign'
import { DesignAccount, useDesignAccount } from '../design/DesignAccount'
import { apiScope } from '../design/componentActions'
import { validFrontend } from '../../server/frontend-spec.mjs'
import type { Frontend } from './protocol'
import { preflight } from './runtime'
import './frontend.css'

export type EditorProps = {
  dirtyChanged: (dirty: boolean) => void
  prompt?: { text: string }
  close: () => void
  busy: (b: boolean) => void
}
export default function Editor({ prompt, close, busy, dirtyChanged }: EditorProps) {
  const context = useDesign()!
  const { frontend: f, space, accounts } = context
  const selection = useDesignAccount(space ?? 'coding', accounts)
  const [text, write, unsaved] = useSession(
    'relay:frontend-prompt:' + (space ?? 'coding'),
    '',
    (value) => typeof value === 'string' && value.length <= 4000,
  )
  const [error, fail] = useState('')
  const [phase, label] = useState('')
  const [source, edit] = useState<string>()
  const [handlers, apis] = useState<string>()
  const [showCode, inspect] = useState(false)
  const candidate = f.preview?.app ?? f.current
  const job = useRef<AbortController | null>(null)
  const dirty = source !== undefined || handlers !== undefined
  useLayoutEffect(() => dirtyChanged(dirty), [dirty, dirtyChanged])
  const working = !!phase
  const baseline = useRef(f.raw)
  const changed = dirty && baseline.current !== f.raw
  useLayoutEffect(() => {
    if (!dirty) baseline.current = f.raw
  }, [f.raw, dirty])
  useLayoutEffect(() => {
    if (prompt?.text && !job.current) write(prompt.text.replace(/^full(?:\s+|$)/i, ''))
  }, [prompt])
  useLayoutEffect(() => () => job.current?.abort(), [])
  async function run(manual?: Frontend) {
    if (job.current || f.stale || changed) return
    const controller = new AbortController()
    const { signal } = controller
    job.current = controller
    busy(true)
    fail('')
    try {
      let previous = candidate
      let issue = ''
      for (let attempt = 0; attempt < 3; attempt++) {
        label(attempt ? 'Repairing frontend…' : 'Building frontend…')
        let app = manual
        if (!app) {
          const request =
            (issue
              ? 'Repair this specific failure while keeping the requested behavior. ' +
                issue +
                ' Original request: '
              : '') + text.trim()
          const response = await fetch('/api/workspace-design', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal,
            body: JSON.stringify({
              space,
              frontend: true,
              account: selection.account,
              request: request.slice(0, 2400),
              previous,
            }),
          })
          const reply = await response.json()
          if (response.status === 422 && attempt < 2) {
            issue = reply.error
            continue
          }
          if (!response.ok) throw Error(reply.error || 'Generation failed.')
          app = reply.design
        }
        signal.throwIfAborted()
        if (!app || !validFrontend(app, space))
          throw Error('Check the workspace source, permissions and API definitions.')
        label('Compiling TSX and checking APIs…')
        try {
          await preflight(app, signal)
        } catch (e) {
          signal.throwIfAborted()
          if (manual || attempt === 2) throw e
          previous = app
          // Only send validation diagnostics from the local test, never live API data.
          issue = e instanceof Error ? e.message.slice(0, 280) : 'Invalid frontend.'
          continue
        }
        signal.throwIfAborted()
        f.propose(app)
        edit(undefined)
        apis(undefined)
        inspect(false)
        if (!manual) write('')
        return
      }
    } catch (e) {
      if (!signal.aborted) fail(e instanceof Error ? e.message : 'Could not build the frontend.')
    } finally {
      job.current = null
      label('')
      busy(false)
    }
  }
  function preview() {
    try {
      const app = {
        name: candidate?.name ?? 'Custom workspace',
        summary: candidate?.summary ?? 'Edited locally',
        source: source ?? candidate?.source ?? '',
        apis: JSON.parse(handlers ?? JSON.stringify(candidate?.apis ?? [])),
      }
      void run(app)
    } catch {
      fail('Enter a JSON array of API definitions.')
    }
  }
  return (
    <section className="workspace-prompt front-editor" aria-label="Build a full workspace">
      {unsaved && <p role="status">This prompt is only available until you reload.</p>}
      <div className="layout-request">
        <textarea
          aria-label="Describe your workspace"
          autoFocus
          rows={3}
          maxLength={2400}
          value={text}
          onChange={(e) => write(e.target.value)}
          readOnly={working}
          placeholder="Describe your entire workspace, its tools and how they should work…"
          onKeyDown={(e) => {
            if (
              (e.metaKey || e.ctrlKey) &&
              e.key === 'Enter' &&
              !e.nativeEvent.isComposing &&
              text.trim() &&
              !dirty
            ) {
              e.preventDefault()
              void run()
            }
          }}
        />
        <div>
          {selection.multiple ? (
            <DesignAccount selection={selection} disabled={working} />
          ) : (
            <span>Default Codex</span>
          )}
          {working ? (
            <button
              className="btn"
              type="button"
              onClick={() => {
                job.current?.abort()
                label('')
                busy(false)
              }}
            >
              Stop
            </button>
          ) : (
            <button
              type="button"
              className="btn primary"
              disabled={!text.trim() || dirty || f.stale}
              onClick={() => void run()}
            >
              Build frontend
            </button>
          )}
        </div>
      </div>
      <p role="status">
        {phase ||
          'Codex receives your prompt and frontend source, including API definitions. Up to three turns with repairs.'}
      </p>
      {candidate && (
        <p>
          <strong>{candidate.name}</strong> · {candidate.summary}
        </p>
      )}
      {candidate?.apis.map((api) => (
        <p key={api.id}>
          {api.id} · {apiScope(api, space)}
        </p>
      ))}
      {(error || changed || f.stale || f.invalid || f.error) && (
        <p role="alert">
          {error ||
            f.error ||
            (f.invalid
              ? 'Saved frontend unavailable. The built-in workspace is still accessible.'
              : 'Another window changed this workspace. Discard stale edits before continuing.')}
        </p>
      )}
      <div className="front-actions">
        {f.preview ? (
          <>
            <button type="button" disabled={working} className="btn primary" onClick={close}>
              View preview
            </button>
            <button type="button" className="btn" disabled={working || dirty} onClick={f.discard}>
              Discard preview
            </button>
          </>
        ) : (
          f.current && (
            <button type="button" className="btn" disabled={working || dirty} onClick={f.toggle}>
              {f.enabled ? 'Use built-in view' : 'Use saved frontend'}
            </button>
          )
        )}
        <button type="button" className="btn" aria-expanded={showCode} onClick={() => inspect(!showCode)}>
          Frontend code
        </button>
      </div>
      {showCode && (
        <fieldset disabled={working}>
          <label>
            Workspace.tsx
            <textarea
              spellCheck={false}
              rows={12}
              value={source ?? candidate?.source ?? ''}
              onChange={(e) => edit(e.target.value)}
            />
          </label>
          <label>
            API definitions
            <textarea
              spellCheck={false}
              rows={4}
              value={handlers ?? JSON.stringify(candidate?.apis ?? [], null, 2)}
              onChange={(e) => apis(e.target.value)}
            />
          </label>
          <div className="front-actions">
            <button
              type="button"
              className="btn primary"
              disabled={changed || f.stale || !dirty}
              onClick={preview}
            >
              Preview TSX
            </button>
            <button
              type="button"
              className="btn"
              disabled={!dirty}
              onClick={() => {
                edit(undefined)
                apis(undefined)
                fail('')
              }}
            >
              Revert edits
            </button>
          </div>
        </fieldset>
      )}
      {f.versions.length > 1 && (
        <details className="design-history">
          <summary>Frontend history ({f.versions.length - 1})</summary>
          <p>Restoring code leaves saved API records unchanged.</p>
          <ol>
            {f.versions.slice(1).map(({ stamp, app }) => (
              <li key={stamp}>
                <span>
                  {app.name} · {new Date(stamp).toLocaleString()}
                </span>
                <button
                  type="button"
                  className="btn"
                  disabled={working || dirty || !!f.preview}
                  onClick={() => void run(app)}
                >
                  Preview version
                </button>
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  )
}
