import { createElement, useLayoutEffect, useState, useRef, type ReactNode, type SyntheticEvent } from 'react'
import { createPortal } from 'react-dom'
import type { useDesign } from '../design/WorkspaceDesign'
import { PermissionDialog, type PermissionReview } from '../design/PermissionDialog'
import { reviewTarget, perform, denied } from '../design/componentActions'
import { startSession } from './runtime'
import type { Frontend, Node, Control } from './protocol'
import FieldDrafts, { type Fill } from './FieldDrafts'
import AppSessions, { type Recovered } from './AppSessions'
import { sessionRecorder } from './sessionHistory'
import { SessionReview, type ReviewFrame } from './SessionReview'
import { fieldRecorder } from './fieldHistory'
import { acceptsDraftField, draftControls } from './draftFields'

type Props = {
  app: Frontend
  earlier?: number
  context: NonNullable<ReturnType<typeof useDesign>>
  ready: (app?: Frontend) => void
}
type Dispatch = (event: Control, button?: HTMLButtonElement, captureOnly?: boolean) => void

// Only validated, native elements cross the boundary. No HTML injection, guest
// JS references, selectors, document IDs or resource URLs reach the browser.
type Drafts = Record<number, Control>
function paint(node: Node, dispatch: Dispatch, drafts: Drafts): ReactNode {
  if (typeof node === 'string') return node
  const { id, tag, props, children } = node
  const attrs = { ...props, key: id } as Record<string, unknown>
  if (tag === 'button') attrs.type = 'button'
  if (props.onClick)
    attrs.onClick = (e: SyntheticEvent<HTMLButtonElement>) => {
      if (e.isTrusted) dispatch({ id, type: 'onClick', value: '' }, e.currentTarget)
    }
  if (tag === 'input' || tag === 'textarea' || tag === 'select') {
    // Retain native input state across asynchronous worker round-trips.
    const draft = drafts[id]
    if (draft && 'value' in props) attrs.value = draft.value
    if (draft && 'checked' in props) attrs.checked = draft.checked
    attrs.onChange = (e: SyntheticEvent<HTMLInputElement>) => {
      const { value, checked } = e.currentTarget
      dispatch({ id, type: 'onChange', value, checked }, undefined, !props.onChange)
    }
  }
  return createElement(tag, attrs, ...children.map((n) => paint(n, dispatch, drafts)))
}
const style = `
 :host{display:block;contain:strict;isolation:isolate;overflow:auto;min-height:0;height:100%;color:inherit;background:var(--surface);font:14px/1.48 system-ui}
 *{box-sizing:border-box;min-width:0}button,input,select,textarea{font:inherit;color:inherit;background:var(--surface);border:1px solid var(--line);border-radius:7px;padding:7px 11px;max-width:100%}button{cursor:pointer}button:hover{filter:brightness(.96)}:disabled{opacity:.55;cursor:default}
 table{border-collapse:collapse}th,td{padding:6px;text-align:left}p,h1,h2,h3,h4{margin:0 0 .55em}button:focus-visible,input:focus-visible,textarea:focus-visible{outline:2px solid var(--accent)}
`
const ignoreReady = () => {}

// Never hydrate over the running renderer. Keep the original mounted, even
// when opening a saved copy fails or its code no longer renders.
export default function Canvas(props: Props) {
  const { app, context, earlier } = props
  const [copy, open] = useState<Recovered>()
  const [viewing, show] = useState(false)
  const [closing, confirm] = useState(false)
  const f = context.frontend
  const visible = !!copy && viewing
  return (
    <>
      {!earlier && (
        <AppSessions
          space={f.draftScope}
          current={app}
          versions={f.preview ? [] : f.versions}
          resumed={!!copy}
          openCopy={
            copy
              ? undefined
              : (next) => {
                  open(next)
                  show(true)
                }
          }
        />
      )}
      {copy && (
        <div className="front-bar">
          <strong>
            {visible
              ? copy.prior
                ? copy.prior.app.name + ' · Earlier design · External actions off'
                : 'Resumed session'
              : 'Original session'}
          </strong>
          {closing ? (
            <>
              <span>Close the resumed copy? Temporary edits in that copy will be lost.</span>
              <button type="button" className="btn" onClick={() => confirm(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  open(undefined)
                  show(false)
                  confirm(false)
                }}
              >
                Close copy
              </button>
            </>
          ) : (
            <>
              <button type="button" className="btn" onClick={() => show(!viewing)}>
                {visible ? 'Back to open work' : 'Return to resumed session'}
              </button>
              <button type="button" className="btn" onClick={() => confirm(true)}>
                Close resumed session
              </button>
            </>
          )}
        </div>
      )}
      <div style={{ display: visible ? 'none' : 'contents' }}>
        <LiveCanvas {...props} hidden={visible} />
      </div>
      {copy && (
        <div style={{ display: visible ? 'contents' : 'none' }}>
          <LiveCanvas
            {...props}
            hidden={!visible}
            ready={ignoreReady}
            app={copy.prior?.app ?? app}
            earlier={copy.prior?.stamp ?? earlier}
            checkpoint={copy.session.checkpoint}
            reviewed={copy.session.reviewed}
          />
        </div>
      )}
    </>
  )
}

