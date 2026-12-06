import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { X } from 'lucide-react'
import './find-dialog.css'

type Props = {
  dialog: RefObject<HTMLDialogElement | null>
  label: string
  placeholder: string
  searchLabel: string
  closeLabel: string
  reset: () => void
  query: string
  setQuery: (query: string) => void
  chooseOnly?: () => void
  context?: ReactNode
  footer?: ReactNode
  panel?: ReactNode
  children: ReactNode
}

export function FindDialog({
  dialog,
  label,
  placeholder,
  searchLabel,
  closeLabel,
  reset,
  query,
  setQuery,
  chooseOnly,
  context,
  footer,
  panel,
  children,
}: Props) {
  const input = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    if (!panel && dialog.current?.open) input.current?.focus()
  }, [!!panel])
  return (
    <dialog
      ref={dialog}
      className="map-account-dialog"
      aria-label={label}
      onClose={() => {
        if (!dialog.current?.open) reset()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) dialog.current?.close()
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Escape') {
          e.preventDefault()
          dialog.current?.close()
        }
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          const nodes = [
            input.current,
            ...e.currentTarget.querySelectorAll<HTMLButtonElement>('.map-account-results button'),
          ]
          const index = nodes.findIndex((node) => node === e.target)
          if (index < 0) return
          const step = e.key === 'ArrowDown' ? 1 : -1
          nodes[(index + step + nodes.length) % nodes.length]?.focus()
          e.preventDefault()
        }
      }}
    >
      {panel ?? (
        <div>
          {context}
          <div className="map-account-query">
            <input
              ref={input}
              type="search"
              aria-label={searchLabel}
              placeholder={placeholder}
              autoComplete="off"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
                e.preventDefault()
                if (!e.repeat) chooseOnly?.()
              }}
            />
            <button type="button" aria-label={closeLabel} onClick={() => dialog.current?.close()}>
              <X size={16} />
            </button>
          </div>
          <div className="map-account-results">{children}</div>
          {footer}
        </div>
      )}
    </dialog>
  )
}
