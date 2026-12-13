import { createContext, useContext, useId, type FormEvent, type ReactNode } from 'react'
import { CircleAlert, LoaderCircle, X } from 'lucide-react'
import { usePanel } from './context'

// Keep the Markdown renderer out of forms that only need common panel controls.
export { Rich } from './Rich'

export const submit = (handler: (fields: FormData) => void) => (e: FormEvent<HTMLFormElement>) => {
  e.preventDefault()
  handler(new FormData(e.currentTarget))
}

export const value = (fields: FormData, key: string) => String(fields.get(key) || '').trim()

// The message composer preserves inactive editors in React Activity.
// Only the visible editor has an attached heading ref.
function labelComposer(heading: HTMLHeadingElement | null) {
  const modal = heading?.closest('[role="dialog"]')
  if (!modal || !heading) return
  modal.setAttribute('aria-labelledby', heading.id)
  return () => {
    if (modal.getAttribute('aria-labelledby') === heading.id) modal.removeAttribute('aria-labelledby')
  }
}

export const SplitChatAction = createContext<ReactNode>(null)

export function Head({
  icon,
  title,
  detail,
  actions,
}: {
  icon: ReactNode
  title: ReactNode
  detail?: ReactNode
  actions?: ReactNode
}) {
  const { close, splitPane, panel } = usePanel()
  const splitAction = useContext(SplitChatAction)
  const id = useId()
  const compose = panel?.kind === 'message' && !panel.id
  return (
    <div className="rd-head">
      <div className="rd-symbol">{icon}</div>
      <div className="rd-fill">
        <h2 id={compose ? id : undefined} ref={compose ? labelComposer : undefined}>
          {title}
        </h2>
        {detail && <div className="rd-muted rd-ellipsis">{detail}</div>}
      </div>
      {actions}
      {splitPane && panel.kind === 'thread' && splitAction}
      {!splitPane && (
        <button className="rd-icon" type="button" aria-label="Close" title="Close" onClick={close}>
          <X size={18} />
        </button>
      )}
    </div>
  )
}

export function Footer({
  label,
  icon,
  children,
  disabled = false,
}: {
  label: string
  icon?: ReactNode
  children?: ReactNode
  disabled?: boolean
}) {
  const { close, busy, panel, parentPanel, retire } = usePanel()
  // The Git frame owns both the review board and the in-memory draft.
  const backToReview =
    panel.kind === 'task' && !panel.id && panel.evidenceKind === 'review' && parentPanel?.kind === 'git'
      ? retire
      : undefined
  return (
    <div className="rd-foot">
      {children}
      <span className="rd-fill" />
      <button type="button" className="rd-btn" onClick={backToReview ?? close}>
        {backToReview ? 'Back to review' : 'Cancel'}
      </button>
      <button type="submit" className="rd-primary" disabled={busy || disabled}>
        {busy ? <LoaderCircle className="rd-spin" size={15} /> : icon}
        {label}
      </button>
    </div>
  )
}

export function Block({ label, text }: { label: string; text: string }) {
  return (
    <div className="rd-stack rd-tight">
      <div className="rd-name">{label}</div>
      <div className="rd-copy">{text}</div>
    </div>
  )
}

export function Missing() {
  const { panel } = usePanel()
  const cleared = panel.kind === 'issue' && panel.id?.startsWith('effort:')
  return (
    <>
      <Head
        icon={<CircleAlert size={18} />}
        title={cleared ? 'Reasoning hold no longer listed' : 'Item unavailable'}
      />
      <div className="rd-body">
        {cleared
          ? 'Check the current queue for the latest status. No answer is needed here.'
          : 'This item is no longer part of the project.'}
      </div>
    </>
  )
}
