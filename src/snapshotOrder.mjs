// A POST refresh and a slow SSE frame can race in either direction.
// Unversioned servers use the previous, conservative request-start guard.
export class SnapshotOrder {
  serial = 0
  #boot = ''
  #sequence = 0
  #retired = new Set()

  accept(cursor, requestedAt = this.serial) {
    if (!cursor) {
      if (requestedAt !== this.serial) return false
    } else {
      const match = /^([\w-]+):(\d+)$/.exec(cursor)
      if (!match) return false
      const [, boot, raw] = match
      const sequence = Number(raw)
      if (!Number.isSafeInteger(sequence) || sequence < 1) return false
      if (boot === this.#boot) {
        if (sequence <= this.#sequence) return false
      } else {
        // The stream reconnects in order. A delayed HTTP response from a
        // different process cannot establish a new connection generation.
        if (requestedAt !== this.serial || this.#retired.has(boot)) return false
        if (this.#boot) this.#retired.add(this.#boot)
        this.#boot = boot
      }
      this.#sequence = sequence
    }
    this.serial++
    return true
  }
}
