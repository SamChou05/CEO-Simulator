import { createElement, useLayoutEffect, useState, useRef, type ReactNode, type SyntheticEvent } from 'react'
import { createPortal } from 'react-dom'
import type { useDesign } from '../design/WorkspaceDesign'
import { PermissionDialog, type PermissionReview } from '../design/PermissionDialog'
import { reviewTarget, perform, denied } from '../design/componentActions'
import { startSession } from './runtime'
import type { Frontend, Node, Control } from './protocol'

type Props = {
  app: Frontend
  context: NonNullable<ReturnType<typeof useDesign>>
  ready: (app?: Frontend) => void
}
type Dispatch = (event: Control, button?: HTMLButtonElement) => void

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
  if (props.onChange) {
    // Retain native input state across asynchronous worker round-trips.
    const draft = drafts[id]
    if (draft && 'value' in props) attrs.value = draft.value
    if (draft && 'checked' in props) attrs.checked = draft.checked
    attrs.onChange = (e: SyntheticEvent<HTMLInputElement>) => {
      const { value, checked } = e.currentTarget
      dispatch({ id, type: 'onChange', value, checked })
    }
  }
  return createElement(tag, attrs, ...children.map((n) => paint(n, dispatch, drafts)))
}
const style = `
 :host{display:block;contain:strict;isolation:isolate;overflow:auto;min-height:0;height:100%;color:inherit;background:var(--surface);font:14px/1.48 system-ui}
 *{box-sizing:border-box;min-width:0}button,input,select,textarea{font:inherit;color:inherit;background:var(--surface);border:1px solid var(--line);border-radius:7px;padding:7px 11px;max-width:100%}button{cursor:pointer}button:hover{filter:brightness(.96)}:disabled{opacity:.55;cursor:default}
 table{border-collapse:collapse}th,td{padding:6px;text-align:left}p,h1,h2,h3,h4{margin:0 0 .55em}button:focus-visible,input:focus-visible,textarea:focus-visible{outline:2px solid var(--accent)}
`
export default function Canvas({ app, context, ready }: Props) {
  const mount = useRef<HTMLDivElement>(null)
  const [root, attach] = useState<ShadowRoot>()
  const [tree, show] = useState<Node[]>([])
  const [drafts, setDrafts] = useState<Drafts>({})
  const [notice, inform] = useState('')
  const [failure, fail] = useState('')
  const [review, ask] = useState<PermissionReview>()
  const [waiting, wait] = useState(false)
  const send = useRef<Dispatch>(() => {})
  const latest = useRef(context)
  useLayoutEffect(() => {
    latest.current = context
  })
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
    const session = startSession(app)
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
        const op = frame.request
        const c = latest.current
        const allowed = () =>
          !signal.aborted &&
          trigger?.isConnected &&
          trigger.getClientRects().length &&
          !document.hidden &&
          !latest.current.frontend.preview &&
          latest.current.frontend.active === app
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
        show(frame.tree)
        ready(app)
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
    send.current = (event, trigger) => {
      if (pending || stopped || signal.aborted) return
      if (++queued > 100) {
        stop(Error('Too many pending interactions. Reopen this workspace.'))
        return
      }
      // React restores controlled input values synchronously. Keep the latest
      // edit visible until this exact event returns from the isolated renderer.
      if (event.type === 'onChange') setDrafts((old) => ({ ...old, [event.id]: event }))
      chain = chain
        .then(() => dispatch(event, trigger))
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
  }, [app, ready])
  return (
    <>
      {failure && <p role="alert">{failure}</p>}
      {!waiting && notice && <span role="status">{notice}</span>}
      {waiting && <span role="status">Waiting for approval or response…</span>}
      <div
        ref={mount}
        className="front-canvas"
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
