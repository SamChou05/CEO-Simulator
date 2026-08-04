import { useEffect, useMemo, useState } from 'react'
import { readTemplates } from './plan'
import { resolveScheduleSource, type ScheduleSource, type ScheduleSourceRef } from './scheduleSource'
import { useMissionText } from './useMissionText'

export function useScheduledTemplates(project: string) {
  const key = 'relay:missions:templates:' + project
  const { text, temporary } = useMissionText(key)
  const templates = useMemo(() => readTemplates(text), [text])
  // A temporary fallback still supports normal planning, but it cannot
  // supply a durable workflow for a future review.
  function current() {
    if (temporary) return false
    try {
      return (localStorage.getItem(key) ?? '') === text
    } catch {
      return false
    }
  }
  return { project, text, templates, current, available: current() }
}

export type Library = ReturnType<typeof useScheduledTemplates>
// An ID alone is an explicit new selection. Stored rows always need their
// pinned fingerprint, even if a snapshot is malformed.
export function useScheduleLink(library: Library, ref?: ScheduleSourceRef | string) {
  const id = typeof ref === 'string' ? ref : ref?.templateId
  const fingerprint = typeof ref === 'string' ? undefined : ref?.fingerprint || ''
  const { project, text, available } = library
  const [verified, setVerified] = useState<{
    project: string
    text: string
    id: string
    fingerprint?: string
    result: ScheduleSource
  }>()
  useEffect(() => {
    if (!available || !id) return
    let ignore = false
    resolveScheduleSource(project, text, id, fingerprint).then((result) => {
      if (!ignore) setVerified({ project, text, id, fingerprint, result })
    })
    return () => {
      ignore = true
    }
  }, [project, text, id, fingerprint, available])
  if (!available) return { status: 'unavailable' } as const
  if (ref && !id) return { status: 'invalid' } as const
  if (
    verified &&
    verified.project === project &&
    verified.text === text &&
    verified.id === id &&
    verified.fingerprint === fingerprint
  )
    return verified.result
}

export function workflowIssue(source?: ScheduleSource) {
  switch (source?.status) {
    case 'missing':
      return 'Workflow missing in this browser'
    case 'changed':
      return 'Workflow changed in this browser'
    case 'duplicate':
      return 'Duplicate workflow IDs'
    case 'unavailable':
      return 'Workflow verification unavailable'
    case 'invalid':
      return 'Invalid workflow'
    case 'ready':
      return ''
    default:
      return 'Checking local workflow…'
  }
}
