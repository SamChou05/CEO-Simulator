import { useLayoutEffect, useRef } from 'react'
import { impactedTasks } from '../attention/decisions.mjs'
import { uniqueById } from '../missions/missionChoices'
import type { Issue, Project, Snapshot } from '../types'
import { newIntentKey } from '../useIntentKey'
import { readAlerts, watchAlerts } from './settings'

type Route = (project: Project, issue: Issue) => void
type Entry = {
  project: Project
  issue: Issue
  notice?: Notification
  hidden: boolean
  cancelled?: boolean
  release?: () => void
}

const blockers = new Set([
  'approval',
  'permission',
  'input',
  'question',
  'overlap',
  'dependency',
  'budget',
  'exchange',
  'check',
  'decision change',
  'stop',
  'failed',
  'interrupted',
  'delivery',
])

function important({ project, issue }: Entry) {
  if (issue.kind !== 'review') return blockers.has(issue.kind)
  const task = project.tasks.find((t) => t.id === issue.task)
  if (issue.proposalId || issue.reviewChanges?.length || task?.planOnly || task?.proposal) return true
  return !!task && impactedTasks(project, [task.id]).length > 0
}

function allowed(entry: Entry, settings = readAlerts()) {
  return settings.enabled && settings.permission === 'granted' && (!settings.important || important(entry))
}

function dismiss(entry: Entry) {
  const notice = entry.notice
  if (!notice) return
  entry.notice = undefined
  try {
    notice.onclick = null
    notice.close()
  } catch {
    // Some browsers revoke access to an existing notice along with permission.
  }
}

// Without Web Locks, let concurrent tabs settle on one recent claim.
// Cache only opaque tags for a short window. The native tag still coalesces
// banners if storage is unavailable or two tabs race the final check.
async function fallback(tag: string, entry: Entry) {
  const key = 'relay:alerts:recent'
  type Claim = [string, string, number]
  function recent(): Claim[] {
    const list = JSON.parse(localStorage.getItem(key) || '[]')
    return Array.isArray(list) ? list.filter((item) => Array.isArray(item) && item[2] > Date.now()) : []
  }
  const claims = recent()
  if (claims.some(([id]) => id === tag)) return false
  const token = newIntentKey()
  localStorage.setItem(key, JSON.stringify([...claims.slice(-127), [tag, token, Date.now() + 60000]]))
  entry.release = () => {
    try {
      const saved = recent()
      if (saved.some(([, id]) => id === token))
        localStorage.setItem(key, JSON.stringify(saved.filter(([, id]) => id !== token)))
    } catch {
      // An expired claim is ignored.
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 25))
  return !recent().some(([id, owner]) => id === tag && owner !== token)
}

// Neither the project nor issue ID belongs in OS-visible metadata.
// A matching tag also replaces duplicate notices in browsers without Web Locks.
async function deliver(key: string, entry: Entry, current: () => Route | undefined) {
  try {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))
    const tag = 'relay:' + btoa(String.fromCharCode(...new Uint8Array(hash)))
    function show() {
      const settings = readAlerts()
      if (!current() || entry.cancelled || !allowed(entry, settings)) return
      const hidden = settings.hidden || entry.hidden
      const notice = hidden
        ? new Notification('Relay', { body: 'Open your Inbox to review a new request.', tag })
        : new Notification(entry.project.name + ' needs your input', { body: entry.issue.title, tag })
      entry.notice = notice
      entry.hidden = hidden
      notice.onclick = () => {
        const route = current()
        if (entry.notice !== notice) return
        dismiss(entry)
        if (!route || !allowed(entry)) return
        window.focus()
        route(entry.project, entry.issue)
      }
    }
    if (!current()) return
    if (!navigator.locks) {
      if (await fallback(tag, entry).catch(() => true)) show()
      return
    }
    // One tab owns this opening, even after its banner is clicked. Release
    // on resolution or unmount so a later hold with the same ID can alert.
    await navigator.locks.request(tag, { ifAvailable: true }, (lock) => {
      if (!lock) return
      show()
      if (entry.notice)
        return new Promise<void>((release) => {
          entry.release = release
        })
    })
  } catch {
    // The browser can expose Notification but refuse desktop delivery.
  }
}

export function useDesktopNotifications(snapshot: Snapshot | undefined, open: Route) {
  const active = useRef<Map<string, Entry> | undefined>(undefined)
  const route = useRef(open)
  useLayoutEffect(() => {
    route.current = open
  })
  useLayoutEffect(() => {
    const stop = watchAlerts(() => {
      const settings = readAlerts()
      for (const entry of active.current?.values() ?? []) {
        // Apply stricter choices to both visible and queued banners. Relaxing
        // a setting later must never replay an older request.
        if (!allowed(entry, settings)) entry.cancelled = true
        if (entry.cancelled || (settings.hidden && !entry.hidden)) dismiss(entry)
        if (settings.hidden) entry.hidden = true
      }
    })
    return () => {
      stop()
      for (const entry of active.current?.values() ?? []) {
        dismiss(entry)
        entry.release?.()
      }
      active.current = undefined
    }
  }, [])
  useLayoutEffect(() => {
    if (!snapshot) return
    const previous = active.current
    const next = new Map<string, Entry>()
    const settings = readAlerts()
    for (const project of uniqueById(snapshot.projects)) {
      if (project.demo) continue
      for (const issue of uniqueById(project.issues)) {
        if (issue.closed) continue
        const key = JSON.stringify([project.id, issue.id])
        const prior = previous?.get(key)
        const entry = prior ?? { project, issue, hidden: settings.hidden }
        entry.project = project
        entry.issue = issue
        if (entry.notice && !allowed(entry, settings)) dismiss(entry)
        next.set(key, entry)
        // Seed the first snapshot silently and remember muted requests too.
        if (previous && !prior && allowed(entry, settings))
          void deliver(key, entry, () => (active.current?.get(key) === entry ? route.current : undefined))
      }
    }
    active.current = next
    for (const [key, entry] of previous ?? []) {
      if (next.has(key)) continue
      dismiss(entry)
      entry.release?.()
    }
  }, [snapshot])
}
