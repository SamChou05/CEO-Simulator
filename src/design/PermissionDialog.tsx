import { useId, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { ShieldCheck } from 'lucide-react'
import { operationLabels, type Target } from './componentActions'
import './component-permission.css'

export type PermissionReview = {
  name: string
  target: Target
  decide: (allowed: boolean) => void
}

export function PermissionDialog({ review }: { review: PermissionReview }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const deny = useRef<HTMLButtonElement>(null)
  const title = useId()
  const info = useId()
  useLayoutEffect(() => {
    const box = dialog.current!
    box.showModal()
    deny.current?.focus({ preventScroll: true })
    return () => box.close()
  }, [])
  const { name, target, decide } = review
  const api = target.body.api
  // Present above the app, outside every generated CSS selector. Default to
  // denial and contain ambient shortcuts, including the chat Escape handler.
  return createPortal(
    <dialog
      ref={dialog}
      className="component-permission"
      aria-labelledby={title}
      aria-describedby={info}
      onCancel={(e) => {
        e.preventDefault()
        decide(false)
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault()
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <h2 id={title}>
        <ShieldCheck size={21} /> Allow component action?
      </h2>
      <div id={info}>
        <strong>
          {api?.resources.includes('createRecord')
            ? 'Create a workspace record'
            : operationLabels[target.body.operation.kind]}
        </strong>
        <p>{target.explanation}</p>
      </div>
      <dl tabIndex={0} aria-label="Request details">
        <div>
          <dt>Component</dt>
          <dd>{name}</dd>
        </div>
        {target.fields.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
        {api && (
          <div>
            <dt>Handler</dt>
            <dd>
              <details>
                <summary>Inspect source</summary>
                <p>{api.description}</p>
                <pre dir="ltr">{api.source}</pre>
              </details>
            </dd>
          </div>
        )}
      </dl>
      <div className="permission-controls">
        <button className="btn" type="button" ref={deny} onClick={() => decide(false)}>
          Deny
        </button>
        <button
          className="btn primary"
          type="button"
          onClick={(event) => {
            if (event.isTrusted) decide(true)
          }}
        >
          Allow once
        </button>
      </div>
    </dialog>,
    document.body,
  )
}
