import { useSyncExternalStore } from 'react'
import type { Layout, Tab } from './model'

const channelName = 'relay:pane-chat'
const keyFor = (space: string, tab: Tab) => channelName + JSON.stringify([space, tab.id, tab.threadId])
type Job = {
  controller: AbortController
  edited: boolean
  state: 'starting' | 'waiting' | 'drafting'
}
const jobs = new Map<string, Job>()
const listeners = new Set<() => void>()
let remote = new Set<string>()
let channel: BroadcastChannel | undefined
let generation = 0
let timer: number | undefined

function publish() {
  listeners.forEach((listener) => listener())
}

// One observer per window, including workspaces with many hidden chats.
// A notification never carries a prompt, reply or account. Recheck held
// locks while another window is busy in case it exits without notifying us.
async function checkLocks() {
  if (!listeners.size || !navigator.locks) return
  const ticket = ++generation
  try {
    const { held } = await navigator.locks.query()
    if (ticket !== generation) return
    remote = new Set()
    for (const { name } of held ?? []) {
      if (name?.startsWith(channelName) && !jobs.has(name)) remote.add(name)
    }
    publish()
  } finally {
    if (ticket === generation && remote.size) {
      window.clearTimeout(timer)
      timer = window.setTimeout(refresh, 2000)
    }
  }
}

function refresh() {
  void checkLocks().catch(() => {
    // The exclusive request below still prevents concurrent submissions.
  })
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  if (listeners.size === 1) {
    try {
      channel = new BroadcastChannel(channelName)
      channel.onmessage = refresh
    } catch {}
    window.addEventListener('focus', refresh)
    refresh()
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size) return
    generation++
    channel?.close()
    channel = undefined
    window.clearTimeout(timer)
    window.removeEventListener('focus', refresh)
    remote.clear()
  }
}

function announce() {
  try {
    const sender = channel ?? new BroadcastChannel(channelName)
    sender.postMessage(null)
    if (!channel) sender.close()
  } catch {}
}

// Hidden tabs retain their requests. A parked tab keeps its unanswered prompt.
export function cancelParkedChats(layout: Layout) {
  for (const project of layout.projects)
    for (const tab of project.parked)
      if (tab.kind === 'chat') jobs.get(keyFor(layout.space, tab))?.controller.abort()
}

export function useChatJob(space: string, tab: Tab) {
  const key = keyFor(space, tab)
  const phase = useSyncExternalStore(
    subscribe,
    () => jobs.get(key)?.state ?? (remote.has(key) ? 'remote' : undefined),
  )

  async function run(request: (job: Job) => Promise<void>) {
    if (jobs.has(key)) return
    if (!navigator.locks)
      throw new Error(
        'Relay can’t check whether another window is sending. Reopen this chat in the desktop app.',
      )
    const job: Job = { controller: new AbortController(), edited: false, state: 'starting' }
    jobs.set(key, job)
    publish()
    try {
      await navigator.locks.request(key, { ifAvailable: true }, async (lock) => {
        if (!lock) {
          remote.add(key)
          return
        }
        announce()
        if (!job.controller.signal.aborted) await request(job)
      })
    } catch (error) {
      if (!job.controller.signal.aborted) throw error
    } finally {
      jobs.delete(key)
      publish()
      refresh()
      announce()
    }
  }
  return {
    phase: phase === 'remote' ? undefined : phase,
    remote: phase === 'remote',
    run,
    cancel: () => jobs.get(key)?.controller.abort(),
    waiting() {
      const job = jobs.get(key)
      if (!job || job.edited) return
      job.state = 'waiting'
      publish()
    },
    edit() {
      const job = jobs.get(key)
      if (!job) return
      job.edited = true
      job.state = 'drafting'
      publish()
    },
  }
}
