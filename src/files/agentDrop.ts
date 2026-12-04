import type { DragEvent } from 'react'
import { draftOwner } from '../taskDraftScope'
import type { Project } from '../types'

export type DropTarget = { id: string; identity: string; card: HTMLElement }
export type DropScope = { project: Project; cwd?: string }
type Drag = {
  token: string
  source: HTMLButtonElement
  project: string
  eligible: Map<string, string>
  receive: (target: DropTarget) => void
  over?: HTMLElement
}

// Only a random, single-use handle leaves the page. The actual selection
// stays in this Files instance and never appears in text/plain or a URL.
const mime = 'application/x-relay-file-selection'
let active: Drag | undefined

function identity(p: Project, id: string) {
  const owner = draftOwner(p, id)
  const worker = p.workers.find((w) => w.id === id)
  if (
    !owner ||
    !worker ||
    worker.provider === 'claude' ||
    worker.threadAccountMismatch ||
    p.storageHold ||
    p.activityStale
  )
    return
  return JSON.stringify([owner, !!p.demo, worker.provider, worker.profileRevision])
}

function visible(el: HTMLElement) {
  return (
    el.isConnected && !!el.getClientRects().length && !el.closest('[inert], [hidden], [aria-hidden="true"]')
  )
}

export function currentDrop({ project, cwd }: DropScope, target: DropTarget) {
  const worker = project.workers.find((w) => w.id === target.id)
  return (
    !!worker &&
    (worker.cwd || project.cwd) === cwd &&
    target.identity === identity(project, target.id) &&
    visible(target.card)
  )
}

export function endDrag(source: HTMLButtonElement) {
  if (active?.source !== source) return
  if (active.over) delete active.over.dataset.fileDrop
  active = undefined
}

export function beginDrag(
  event: DragEvent<HTMLButtonElement>,
  { project, cwd }: DropScope,
  receive: Drag['receive'],
) {
  if (active) endDrag(active.source)
  const eligible = new Map<string, string>()
  for (const w of project.workers) {
    if ((w.cwd || project.cwd) !== cwd) continue
    const key = identity(project, w.id)
    if (key) eligible.set(w.id, key)
  }
  const token = crypto.randomUUID()
  event.dataTransfer.clearData()
  event.dataTransfer.setData(mime, token)
  event.dataTransfer.effectAllowed = 'copy'
  active = { token, eligible, source: event.currentTarget, project: project.id, receive }
}

export function fileDrop(p: Project, id: string) {
  function target(event: DragEvent<HTMLDivElement>) {
    if (
      !active ||
      active.project !== p.id ||
      !event.dataTransfer.types.includes(mime) ||
      !visible(active.source) ||
      !visible(event.currentTarget)
    )
      return
    const key = active.eligible.get(id)
    return { drag: active, key: key && key === identity(p, id) ? key : undefined }
  }
  return {
    onDragOver(event: DragEvent<HTMLDivElement>) {
      const match = target(event)
      if (!match) return
      const { drag, key } = match
      if (drag.over && drag.over !== event.currentTarget) delete drag.over.dataset.fileDrop
      drag.over = event.currentTarget
      drag.over.dataset.fileDrop = key ? 'Draft task' : 'Unavailable for this checkout'
      event.dataTransfer.dropEffect = key ? 'copy' : 'none'
      event.preventDefault()
    },
    onDragLeave(event: DragEvent<HTMLDivElement>) {
      if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
      delete event.currentTarget.dataset.fileDrop
    },
    onDrop(event: DragEvent<HTMLDivElement>) {
      const match = target(event)
      if (!match) return
      event.preventDefault()
      const { drag, key } = match
      endDrag(drag.source)
      if (key && event.dataTransfer.getData(mime) === drag.token)
        drag.receive({ id, identity: key, card: event.currentTarget })
    },
  }
}
