import { id } from './store.mjs'

// Provider notifications describe facts that cannot be undone. Losing the
// receipt write cannot turn an acknowledged turn into a failed submission.
// User mutations and preflight saves still use strict writes.
export class RuntimeWrites {
  #pending = new WeakMap()

  constructor(store, onRecovered) {
    this.onRecovered = onRecovered
    this.store = store
  }

  hold(p) {
    return this.#pending.get(p)?.hold
  }

  commit(p, events, observed, draft = p) {
    const prior = this.#pending.get(p)
    // During an outage don't keep writing on every streaming notification.
    // Keep events in history order until a strict save or explicit retry.
    if (prior && observed) {
      prior.events.push(...events)
      return
    }
    try {
      this.store.save(draft, prior ? [...prior.events, ...events] : events)
    } catch (error) {
      if (!observed) throw error
      this.#pending.set(p, { hold: Object.freeze({ id: id(), since: Date.now() }), events: [...events] })
      return
    }
    if (this.#pending.delete(p)) {
      // Publish the caller's draft (including a possible pause) before
      // allowing any new work to consume the recovered slot.
      queueMicrotask(() => this.onRecovered(p))
    }
  }

  retry(p) {
    const pending = this.#pending.get(p)
    if (!pending) return true
    try {
      this.store.save(p, pending.events)
    } catch {
      return false
    }
    this.#pending.delete(p)
    return true
  }
}

// A transaction can replace the project row with an unpublished draft.
// Use the live identity to include any earlier provider receipts in order.
export function saveDraft(host, project, draft, events = []) {
  if (host.runtimeWrites) host.runtimeWrites.commit(project, events, false, draft)
  else host.store.save(draft, events)
}
