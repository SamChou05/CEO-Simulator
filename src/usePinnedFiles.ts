import { useLayoutEffect, useRef, useState } from 'react'
import { unique } from './records'
import type { Panel, Project } from './types'

export type PanelFrame = Panel & {
  project: string
  frameId: string
  eventText?: string
  // A temporary dialog borrows a pinned view. Its owner and checkout
  // remain in the held list until the user explicitly undocks or closes it.
  peekFiles?: true
}
type Held = { frame: PanelFrame; cwd?: string; demo: boolean }

// Keep the entire keyed file view, including excerpt provenance and the
// checkout lifetime, intact when changing between the modal and side pane.
export function usePinnedFiles(projects: Project[], project?: Project) {
  const main = useRef<HTMLElement>(null)
  const pane = useRef<HTMLDivElement>(null)
  const [saved, setSaved] = useState<Held[]>([])
  const [space, resize] = useState(0)
  const held = saved.filter(({ frame, cwd, demo }) => {
    const owner = unique(projects, frame.project)
    return owner && owner.cwd === cwd && !!owner.demo === demo
  })
  useLayoutEffect(() => {
    if (held.length !== saved.length) setSaved(held)
  }, [held, saved])
  const active = held.find(({ frame }) => frame.project === project?.id)?.frame
  const ready = !!project
  useLayoutEffect(() => {
    const node = main.current
    if (!node) return
    const measure = () => {
      // The measured remainder already excludes the project tree and any
      // open chat. Do not duplicate their responsive width calculations.
      const panes = node.parentElement?.querySelectorAll<HTMLElement>(':scope > .files-docked')
      let width = node.clientWidth
      panes?.forEach((pane) => {
        width += pane.offsetWidth
      })
      resize(node.clientHeight >= 560 ? width : 0)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [ready])
  const max = Math.min(820, space - 355)
  const fits = max >= 310
  function hold(frame: PanelFrame, p: Project) {
    if (unique(projects, p.id) !== p || frame.project !== p.id) return
    setSaved((list) =>
      list.some((item) => item.frame.project === p.id)
        ? list
        : [...list, { frame, cwd: p.cwd, demo: !!p.demo }],
    )
  }
  function release(frame: PanelFrame) {
    setSaved((list) => list.filter((item) => item.frame.frameId !== frame.frameId))
  }
  return { main, pane, active, held, fits, max, hold, release }
}
