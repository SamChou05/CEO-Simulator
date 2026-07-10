// Sticky footers grow with warnings, text zoom and the expanded preview.
// Leave the space they actually use clear when the browser scrolls to focus.
export function measureFooter(footer: HTMLDivElement | null) {
  const panel = footer?.closest<HTMLElement>('.missions')
  if (!panel || !footer) return
  const measure = () => panel.style.setProperty('--ms-footer-height', footer.offsetHeight + 'px')
  // Chromium can scroll just the caret into view and leave the bottom of
  // the focused field underneath the footer. Reveal it without moving focus.
  const reveal = ({ target }: FocusEvent) => {
    if (
      !(target instanceof HTMLElement) ||
      footer.contains(target) ||
      panel.scrollHeight <= panel.clientHeight
    )
      return
    const box = target.getBoundingClientRect()
    const covered = box.bottom - footer.getBoundingClientRect().top + 5
    const room = box.top - panel.getBoundingClientRect().top - 3
    if (covered > 0 && room > 0) panel.scrollTop += Math.ceil(Math.min(covered, room))
  }
  const observer = new ResizeObserver(measure)
  measure()
  observer.observe(footer)
  panel.addEventListener('focusin', reveal)
  return () => {
    observer.disconnect()
    panel.removeEventListener('focusin', reveal)
    panel.style.removeProperty('--ms-footer-height')
  }
}
