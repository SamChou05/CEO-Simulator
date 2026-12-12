import { useLayoutEffect, useRef } from 'react'
import { impactedTasks, rankedDecisions } from '../attention/decisions.mjs'
import { uniqueById } from '../missions/missionChoices'
import type { Issue, Project, Snapshot } from '../types'
import { newIntentKey } from '../useIntentKey'
import { moment, noticeChannel } from './noticeChannel'
import { projectAlerts, readAlerts, watchAlerts } from './settings'

type Route = (project: Project, issue: Issue) => void
type Entry = {
  project: Project
  issue: Issue
  notice?: Notification
  hidden: boolean
  opened: number
  tag?: string
  quietReview?: boolean
  retired?: boolean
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

function allowed(entry: Entry, settings: ReturnType<typeof readAlerts>) {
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

function reconcile(
  entry: Entry,
  settings: ReturnType<typeof readAlerts>,
  eligible = allowed(entry, settings),
) {
  if (!settings.enabled || settings.permission !== 'granted' || !settings.important) entry.quietReview = false
  if (!eligible) entry.cancelled = true
  if (entry.cancelled || (settings.hidden && !entry.hidden)) dismiss(entry)
  if (settings.hidden) entry.hidden = true
}

function retire(entry: Entry) {
  entry.retired = true
  entry.cancelled = true
  dismiss(entry)
  entry.release?.()
  entry.release = undefined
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
  return recent().some(([id, owner]) => id === tag && owner === token)
}

// Neither the project nor issue ID belongs in OS-visible metadata.
// A matching tag also replaces duplicate notices in browsers without Web Locks.
async function noticeTag(key: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))
  return 'relay:' + btoa(String.fromCharCode(...new Uint8Array(hash)))
}

async function deliver(
  tag: string,
  entry: Entry,
  channel: ReturnType<typeof noticeChannel>,
  current: () => Route | undefined,
) {
  try {
    entry.tag = tag
    function show() {
      const settings = projectAlerts(entry.project.id)
      if (!current() || entry.cancelled || !allowed(entry, settings) || channel.skip(tag, entry.opened))
        return
      const hidden = settings.hidden || entry.hidden
      const notice = hidden
        ? new Notification('Relay', { body: 'Open your Inbox to review a new request.', tag })
        : new Notification(entry.project.name + ' needs your input', { body: entry.issue.title, tag })
      entry.notice = notice
      entry.hidden = hidden
      channel.publish(tag, 'shown')
      notice.onclick = () => {
        const route = current()
        reconcile(entry, projectAlerts(entry.project.id))
        if (entry.notice !== notice) return
        dismiss(entry)
        if (!route) return
        window.focus()
        route(entry.project, entry.issue)
      }
    }
    if (!current()) return
    // One tab owns this opening, even after its banner is clicked. Only
    // fall back for a refused lock API, never after a delivery attempt.
    if (navigator.locks) {
      let entered = false
      try {
        await navigator.locks.request(tag, { ifAvailable: true }, (lock) => {
          entered = true
          if (!lock) return
          show()
          if (entry.notice)
            return new Promise<void>((release) => {
              entry.release = release
            })
        })
        return
      } catch {
        if (entered) return
      }
    }
    if (await fallback(tag, entry).catch(() => true)) show()
  } catch {
    // The browser can expose Notification but refuse desktop delivery.
  }
}

export function useDesktopNotifications(snapshot: Snapshot | undefined, open: Route) {
  const active = useRef<Map<string, Entry> | undefined>(undefined)
  const route = useRef(open)
  const channel = useRef<ReturnType<typeof noticeChannel> | undefined>(undefined)
  useLayoutEffect(() => {
    route.current = open
  })
  useLayoutEffect(() => {
    channel.current = noticeChannel((tag, through) => {
      for (const entry of active.current?.values() ?? []) {
        if (entry.tag === tag && (through === undefined || entry.opened <= through)) retire(entry)
      }
    })
    const stop = watchAlerts(({ project, restriction }) => {
      const defaults = { ...readAlerts(), ...restriction }
      for (const entry of active.current?.values() ?? []) {
        // Apply stricter choices to both visible and queued banners. Relaxing
        // a setting later must never replay an older request.
        if (project === undefined || entry.project.id === project)
          reconcile(entry, projectAlerts(entry.project.id, defaults))
      }
    })
    return () => {
      stop()
      channel.current?.stop()
      channel.current = undefined
      for (const entry of active.current?.values() ?? []) retire(entry)
      active.current = undefined
    }
  }, [])
  useLayoutEffect(() => {
    const sync = channel.current
    if (!snapshot || !sync) return
    const previous = active.current
    const next = new Map<string, Entry>()
    const defaults = readAlerts()
    const projects = uniqueById(snapshot.projects).filter((p) => !p.demo)
    const queued: [string, Entry][] = []
    const resolved = new Set<string>()
    for (const project of projects) {
      let settings: ReturnType<typeof projectAlerts> | undefined
      for (const issue of uniqueById(project.issues)) {
        const key = JSON.stringify([project.id, issue.id])
        if (issue.closed) {
          if (previous?.has(key)) resolved.add(key)
          continue
        }
        settings ??= projectAlerts(project.id, defaults)
        const prior = previous?.get(key)
        const candidate: Entry = { project, issue, hidden: settings.hidden, opened: moment() }
        // A routine result can acquire a dependent or a changed decision
        // without a new issue ID. Promote once, never on a preference toggle.
        const eligible = allowed(candidate, settings)
        const promoted = prior?.quietReview && !prior.retired && settings.important && eligible
        if (prior && !promoted) {
          prior.project = project
          prior.issue = issue
          reconcile(prior, settings, eligible)
          next.set(key, prior)
          continue
        }
        next.set(key, candidate)
        candidate.quietReview =
          issue.kind === 'review' &&
          settings.enabled &&
          settings.permission === 'granted' &&
          settings.important &&
          !eligible
        if (previous && eligible) queued.push([key, candidate])
      }
    }
    active.current = next
    // Only simultaneous new alerts need ranking. Hashing may finish out of
    // order, but submit claims in Inbox order and keep one route per issue.
    if (queued.length > 1) {
      const rank = new Map(rankedDecisions(projects).map(({ issue }, i) => [issue, i]))
      queued.sort(([, a], [, b]) => rank.get(a.issue)! - rank.get(b.issue)!)
    }
    if (queued.length) {
      void Promise.all(queued.map(([key]) => noticeTag(key).catch(() => ''))).then((tags) => {
        queued.forEach(([key, entry], i) => {
          if (!tags[i] || entry.retired) return
          void deliver(tags[i], entry, sync, () =>
            active.current?.get(key) === entry ? route.current : undefined,
          )
        })
      })
    }
    for (const [key, entry] of previous ?? []) {
      if (next.has(key) || entry.retired) continue
      retire(entry)
      const at = moment()
      const state = resolved.has(key) ? 'resolved' : 'removed'
      if (entry.tag) sync.publish(entry.tag, state, at)
      else if (defaults.enabled)
        void noticeTag(key)
          .then((tag) => sync.publish(tag, state, at))
          .catch(() => {})
    }
  }, [snapshot])
}
