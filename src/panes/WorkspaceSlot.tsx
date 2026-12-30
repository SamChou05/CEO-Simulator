import { useEffectEvent, useLayoutEffect, useRef, type ReactNode } from 'react'
import './slot.css'

type Props = {
  enabled: boolean
  children: ReactNode
  onWidth: (width: number) => void
}

// Only the placeholder moves through the split tree. Reparenting a live workspace
// would blur editors and cause browsers to reload embedded previews.
export default function WorkspaceSlot({ enabled, children, onWidth }: Props) {
  const root = useRef<HTMLDivElement>(null)
  const resume = useRef<HTMLElement | null>(null)
  const report = useEffectEvent(onWidth)

  useLayoutEffect(() => {
    const host = root.current!
    let lastWidth = 0
    function show(width: number) {
      host.hidden = host.inert = false
      const target = resume.current
      resume.current = null
      if (target && host.contains(target) && document.activeElement === document.body) {
        target.focus({ preventScroll: true })
      }
      if (lastWidth !== width) {
        lastWidth = width
        report(width)
      }
    }

    if (!enabled) {
      const resize = () => show(window.innerWidth)
      resize()
      window.addEventListener('resize', resize)
      return () => window.removeEventListener('resize', resize)
    }

    let slot: HTMLElement | null = null
    const observer = new ResizeObserver(place)
    function place() {
      const next = document.querySelector<HTMLElement>('div[data-workspace-slot]')
      if (next !== slot) {
        observer.disconnect()
        slot = next
        if (slot) observer.observe(slot)
      }
      const box = slot?.getBoundingClientRect()
      if (!slot || !box?.width || !box.height || getComputedStyle(slot).visibility === 'hidden') {
        const active = document.activeElement
        if (active instanceof HTMLElement && host.contains(active)) resume.current = active
        host.hidden = host.inert = true
        return
      }
      host.style.left = box.left + 'px'
      host.style.top = box.top + 'px'
      host.style.width = box.width + 'px'
      host.style.height = box.height + 'px'
      host.toggleAttribute('data-overlay-nav', box.width < 1010)
      host.toggleAttribute('data-narrow', box.width <= 920)
      show(Math.max(1, Math.floor(box.width)))
    }

    // A tab switch can replace the placeholder, or move it without changing size.
    const changes = new MutationObserver((records) => {
      if (records.some(({ target }) => !host.contains(target))) place()
    })
    changes.observe(document.body, {
      subtree: true,
      childList: true,
      attributeFilter: ['hidden', 'style', 'class', 'data-workspace-slot', 'data-sidebar-collapsed'],
    })
    function scroll(event: Event) {
      if (!(event.target instanceof Node) || !host.contains(event.target)) place()
    }
    function focus() {
      resume.current = null
    }
    window.addEventListener('scroll', scroll, true)
    window.addEventListener('resize', place)
    document.addEventListener('focusin', focus)
    place()
    return () => {
      observer.disconnect()
      changes.disconnect()
      window.removeEventListener('scroll', scroll, true)
      window.removeEventListener('resize', place)
      document.removeEventListener('focusin', focus)
      host.removeAttribute('style')
      host.removeAttribute('data-overlay-nav')
      host.removeAttribute('data-narrow')
    }
  }, [enabled])

  return (
    <div ref={root} data-workspace-host="" data-slotted={enabled || undefined}>
      {children}
    </div>
  )
}
