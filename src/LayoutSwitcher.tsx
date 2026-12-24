import { useLayoutEffect, useRef, useState } from 'react'
import { Armchair, List, PanelsTopLeft, Settings2, Workflow, X } from 'lucide-react'
import { layerName } from './office/mapVisit'
import { titles } from './Work'
import { layoutButtonKey } from './workspaceLayoutKeys'
import { useLayoutLibrary, type Layout } from './workspaceLayoutsStore'
import './layout-switcher.css'

type Props = {
  mapKey: () => string
  restore: (layout: Layout) => void
  manage: () => void
  notify: (message: string) => void
}

export function LayoutSwitcher({ mapKey, restore, manage, notify }: Props) {
  const { layouts, isCurrent, temporary } = useLayoutLibrary()
  const trigger = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDialogElement>(null)
  const fallback = useRef<HTMLButtonElement | null>(null)
  const [menu, show] = useState<{ rows: Layout[]; scope: string }>()
  const scopeKey = menu && mapKey()
  function dismiss() {
    popup.current?.close()
    show(undefined)
  }
  function changed() {
    fallback.current = trigger.current?.closest('header')?.querySelector('.tools-entry') ?? null
    dismiss()
    notify('Layouts or Map scope changed. Check the latest options before switching.')
  }
  useLayoutEffect(() => {
    if (!menu && fallback.current) {
      // Removing the last layout also removes the dialog's return button.
      if (!layouts?.length && document.activeElement === document.body) fallback.current.focus()
      fallback.current = null
    }
    const dialog = popup.current
    const button = trigger.current
    if (!menu || !dialog || !button) return
    if (menu.rows !== layouts || menu.scope !== scopeKey) return changed()
    const position = () => {
      const rect = button.getBoundingClientRect()
      const centered = rect.left + (rect.width - dialog.offsetWidth) / 2
      const left = Math.max(8, Math.min(window.innerWidth - dialog.offsetWidth - 8, centered))
      const top = Math.min(rect.bottom + 6, Math.max(8, window.innerHeight - 156))
      dialog.style.left = left + 'px'
      dialog.style.setProperty('--layout-top', top + 'px')
    }
    // Set the native dialog's return point even in browsers where tapping a
    // button doesn't focus it. Escape must leave any docked chat open.
    button.focus({ preventScroll: true })
    dialog.showModal()
    position()
    dialog.querySelector<HTMLButtonElement>('.layout-option:enabled, .layout-manage')?.focus()
    const observer = new ResizeObserver(position)
    observer.observe(button.parentElement ?? button)
    window.addEventListener('resize', position)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', position)
    }
  }, [menu, layouts, scopeKey])
  if (!layouts?.length && !menu) return null
  return (
    <>
      <button
        type="button"
        ref={trigger}
        className="icon-btn layout-trigger"
        aria-label="Switch layouts"
        title="Switch layouts"
        aria-haspopup="dialog"
        aria-expanded={!!menu}
        onKeyDown={layoutButtonKey}
        onClick={() => layouts?.length && show({ rows: layouts, scope: mapKey() })}
      >
        <PanelsTopLeft size={16} aria-hidden />
        <span>Layouts</span>
      </button>
      {menu && (
        <dialog
          ref={popup}
          className="layout-switcher"
          aria-label="Saved layouts"
          onCancel={(event) => {
            // Native close is queued. It can arrive after the user has
            // already reopened this picker with the keyboard.
            event.preventDefault()
            dismiss()
          }}
          onClick={(event) => {
            if (event.target === event.currentTarget) dismiss()
          }}
          onKeyDown={(event) => {
            event.stopPropagation()
            layoutButtonKey(event)
            if (event.nativeEvent.isComposing) return
            if (event.repeat && event.key === ' ') event.preventDefault()
            if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
            event.preventDefault()
            const items = Array.from(
              event.currentTarget.querySelectorAll<HTMLButtonElement>(
                '.layout-option:enabled, .layout-manage',
              ),
            )
            const i = items.findIndex((item) => item === document.activeElement)
            const back = event.key === 'ArrowUp'
            const next = back ? (i <= 0 ? items.length - 1 : i - 1) : (i + 1) % items.length
            items[event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : next]?.focus()
          }}
        >
          <div>
            <div className="layout-switch-title">
              <strong>Saved layouts</strong>
              {temporary && <small>This tab only</small>}
              <button type="button" className="icon-btn" aria-label="Close layouts" onClick={dismiss}>
                <X size={15} aria-hidden />
              </button>
            </div>
            <div className="layout-options">
              {menu.rows.map((layout) => {
                const { page, map, name } = layout
                const Icon =
                  page === 'office'
                    ? Armchair
                    : page === 'map'
                      ? Workflow
                      : page === 'list'
                        ? List
                        : PanelsTopLeft
                const other = map && map.key !== menu.scope
                const locked = !!(other && map.view?.group)
                const detail = [
                  titles[page],
                  map?.view && (!other || locked) && layerName(map.view),
                  layout.focusMode && 'Focus mode',
                ]
                  .filter(Boolean)
                  .join(' · ')
                const scope = locked ? 'Open the original project and mission filter.' : ''
                return (
                  <button
                    key={layout.id}
                    type="button"
                    className="layout-option"
                    disabled={locked}
                    aria-label={'Restore layout ' + name}
                    aria-description={detail + (scope && '. ' + scope)}
                    onClick={() => {
                      if (!isCurrent()) return changed()
                      dismiss()
                      restore(layout)
                    }}
                  >
                    <Icon size={16} aria-hidden />
                    <span>
                      <bdi>{name}</bdi>
                      <small>{detail}</small>
                      {scope && <small>{scope}</small>}
                    </span>
                  </button>
                )
              })}
            </div>
            <button
              type="button"
              className="layout-manage"
              onClick={() => {
                dismiss()
                manage()
              }}
            >
              <Settings2 size={15} aria-hidden />
              Manage layouts
            </button>
          </div>
        </dialog>
      )}
    </>
  )
}
