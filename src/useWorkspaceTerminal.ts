import { useLayoutEffect, useState, type KeyboardEvent } from 'react'
import { canDockTerminal, useTerminalDock } from './terminal/terminalDock'
import { unique } from './records'
import type { Project } from './types'

// A dock is an open view of a specific project checkout. No shell ID,
// command, or automatic launch belongs to a layout or this view state.
type View = { project: string; cwd?: string; worker: string; path: string; id: string }
function checkoutPath(project: Project, worker: string) {
  if (!worker) return project.cwd
  const owner = unique(project.workers, worker)
  if (owner && !owner.archived) return owner.cwd || project.cwd
}
export function useWorkspaceTerminal(projects: Project[], p: Project | undefined, width: number) {
  const prefs = useTerminalDock()
  const [height, setHeight] = useState(window.innerHeight)
  const [view, setView] = useState<View>()
  const fits = canDockTerminal(width, height)
  const valid =
    !!view &&
    !!p &&
    !p.demo &&
    view.project === p.id &&
    view.cwd === p.cwd &&
    unique(projects, p.id) === p &&
    checkoutPath(p, view.worker) === view.path
  useLayoutEffect(() => {
    const resize = () => setHeight(window.innerHeight)
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  useLayoutEffect(() => {
    if (view && !valid) setView(undefined)
  }, [valid, view])
  const close = () => setView(undefined)
  function dock(project: Project, worker = '') {
    if (!fits || project.demo || unique(projects, project.id) !== project) return false
    const path = checkoutPath(project, worker)
    if (!path) return false
    setView({ id: crypto.randomUUID(), project: project.id, cwd: project.cwd, worker, path })
    return true
  }
  function checkout(worker: string) {
    const path = p && checkoutPath(p, worker)
    setView((current) =>
      current && current.id === view?.id && current.worker !== worker
        ? path
          ? { ...current, worker, path }
          : undefined
        : current,
    )
  }
  function onKeyDownCapture(event: KeyboardEvent) {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing || !(event.target instanceof Element)) return
    const panel = event.target.closest('.terminal-dock')
    if (!panel || event.target.closest('.term-divider[data-dragging="true"]')) return
    if (event.target.closest('.term-host')) {
      if (!event.shiftKey) return
      panel.querySelector<HTMLButtonElement>('[aria-label="Close terminal"]')?.focus()
    } else {
      if (event.target.closest('input, select, textarea, [contenteditable]')) return
      close()
    }
    event.preventDefault()
    event.stopPropagation()
  }
  return { prefs, fits, view: valid ? view : undefined, close, dock, checkout, onKeyDownCapture }
}
