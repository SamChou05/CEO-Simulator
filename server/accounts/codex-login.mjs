import { createHmac, randomBytes } from 'node:crypto'
import { queuePacket, resolves } from '../codex-buffer.mjs'

// A continuity signal for one Codex client. No identifier survives a Relay
// restart. Some CLIs and API-key sessions never supply an email.
export class CodexLogin {
  #key = randomBytes(32)
  #original
  #changed
  #pending
  #bytes = 0
  #delegations = new Map()

  get identified() {
    return !!this.#original
  }

  get changed() {
    return this.#changed
  }

  get holding() {
    return !!this.#pending
  }

  hold() {
    if (!this.#original || this.#pending) return
    this.#pending = []
    this.#bytes = 0
  }

  disconnect() {
    this.#pending = undefined
    this.#delegations.clear()
  }

  check(account) {
    const email = account?.type === 'chatgpt' && typeof account.email === 'string' && account.email.trim()
    const login = email && createHmac('sha256', this.#key).update(email).digest()
    if (this.#original && (!login || !this.#original.equals(login))) {
      this.#changed = true
      return login
        ? 'Codex reported a different login. Restore the original Codex login and reconnect.'
        : 'Codex no longer reports a login identity. Restore the original Codex login and reconnect.'
    }
    if (login) this.#original ??= login
    this.#changed = undefined
  }

  buffer(packet, line) {
    this.#bytes += Buffer.byteLength(line)
    if (this.#pending.length >= 2048 || this.#bytes > 4 * 1024 * 1024) return false
    queuePacket(this.#pending, packet)
    return true
  }

  observe(packet) {
    if (packet.id != null) {
      if (packet.method === 'item/tool/call' && packet.params?.tool === 'relay_delegate') {
        const { threadId, turnId } = packet.params
        this.#delegations.set(packet.id, { id: packet.id, params: { threadId, turnId } })
      } else this.#delegations.delete(packet.id)
    } else if (packet.method === 'serverRequest/resolved') {
      const id = packet.params?.requestId
      if (resolves(this.#delegations.get(id), packet)) this.#delegations.delete(id)
    }
  }

  // Only an isolated delegation can finish asynchronously during a check.
  // Never defer a human decision or send it after the request has expired.
  defer(packet) {
    if (!packet.method) {
      const delegation = this.#delegations.get(packet.id)
      if (delegation && this.holding) {
        delegation.response = packet
        return true
      }
      this.#delegations.delete(packet.id)
    }
    if (this.holding && !['initialize', 'initialized', 'account/read'].includes(packet.method))
      throw new Error('Wait for the Codex account check to finish.')
    return false
  }

  release(notify, send) {
    const held = this.#pending
    if (!held) return
    this.#pending = undefined
    for (const packet of held) notify(packet)
    for (const { response } of this.#delegations.values()) if (response) send(response)
  }
}
