import { LegacyPrompt } from './LegacyPrompt'
import { useDesignerRequest, designerBook } from './designerBook'
import { useLayoutEffect, useRef, useState } from 'react'
import { useDesign } from '../design/WorkspaceDesign'
import { DesignAccount, useDesignAccount } from '../design/DesignAccount'
import { apiScope } from '../design/componentActions'
import { validFrontend } from '../../server/frontend-spec.mjs'
import type { Frontend } from './protocol'
import type { FrontendTurn } from './useFrontend'
import { editablePreview, type DesignDraft, type DraftCode } from './designDraft'
import { preflight } from './runtime'
import AppSessions from './AppSessions'
import FieldDrafts from './FieldDrafts'
import './frontend.css'

export type EditorProps = {
  dirtyChanged: (dirty: boolean) => void
  prompt?: { text: string }
  close: () => void
  busy: (b: boolean) => void
}
export default function Editor(props: EditorProps) {
  const context = useDesign()!
  return <WorkspaceEditor key={context.frontend.draftScope} context={context} {...props} />
}

function WorkspaceEditor({
  context,
  prompt,
  close,
  busy,
  dirtyChanged,
}: EditorProps & { context: NonNullable<ReturnType<typeof useDesign>> }) {
  const { frontend: f, space, accounts } = context
  const design = f.designDraft
  const recoveryBlocked = !!(design.recovery || design.invalid)
  const personal = space?.startsWith('custom-')
  const selection = useDesignAccount(space ?? 'coding', accounts)
  const blocked = selection.multiple && !!selection.problem
  const usingCodex = useRef(false)
  const [text, writePrompt, clearSubmitted] = useDesignerRequest(f.draftScope, 'full')
  const [error, fail] = useState('')
  const [phase, label] = useState('')
  const [source, edit] = useState<string>()
  const [handlers, apis] = useState<string>()
  const [showCode, inspect] = useState(!!design.code?.pending)
  const candidate = design.reviewCode ? design.checkedApp : (f.preview?.app ?? f.current)
  const sourceText = design.code?.source ?? source ?? candidate?.source ?? ''
  const definitions = design.code?.definitions ?? handlers ?? JSON.stringify(candidate?.apis ?? [], null, 2)
  const job = useRef<AbortController | null>(null)
  const dirty = design.code?.pending || source !== undefined || handlers !== undefined
  useLayoutEffect(() => dirtyChanged(dirty), [dirty, dirtyChanged])
  const working = !!phase
  const base = { raw: f.raw, preview: f.preview?.key }
  const baseline = useRef(base)
  const changed =
    dirty &&
    (design.enabled
      ? design.stale
      : baseline.current.raw !== base.raw || baseline.current.preview !== base.preview)
  useLayoutEffect(() => {
    if (!dirty) baseline.current = base
  }, [base.raw, base.preview, dirty])
  useLayoutEffect(() => {
    const seed = prompt?.text
      .replace(/^full(?:\s+|$)/i, '')
      .trim()
      .slice(0, 2400)
    if (seed && !text && !job.current && !dirty) writePrompt(seed)
  }, [prompt])
  useLayoutEffect(
    () => () => {
      if (!job.current) return
      job.current.abort()
      job.current = null
      busy(false)
    },
    [],
  )
  function stop() {
    job.current?.abort()
    job.current = null
    label('')
    busy(false)
  }
  // Stop automatic repair on a lost profile without interrupting local checks.
  useLayoutEffect(() => {
    if (!usingCodex.current) return
    if (job.current) stop()
    fail('')
    usingCodex.current = false
  }, [selection.account, blocked])
  function recoverCode(recovery: DesignDraft, issue = '') {
    const code = recovery.code ?? editablePreview(recovery.preview?.app)
    if (!code) {
      fail('This design draft could not be read. Discard it to continue.')
      return
    }
    try {
      design.recoverCode(recovery, { ...code, pending: true })
      inspect(true)
      fail(issue)
    } catch (error) {
      fail(error instanceof Error ? error.message : 'Could not open the design draft.')
    }
  }
  function resumeDraft() {
    const recovery = design.recovery
    if (!recovery || job.current) return
    const app = recovery.preview?.app
    if (recovery.reviewCode) return recoverCode(recovery)
    if (!app || design.stale || !validFrontend(app, space)) {
      recoverCode(recovery, app && !design.stale ? 'Review the saved code before previewing.' : '')
      return
    }
    void run({ app: app as Frontend, recovery })
  }
  async function run(manual?: {
    app: Frontend
    conversation?: FrontendTurn[]
    code?: DraftCode
    recovery?: DesignDraft
  }) {
    const request = text.trim()
    if (
      job.current ||
      f.stale ||
      changed ||
      (recoveryBlocked && !manual?.recovery) ||
      (!manual && (blocked || dirty || !request || request.length > 2400))
    )
      return
    usingCodex.current = !manual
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
        let app = manual?.app
        if (!app) {
          const repair = issue ? `Repair this validation failure: ${issue} Original request: ` : ''
          const response = await fetch('/api/workspace-design', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal,
            body: JSON.stringify({
              space,
              frontend: true,
              account: selection.account,
              request: repair.length + request.length <= 2400 ? repair + request : request,
              previous,
            }),
          })
          const reply = await response.json()
          if (response.status === 422 && attempt < 2) {
            issue = typeof reply.error === 'string' ? reply.error.slice(0, 280) : 'Invalid frontend.'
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
        const turns = manual
          ? manual.conversation
          : [...f.conversation, { request, change: app.summary || app.name }]
        const saving = f.propose(app, turns, { code: manual?.code, recovery: manual?.recovery })
        edit(undefined)
        apis(undefined)
        inspect(!!manual?.recovery?.code?.pending)
        if (!manual) {
          await saving
          const book = designerBook(f.draftScope)
          if (!signal.aborted && !book.slot('design').failed) clearSubmitted()
        }
        return
      }
    } catch (e) {
      if (!signal.aborted) {
        const issue = e instanceof Error ? e.message : 'Could not build the frontend.'
        if (manual?.recovery) recoverCode(manual.recovery, issue)
        else fail(issue)
      }
    } finally {
      if (job.current === controller) {
        job.current = null
        label('')
        busy(false)
      }
    }
  }
  function preview() {
    usingCodex.current = false
    try {
      const app = {
        name: candidate?.name ?? 'Custom workspace',
        summary: candidate?.summary ?? 'Edited locally',
        source: sourceText,
        apis: JSON.parse(definitions),
      }
      void run({ app, code: { source: sourceText, definitions, pending: false } })
    } catch {
      fail('Enter a JSON array of API definitions.')
    }
  }
  function discardDraft() {
    design.discard()
    fail('')
  }
  return (
    <section className="workspace-prompt front-editor" aria-label="Build a full workspace">
      {!space && !text && <LegacyPrompt kind="full" />}
      {recoveryBlocked && (
        <div aria-label="Unfinished design" role="region">
          <p role={design.stale || design.invalid ? 'alert' : undefined}>
            {design.invalid
              ? 'This design draft could not be read.'
              : design.stale
                ? 'The installed frontend changed since this draft. You can recover the code and review it before previewing.'
                : design.reviewCode
                  ? 'Resume to review your saved code before previewing.'
                  : 'Your design is paused. Resume to check and preview it.'}
          </p>
          <div className="front-actions">
            {design.recovery && (
              <button type="button" className="btn" disabled={working} onClick={resumeDraft}>
                Resume design draft
              </button>
            )}
            <button type="button" className="btn" disabled={working} onClick={discardDraft}>
              Discard design draft
            </button>
          </div>
        </div>
      )}
      <Conversation turns={f.conversation} />
      <div className="layout-request">
        <textarea
          aria-label="Describe your workspace"
          autoFocus
          rows={3}
          maxLength={2400}
          value={text}
          onChange={(e) => writePrompt(e.target.value)}
          readOnly={working}
          placeholder={
            candidate ? 'Describe what you want to change…' : 'Describe the workspace you want to build…'
          }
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
            <button className="btn" type="button" onClick={stop}>
              Stop
            </button>
          ) : (
            <button
              type="button"
              className="btn primary"
              disabled={
                blocked || !text.trim() || text.trim().length > 2400 || dirty || f.stale || recoveryBlocked
              }
              onClick={() => void run()}
            >
              {personal ? (candidate ? 'Update preview' : 'Build preview') : 'Build frontend'}
            </button>
          )}
        </div>
      </div>
      {blocked && (
        <p role="status">
          {selection.problem}. Reconnect in Settings or choose another Codex account. You can still preview
          code locally.
        </p>
      )}
      <p role="status">
        {phase ||
          (personal
            ? 'Codex receives your request and the app code. Saved records stay in Relay.'
            : 'Codex receives this request, the latest source and API definitions. Saved API records stay in Relay.')}
      </p>
      <p>Field drafts and supported app sessions stay in this browser. Save important records in the app.</p>
      {!space && !f.active && <AppSessions key={'sessions' + f.draftScope} space={f.draftScope} />}
      {!space && !f.active && <FieldDrafts key={f.draftScope} space={f.draftScope} />}
      {f.storageChanges.needsConsent && <p>Review the storage changes in the preview before keeping it.</p>}
      {design.code?.pending && f.preview && (
        <p>The preview shows the last checked version. Preview TSX to try your latest edits.</p>
      )}
      {design.reviewCode && !recoveryBlocked && (
        <p>
          Review your recovered code. Choose Preview TSX to check it before changing the installed frontend.
        </p>
      )}
      {candidate && (
        <p>
          <strong>{candidate.name}</strong>
          {candidate.summary &&
            candidate.summary !== f.conversation.at(-1)?.change &&
            ` · ${candidate.summary}`}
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
              {f.enabled ? 'Use built-in view' : personal ? 'Use saved app' : 'Use saved frontend'}
            </button>
          )
        )}
        <button
          type="button"
          className="btn"
          disabled={recoveryBlocked}
          aria-expanded={showCode}
          onClick={() => inspect(!showCode)}
        >
          {personal ? 'Edit code' : 'Frontend code'}
        </button>
      </div>
      {showCode && (
        <fieldset disabled={working || recoveryBlocked}>
          <label>
            Workspace.tsx
            <textarea
              spellCheck={false}
              rows={12}
              value={sourceText}
              onChange={(e) => {
                if (design.enabled) design.edit({ source: e.target.value, definitions, pending: true })
                else edit(e.target.value)
              }}
            />
          </label>
          <label>
            API definitions
            <textarea
              spellCheck={false}
              rows={4}
              value={definitions}
              onChange={(e) => {
                if (design.enabled)
                  design.edit({ source: sourceText, definitions: e.target.value, pending: true })
                else apis(e.target.value)
              }}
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
              disabled={!dirty || !design.canRevert}
              onClick={() => {
                design.revert()
                edit(undefined)
                apis(undefined)
                fail('')
              }}
            >
              Revert edits
            </button>
            {design.reviewCode && !recoveryBlocked && (
              <button type="button" className="btn" onClick={discardDraft}>
                Discard design draft
              </button>
            )}
          </div>
        </fieldset>
      )}
      {f.versions.length > 1 && (
        <details className="design-history">
          <summary>
            {personal ? 'App history' : 'Frontend history'} ({f.versions.length - 1})
          </summary>
          <p>Restoring a design leaves saved records unchanged.</p>
          <ol>
            {f.versions.slice(1).map(({ stamp, app, conversation }, index) => (
              <li key={stamp + ':' + index}>
                <span>
                  {app.name} · {new Date(stamp).toLocaleString()}
                </span>
                <button
                  type="button"
                  className="btn"
                  disabled={working || dirty || !!f.preview || recoveryBlocked}
                  onClick={() => void run({ app, conversation: conversation ?? [] })}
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

function Conversation({ turns }: { turns: FrontendTurn[] }) {
  const latest = turns.at(-1)
  if (!latest) return null
  const earlier = turns.slice(0, -1)
  return (
    <section className="front-conversation" aria-label="Workspace conversation">
      {!!earlier.length && (
        <details>
          <summary>Earlier requests ({earlier.length})</summary>
          {earlier.map((turn, index) => (
            <ConversationTurn key={index} turn={turn} />
          ))}
        </details>
      )}
      <ConversationTurn turn={latest} />
    </section>
  )
}

function ConversationTurn({ turn }: { turn: FrontendTurn }) {
  return (
    <div className="front-turn">
      <p>
        <strong>You</strong> {turn.request}
      </p>
      <p>
        <strong>Codex</strong> {turn.change}
      </p>
    </div>
  )
}
