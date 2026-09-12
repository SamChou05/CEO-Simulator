import type { FormEvent, ReactNode } from 'react'
import Markdown from 'react-markdown'
import { CircleAlert, LoaderCircle, X } from 'lucide-react'
import { usePanel } from './context'

export const submit = (handler: (fields: FormData) => void) => (e: FormEvent<HTMLFormElement>) => {
  e.preventDefault()
  handler(new FormData(e.currentTarget))
}

export const value = (fields: FormData, key: string) => String(fields.get(key) || '').trim()

export function Rich({ text }: { text: string }) {
  return (
    <div className="rd-md">
      <Markdown
        components={{
          a: ({ href, children }) =>
            href && /^https?:\/\//i.test(href) ? (
              <a href={href} rel="noreferrer" target="_blank">
                {children}
              </a>
            ) : (
              <code>{children}</code>
            ),
          img: ({ alt }) => <span>{alt || 'Image'}</span>,
        }}
      >
        {text}
      </Markdown>
    </div>
  )
}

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
  const { close } = usePanel()
  return (
    <div className="rd-head">
      <div className="rd-symbol">{icon}</div>
      <div className="rd-fill">
        <h2>{title}</h2>
        {detail && <div className="rd-muted rd-ellipsis">{detail}</div>}
      </div>
      {actions}
      <button className="rd-icon" type="button" aria-label="Close" title="Close" onClick={close}>
        <X size={18} />
      </button>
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
