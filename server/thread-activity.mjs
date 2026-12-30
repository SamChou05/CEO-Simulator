import { check } from './validation.mjs'

const busy = 'This thread is busy in another session. Wait for that turn to finish, then try again.'

// A separate app-server can retain its writer lock even between turns.
// Keep that refusal distinct from a busy turn on this connection.
export async function resumeThread(client, threadId, config) {
  try {
    return await client.rpc('thread/resume', { ...config, threadId, excludeTurns: true })
  } catch (error) {
    if (!/already has an active writer/i.test(error.message)) throw error
    throw new Error(
      'This thread already has an active writer. After its work finishes, close the other Codex session and try again.',
    )
  }
}

// Codex can interpret turn/start as steering an existing turn. Track activity
// even before a thread has a local owner or Relay has a confirmed turn ID.
// These are connection-local observations, never Relay runs or billing events.
export class ThreadActivity {
  #active = new Map()
  #tiers = new Map()

  // Connection-local display information. Never send a service tier, guess
  // one from response times, or add it to the immutable dispatch settings.
  reportTier(id, settings) {
    const { model, serviceTier } = settings ?? {}
    if (
      typeof model === 'string' &&
      model &&
      ['fast', 'priority', 'ultrafast', 'standard', 'flex'].includes(serviceTier)
    )
      this.#tiers.set(id, { model, speed: serviceTier === 'priority' ? 'fast' : serviceTier })
    else this.#tiers.delete(id)
  }

  speed(id, model) {
    const tier = this.#tiers.get(id)
    if (tier && model === tier.model) return tier.speed
  }

  clear(matches = () => true) {
    for (const id of this.#tiers.keys()) if (matches(id)) this.#tiers.delete(id)
    for (const id of this.#active.keys()) if (matches(id)) this.#active.delete(id)
  }

  observe({ method, params }) {
    const started = method === 'thread/started' ? params?.thread : undefined
    const id = started?.id || params?.threadId
    if (!id) return
    const current = this.#active.get(id)
    if (method === 'turn/started') {
      this.#active.set(id, { turn: params.turn?.id })
    } else if (method === 'turn/completed') {
      if (params.turn?.id && current?.turn === params.turn.id) this.#active.delete(id)
    } else if (method === 'thread/closed') {
      this.#tiers.delete(id)
      this.#active.delete(id)
    } else if (started || method === 'thread/status/changed') {
      const status = (started ?? params).status?.type
      if (status === 'active') this.#active.set(id, { turn: current?.turn })
      // Idle can precede turn/completed. Don't let a late status or the end
      // of another turn clear an identified, still outstanding turn.
      if (!started && status === 'idle' && !current?.turn) this.#active.delete(id)
    }
  }

  // A refresh can reveal an event missed by a loaded thread. An old
  // history page must never replace a newer identified live turn.
  history(id, turns) {
    const latest = turns?.at(-1)
    if (latest?.status === 'inProgress' && !this.#active.has(id)) this.#active.set(id, { turn: latest.id })
  }

  marker(id) {
    return this.#active.get(id)
  }

  check(id) {
    check(!this.#active.has(id), busy)
  }

  confirm(thread, before) {
    const latest = thread.turns?.at(-1)
    if (thread.status?.type === 'active' || latest?.status === 'inProgress') {
      const turn = this.marker(thread.id)?.turn ?? (latest?.status === 'inProgress' ? latest.id : undefined)
      this.#active.set(thread.id, { turn })
    }
    // A fresh idle response may recover a missed end notification, but an
    // older response cannot clear activity observed while awaiting the RPC.
    if (before && before === this.marker(thread.id) && thread.status?.type === 'idle')
      this.#active.delete(thread.id)
    this.check(thread.id)
  }
}
