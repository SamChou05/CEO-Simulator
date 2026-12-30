import { useCallback, useSyncExternalStore } from 'react'
import type { Layout, Message, Tab } from './model'

const channelName = 'relay:pane-chat'
const keyFor = (space: string, tab: Tab) => channelName + JSON.stringify([space, tab.id, tab.threadId])
type Job = {
  controller: AbortController
  submitted: Message[]
  edited: boolean
  state: 'starting' | 'waiting' | 'drafting'
}
const jobs = new Map<string, Job>()
type Reload = () => Promise<void>
const listeners = new Map<() => void, { key: string; reload?: Reload }>()
const syncing = new Map<string, Promise<void>>()
let remote = new Set<string>()
let channel: BroadcastChannel | undefined
let generation = 0
let timer: number | undefined

function publish() {
  listeners.forEach((_, listener) => listener())
}

// A popout can close after committing a draft but before broadcasting it.
// Refresh each affected session once and keep its released chats locked until
// their drafts have been reconciled with any pending edits in this window.
function refreshReleased(previous: Set<string>) {
  const sessions = new Map<Reload, Set<string>>()
  for (const { key, reload } of listeners.values()) {
    if (!reload || !previous.has(key) || remote.has(key)) continue
    if (!sessions.has(reload)) sessions.set(reload, new Set())
    sessions.get(reload)!.add(key)
  }
  for (const [reload, keys] of sessions) {
    const read = reload()
    for (const key of keys) syncing.set(key, read)
    const finish = () => {
      // Do not unlock a later read if another sender has already exited.
      for (const key of keys) if (syncing.get(key) === read) syncing.delete(key)
      publish()
    }
    void read.then(finish, finish)
  }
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
    const previous = remote
    remote = new Set()
    for (const { name } of held ?? []) {
      if (name?.startsWith(channelName) && !jobs.has(name)) remote.add(name)
    }
    refreshReleased(previous)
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

function subscribe(listener: () => void, key: string, reload?: Reload) {
  listeners.set(listener, { key, reload })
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
    syncing.clear()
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

export function useChatJob(space: string, tab: Tab, reload?: Reload) {
  const key = keyFor(space, tab)
  const phase = useSyncExternalStore(
    useCallback((listener: () => void) => subscribe(listener, key, reload), [key, reload]),
    () => jobs.get(key)?.state ?? (remote.has(key) || syncing.has(key) ? 'remote' : undefined),
  )

  async function run(submitted: Message[], request: (job: Job) => Promise<void>) {
    if (jobs.has(key) || syncing.has(key)) return
    if (!navigator.locks)
      throw new Error(
        'Relay can’t check whether another window is sending. Reopen this chat in the desktop app.',
      )
    const job: Job = { controller: new AbortController(), submitted, edited: false, state: 'starting' }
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
      const starting = job.state === 'starting'
      job.edited = true
      job.state = 'drafting'
      publish()
      if (starting) return job.submitted
    },
  }
}
