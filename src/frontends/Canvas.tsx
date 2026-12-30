import {
  createElement,
  useLayoutEffect,
  useMemo,
  useState,
  useRef,
  type ReactNode,
  type SyntheticEvent,
} from 'react'
import { createPortal } from 'react-dom'
import type { useDesign } from '../design/WorkspaceDesign'
import { PermissionDialog, type PermissionReview } from '../design/PermissionDialog'
import { reviewTarget, perform, denied } from '../design/componentActions'
import { startSession } from './runtime'
import type { Frontend, Node, Control } from './protocol'
import FieldDrafts, { type Fill } from './FieldDrafts'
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
export default function Canvas({ app, context, ready, earlier }: Props) {
  const mount = useRef<HTMLDivElement>(null)
  const [root, attach] = useState<ShadowRoot>()
  const [tree, show] = useState<Node[]>([])
  const [drafts, setDrafts] = useState<Drafts>({})
  const [notice, inform] = useState('')
  const [failure, fail] = useState('')
  const [review, ask] = useState<PermissionReview>()
  const [waiting, wait] = useState(false)
  const send = useRef<Dispatch>(() => {})
  const restore = useRef<Fill>(async () => 0)
  const latest = useRef(context)
  const currentApp = useRef(app)
  const previousStamp = useRef(earlier)
  const space = context.frontend.draftScope
  const controls = useMemo(() => draftControls(tree), [tree])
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
    inform('')
    fail('')
    ready(undefined)
    const session = startSession(initial)
    const recorder = fieldRecorder(space, initial.name)
    let latestTree: Node[] = []
    const job = new AbortController()
    const signal = job.signal
    let pending = false,
      queued = 0,
      stopped = false
    async function dispatch(event: Control | null, trigger?: HTMLButtonElement) {
      if (signal.aborted || stopped) return
      let frame = await session.send(event)
      if (signal.aborted) return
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
        let result = denied(c.frontend.preview ? 'Keep the frontend to use its APIs.' : 'Action unavailable.')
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
          result = consent && allowed() ? await perform(target, signal) : denied('Permission denied.')
          pending = false
          if (signal.aborted) return
          wait(false)
        }
        inform(result.ok ? op.id + ' completed.' : result.error)
        frame = await session.send({ type: 'result', value: { id: op.id, ...result } })
      }
      if (!signal.aborted) {
        latestTree = frame.tree
        show(frame.tree)
        ready(currentApp.current)
      }
    }
    function stop(e: unknown) {
      if (signal.aborted) return
      stopped = true
      session.close()
      ready(undefined)
      fail(e instanceof Error ? e.message : 'Could not render the workspace.')
    }
    let chain = dispatch(null).catch(stop)
    restore.current = async (items) => {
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
          const fresh = draftControls(latestTree).find((c) => c.id === target.id)
          if (
            !fresh ||
            fresh.label !== target.label ||
            fresh.key !== target.key ||
            fresh.kind !== target.kind ||
            fresh.value !== target.value ||
            fresh.checked !== target.checked ||
            !acceptsDraftField(field, fresh)
          )
            continue
          await dispatch({ type: 'onChange', id: target.id, value: field.value, checked: field.checked })
          const result = draftControls(latestTree).find((c) => c.id === target.id && c.key === target.key)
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
          if (!signal.aborted) reconcile?.(draftControls(latestTree))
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
  }, [initial, ready, space])
  return (
    <>
      {(tree.length > 0 || failure) && (
        <FieldDrafts
          space={space}
          controls={controls}
          fill={earlier || waiting || failure ? undefined : restore.current}
        />
      )}
      {failure && <p role="alert">{failure}</p>}
      {!waiting && notice && <span role="status">{notice}</span>}
      {waiting && <span role="status">Waiting for approval or response…</span>}
      <div
        ref={mount}
        className={earlier ? 'front-previous-canvas' : 'front-canvas'}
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