function LiveCanvas({
  app,
  context,
  ready,
  earlier,
  checkpoint,
  reviewed,
  hidden,
}: Props & { checkpoint?: string; reviewed?: boolean; hidden: boolean }) {
  const mount = useRef<HTMLDivElement>(null)
  const [root, attach] = useState<ShadowRoot>()
  const [tree, show] = useState<Node[]>([])
  const [drafts, setDrafts] = useState<Drafts>({})
  const [notice, inform] = useState('')
  const [limitation, explain] = useState('')
  const [manual, offer] = useState<ReviewFrame>()
  const [failure, fail] = useState('')
  const [review, ask] = useState<PermissionReview>()
  const [waiting, wait] = useState(false)
  const send = useRef<Dispatch>(() => {})
  const restore = useRef<Fill>(async () => 0)
  const latest = useRef(context)
  const currentApp = useRef(app)
  const previousStamp = useRef(earlier)
  const space = context.frontend.draftScope
  const [controls, setControls] = useState<ReturnType<typeof draftControls>>([])
  const rendered = useRef(controls)
  useLayoutEffect(() => {
    latest.current = context
    currentApp.current = app
    previousStamp.current = earlier
    rendered.current = controls
  })
  // The parent keys each renderer by the exact design and preserves that
  // instance on preview installation. The installed copy is deserialized.
  const initial = useRef(app).current
  useLayoutEffect(() => {
    const host = mount.current!
    attach(host.shadowRoot ?? host.attachShadow({ mode: 'open' }))
    // React can re-activate a hidden Coding workspace after suspending effects.
    // Never carry an approval or a pending input across renderer sessions.
    ask(undefined)
    wait(false)
    setDrafts({})
    show([])
    setControls([])
    inform('')
    fail('')
    ready(undefined)
    explain('')
    offer(undefined)
    const session = startSession(initial, checkpoint)
    const capture = sessionRecorder(space, initial, checkpoint)
    // Manual copies stay private after recovery. An approved action may
    // affect any later state, even when the next click invokes no API.
    let receivedData = !!reviewed
    let revision = 0
    const recorder = fieldRecorder(space, initial.name, receivedData)
    let latestControls: typeof controls = []
    const job = new AbortController()
    const signal = job.signal
    let pending = false,
      queued = 0,
      stopped = false
    async function dispatch(event: Control | null, trigger?: HTMLButtonElement) {
      if (signal.aborted || stopped) return
      const ticket = ++revision
      let frame = await session.send(event)
      if (signal.aborted) return
      if (!event && checkpoint !== undefined && frame.checkpoint !== checkpoint)
        throw Error('This session could not be reopened exactly. Your original work is still available.')
      if (!receivedData && !frame.request) {
        // A row editor may never have a submit button. Its first edit creates
        // a record checkpoint, including the identity absent from Field drafts.
        capture(
          frame.checkpoint,
          event?.type === 'onClick' ||
            (event?.type === 'onChange' && frame.checkpoint?.startsWith('{') === true),
        )
        if (event && !frame.checkpoint)
          explain('Some interactions cannot be saved in App sessions. Copy important work before leaving.')
      }
      if (frame.request) {
        const app = currentApp.current
        const op = frame.request
        const c = latest.current
        const allowed = () =>
          !signal.aborted &&
          trigger?.isConnected &&
          trigger.getClientRects().length &&
          !document.hidden &&
          !previousStamp.current &&
          !latest.current.frontend.preview &&
          latest.current.frontend.active === app &&
          currentApp.current === app
        const component = {
          id: c.frontend.id ?? '',
          name: app.name,
          source: app.source,
          location: 'workspace' as const,
          permissions: ['api'],
          apis: app.apis,
        }
        const target = reviewTarget(op, c.project, component, c.accounts, undefined, c.space, c.spaceName)
        const previewNotice = c.space?.startsWith('custom-')
          ? 'Choose “Use this app” before running actions. Relay will ask for approval.'
          : 'Keep the frontend to use its APIs.'
        let result = denied(c.frontend.preview ? previewNotice : 'Action unavailable.')
        if (target && allowed() && !document.querySelector('dialog[open]')) {
          pending = true
          wait(true)
          const consent = await new Promise<boolean>((resolve) => {
            const abort = () => resolve(false)
            signal.addEventListener('abort', abort, { once: true })
            ask({
              name: app.name,
              target,
              decide: (ok) => {
                signal.removeEventListener('abort', abort)
                ask(undefined)
                resolve(ok)
              },
            })
          })
          if (signal.aborted) return
          if (consent && allowed()) {
            // Later handlers can copy transformed result data into state. Even
            // after an error, stop recording this worker before delivering it.
            receivedData = true
            recorder.pause()
            result = await perform(target, signal)
          } else result = denied('Permission denied.')
          pending = false
          if (signal.aborted) return
          wait(false)
        }
        inform(result.ok ? op.id + ' completed.' : result.error)
        frame = await session.send({ type: 'result', value: { id: op.id, ...result } })
      }
      if (!signal.aborted) {
        if (receivedData) {
          if (frame.checkpoint) {
            explain('')
            offer({
              checkpoint: frame.checkpoint,
              current: () =>
                ticket === revision &&
                !stopped &&
                !pending &&
                !queued &&
                !signal.aborted &&
                !document.hidden &&
                host.isConnected &&
                host.getClientRects().length > 0,
            })
          } else {
            offer(undefined)
            explain(
              'Session saving paused. This app cannot provide a complete copy. Copy important work before leaving.',
            )
          }
        }
        latestControls = draftControls(frame.tree, frame.usesRecords)
        setControls(latestControls)
        show(frame.tree)
        ready(currentApp.current)
      }
    }
    function stop(e: unknown) {
      if (signal.aborted) return
      stopped = true
      offer(undefined)
      session.close()
      ready(undefined)
      fail(e instanceof Error ? e.message : 'Could not render the workspace.')
    }
    let chain = dispatch(null).catch(stop)
    restore.current = async (items, privateDraft) => {
      if (
        pending ||
        stopped ||
        queued ||
        signal.aborted ||
        latest.current.frontend.active !== currentApp.current
      )
        return 0
      pending = true
      recorder.separate()
      let count = 0
      try {
        for (const { target, field } of items) {
          if (signal.aborted || latest.current.frontend.active !== currentApp.current) break
          // A previous change may have removed a control or changed its meaning.
          const fresh = latestControls.find((c) => c.id === target.id)
          if (
            !fresh ||
            fresh.label !== target.label ||
            fresh.container !== target.container ||
            fresh.key !== target.key ||
            fresh.kind !== target.kind ||
            fresh.value !== target.value ||
            fresh.checked !== target.checked ||
            !acceptsDraftField(field, fresh)
          )
            continue
          if (privateDraft && !receivedData) {
            receivedData = true
            recorder.pause()
          }
          await dispatch({ type: 'onChange', id: target.id, value: field.value, checked: field.checked })
          const result = latestControls.find((c) => c.id === target.id && c.key === target.key)
          if (
            result &&
            (target.kind === 'checkbox' ? result.checked === field.checked : result.value === field.value)
          )
            count++
        }
      } catch (error) {
        stop(error)
      } finally {
        pending = false
      }
      return count
    }
    send.current = (event, trigger, captureOnly) => {
      if (pending || stopped || signal.aborted) return
      const f = latest.current.frontend
      let reconcile: ReturnType<typeof recorder.record>
      if (event.type === 'onChange') {
        const control = rendered.current.find((c) => c.id === event.id)
        if (control)
          reconcile = recorder.record(
            control,
            event.value,
            event.checked,
            !previousStamp.current && !!f.preview,
            previousStamp.current ?? (f.preview ? 0 : f.versions[0].stamp),
          )
      }
      if (captureOnly) return
      if (event.type === 'onClick') recorder.separate()
      // A click started in a preview must never gain authority if the same
      // renderer becomes the installed app before the worker replies.
      const approvedTrigger = f.preview || previousStamp.current ? undefined : trigger
      if (++queued > 100) {
        stop(Error('Too many pending interactions. Reopen this workspace.'))
        return
      }
      // React restores controlled input values synchronously. Keep the latest
      // edit visible until this exact event returns from the isolated renderer.
      if (event.type === 'onChange') setDrafts((old) => ({ ...old, [event.id]: event }))
      chain = chain
        .then(() => dispatch(event, approvedTrigger))
        .then(() => {
          if (!signal.aborted) reconcile?.(latestControls)
        })
        .catch(stop)
        .finally(() => {
          queued--
          if (event.type === 'onChange' && !signal.aborted)
            setDrafts((old) => {
              if (old[event.id] !== event) return old
              const next = { ...old }
              delete next[event.id]
              return next
            })
        })
    }
    return () => {
      job.abort()
      session.close()
    }
  }, [initial, ready, space, checkpoint, reviewed])
  return (
    <>
      {(tree.length > 0 || failure) && (
        <FieldDrafts
          space={space}
          controls={controls}
          fill={earlier || waiting || failure ? undefined : restore.current}
        />
      )}
      {manual && !hidden && !waiting && (
        <SessionReview
          frame={manual}
          space={space}
          app={initial}
          workspace={context.spaceName ?? context.project?.name ?? space}
        />
      )}
      {limitation && <small className="session-limit">{limitation}</small>}
      {failure && <p role="alert">{failure}</p>}
      {!waiting && notice && <span role="status">{notice}</span>}
      {waiting && <span role="status">Waiting for approval or response…</span>}
      <div
        ref={mount}
        className={hidden ? 'front-hidden-canvas' : earlier ? 'front-previous-canvas' : 'front-canvas'}
        inert={waiting || !!failure}
        onKeyDown={(e) => e.stopPropagation()}
      >
        {root &&
          !failure &&
          createPortal(
            <>
              <style>{style}</style>
              {tree.map((node) => paint(node, send.current, drafts))}
            </>,
            root,
          )}
      </div>
      {review && <PermissionDialog review={review} />}
    </>
  )
}
