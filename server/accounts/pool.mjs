import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { isAbsolute } from 'node:path'
import { claudeEvent } from '../providers/claude/events.mjs'
import { accountPattern } from './routing.mjs'
import { decode, invalidThread, qualify } from './handles.mjs'

const unavailable = () => new Error('This Codex account is unavailable. Check the connection and try again.')

// Trusted dispatcher only. Project the public fields explicitly so native
// session identifiers and home paths never become part of the binding.
function claudeBinding(entry) {
  const client = profile(entry)
  if (!client.online || client.signedIn !== true) return
  try {
    const binding = client.claudeBinding?.()
    if (
      !binding ||
      binding.status !== 'signed-in' ||
      !isAbsolute(binding.cwd) ||
      typeof binding.busy !== 'boolean' ||
      typeof binding.retired !== 'boolean'
    )
      return
    const { cwd, model, effort, threadId, status, version, busy, retired } = binding
    if (
      typeof model !== 'string' ||
      !model ||
      typeof effort !== 'string' ||
      !effort ||
      typeof version !== 'string' ||
      !version
    )
      return
    return {
      accountId: entry.id,
      cwd,
      model,
      effort,
      threadId: threadId === null ? null : qualify(entry.id, threadId),
      status,
      version,
      busy,
      retired,
    }
  } catch {
    return
  }
}

function requestKey(entry, id) {
  if (typeof id !== 'string' && !Number.isSafeInteger(id)) throw new Error('Invalid Codex request ID.')
  return JSON.stringify([entry.id, entry.generation, id])
}

// Transform protocol envelopes only. Tool arguments, command results and
// message content can contain arbitrary user fields named "threadId".
function reference(entry, row) {
  return row?.threadId == null ? row : { ...row, threadId: qualify(entry.id, row.threadId) }
}

function item(entry, value) {
  const row = reference(entry, value)
  return row?.item ? { ...row, item: reference(entry, row.item) } : row
}

function turn(entry, value) {
  const row = reference(entry, value)
  return Array.isArray(row?.items) ? { ...row, items: row.items.map((it) => item(entry, it)) } : row
}

function thread(entry, value) {
  const row = { ...reference(entry, value), id: qualify(entry.id, value?.id) }
  if (row.forkedFromId != null) row.forkedFromId = qualify(entry.id, row.forkedFromId)
  if (Array.isArray(row.turns)) row.turns = row.turns.map((t) => turn(entry, t))
  return row
}

function envelope(entry, value, method) {
  if (!value || typeof value !== 'object') return value
  const row = { ...reference(entry, value) }
  if (row.requestId != null) row.requestId = requestKey(entry, row.requestId)
  if (row.thread) row.thread = thread(entry, row.thread)
  if (row.turn) row.turn = turn(entry, row.turn)
  if (row.item) row.item = item(entry, row.item)
  if (Array.isArray(row.data)) {
    if (method === 'thread/list') row.data = row.data.map((t) => thread(entry, t))
    if (method === 'thread/turns/list') row.data = row.data.map((t) => turn(entry, t))
    if (method === 'thread/items/list') row.data = row.data.map((it) => item(entry, it))
    if (method === 'thread/loaded/list') row.data = row.data.map((id) => qualify(entry.id, id))
  }
  return row
}

async function connected(entry, call) {
  if (!entry.online || entry.closed) throw unavailable()
  const generation = entry.generation
  const result = await call(entry.client)
  if (entry.generation !== generation || entry.closed) throw unavailable()
  return result
}

const unknownProfile = Object.freeze({ signedIn: false, models: Object.freeze([]) })
function profile(entry) {
  return entry.online && !entry.refresh && !entry.refreshFailed ? entry.client : unknownProfile
}

// A failed account read does not close the transport. Hide cached credentials
// and models without losing control of turns already running on this server.
async function refreshProfile(entry) {
  const generation = entry.generation
  let failed = true
  try {
    await (entry.refresh ??= connected(entry, (client) => client.refreshAccount()))
    failed = false
  } finally {
    if (generation === entry.generation) {
      entry.refreshFailed = failed
      entry.refresh = undefined
    }
  }
}

export class CodexPool extends EventEmitter {
  #entries = new Map()
  #pending = new Map()
  #register

  constructor(accounts) {
    super()
    const clients = new Set()
    for (const { id, name, client, provider: declared } of accounts) {
      const { provider = 'codex' } = client
      if (
        !['codex', 'claude'].includes(provider) ||
        (declared !== undefined && declared !== provider) ||
        (id === 'default' && provider !== 'codex')
      )
        throw new Error('Choose a supported provider with Codex as the default.')
      if (typeof id !== 'string' || !accountPattern.test(id) || this.#entries.has(id) || clients.has(client))
        throw new Error('Codex accounts need distinct valid IDs and connections.')
      clients.add(client)
      this.#entries.set(id, { id, name, client, provider, generation: randomUUID(), online: !!client.online })
    }
    if (!this.#entries.has('default')) throw new Error('A default Codex account is required.')
    for (const entry of this.#entries.values()) this.#listen(entry)
  }

  #listen(entry) {
    const { client, id } = entry
    client.on('ready', () => {
      if (entry.closed) return
      entry.refresh = undefined
      entry.refreshFailed = false
      entry.online = true
      this.emit('ready', id)
    })
    client.on('accountChanged', (verified) => {
      if (entry.provider !== 'codex' || !entry.online || entry.closed) return
      if (verified && client.signedIn) entry.refreshFailed = false
      this.emit('accountChanged', !!profile(entry).signedIn)
    })
    client.on('offline', (reason) => {
      this.#invalidate(entry)
      this.emit('offline', reason, id)
    })
    for (const kind of ['request', 'event']) client.on(kind, (packet) => this.#forward(entry, kind, packet))
  }

  // Attach without replacing the default client, invalidating outstanding
  // approvals, or reconnecting unrelated profiles.
  addSubscription({ id, name, client }) {
    if (
      !this.#register ||
      !accountPattern.test(id) ||
      this.#entries.has(id) ||
      [...this.#entries.values()].some((entry) => entry.client === client || entry.closed)
    )
      throw unavailable()
    const entry = { id, name, client, provider: 'codex', generation: randomUUID(), online: false }
    client.watchLogins(this.#register, id)
    this.#listen(entry)
    this.#entries.set(id, entry)
    this.emit('accountChanged', false)
  }

  async refreshSubscription(id) {
    const entry = this.#entry(id)
    if (entry.closed || entry.provider !== 'codex' || entry.client.accountChanged) throw unavailable()
    if (!entry.online) await entry.client.connect()
    else {
      await refreshProfile(entry)
      this.emit('accountChanged', !!profile(entry).signedIn)
    }
    if (!entry.online || entry.client.accountChanged || entry.closed) throw unavailable()
    return !!profile(entry).signedIn
  }

  watchLogins(register) {
    this.#register = register
    for (const entry of this.#entries.values()) {
      if (entry.provider === 'codex') entry.client.watchLogins?.(register, entry.id)
    }
  }

  #invalidate(entry) {
    entry.online = false
    entry.generation = randomUUID()
    for (const [key, pending] of this.#pending) if (pending.entry === entry) this.#pending.delete(key)
  }

  #forward(entry, kind, packet) {
    if (!entry.online || entry.closed) return
    let next
    try {
      if (entry.provider === 'claude' && (kind !== 'event' || !claudeEvent(packet))) return
      next = { ...packet, params: envelope(entry, packet.params, packet.method) }
      const { threadId, turnId, requestId } = next.params ?? {}
      if (kind === 'request') {
        next.id = requestKey(entry, packet.id)
        this.#pending.set(next.id, { entry, id: packet.id, threadId, turnId })
      } else if (packet.method === 'serverRequest/resolved') {
        // An unrelated resolution must not retire a newer prompt with a
        // reused numeric ID. Codex can omit turnId on this notification.
        const pending = this.#pending.get(requestId)
        if (pending && (pending.threadId !== threadId || (turnId != null && pending.turnId !== turnId)))
          return
        this.#pending.delete(requestId)
      }
    } catch {
      // A malformed native thread ID must never route to a different account.
      return
    }
    this.emit(kind, next)
  }

  #entry(account = 'default') {
    const entry = this.#entries.get(account)
    if (!entry) throw unavailable()
    return entry
  }

  accountOf(threadId) {
    return decode(threadId).account
  }

  #route(scope, params) {
    if (!params || !Object.hasOwn(params, 'threadId')) return [this.#entry(scope), params]
    const { account, native } = decode(params.threadId)
    if (scope !== undefined && scope !== account) throw invalidThread()
    return [this.#entry(account), { ...params, threadId: native }]
  }

  async #rpc(scope, method, params) {
    const [entry, native] = this.#route(scope, params)
    if (entry.refreshFailed && method !== 'turn/interrupt' && method !== 'turn/steer') throw unavailable()
    const value = await connected(entry, (client) => client.rpc(method, native))
    return envelope(entry, value, method)
  }

  rpc(method, params) {
    return this.#rpc(undefined, method, params)
  }

  async #history(scope, threadId) {
    const [entry, native] = this.#route(scope, { threadId })
    if (entry.refreshFailed) throw unavailable()
    const rows = await connected(entry, (client) => client.history(native.threadId))
    return rows.map((t) => turn(entry, t))
  }

  history(threadId) {
    return this.#history(undefined, threadId)
  }

  #respond(scope, key, write) {
    const pending = this.#pending.get(key)
    if (!pending || (scope !== undefined && pending.entry.id !== scope)) throw unavailable()
    write(pending.entry.client, pending.id)
    this.#pending.delete(key)
  }

  answer(id, result) {
    this.#respond(undefined, id, (client, native) => client.answer(native, result))
  }

  send(packet) {
    this.#respond(undefined, packet.id, (client, id) => client.send({ ...packet, id }))
  }

  providerOf(id = 'default') {
    return this.#entries.get(id)?.provider
  }

  forAccount(id = 'default') {
    const entry = this.#entry(id)
    const { client } = entry
    return {
      id,
      name: entry.name,
      provider: entry.provider,
      ...(entry.provider === 'claude' && { claudeBinding: () => claudeBinding(entry) }),
      get online() {
        return entry.online
      },
      get accountChanged() {
        return client.accountChanged === true || undefined
      },
      get signedIn() {
        return !!profile(entry).signedIn
      },
      get models() {
        return profile(entry).models
      },
      get accountDefault() {
        return profile(entry).accountDefault
      },
      get version() {
        return client.version
      },
      rpc: (method, params) => this.#rpc(id, method, params),
      history: (threadId) => this.#history(id, threadId),
      answer: (key, result) => this.#respond(id, key, (target, native) => target.answer(native, result)),
      send: (packet) =>
        this.#respond(id, packet.id, (target, native) => target.send({ ...packet, id: native })),
    }
  }

  get online() {
    return [...this.#entries.values()].some((entry) => entry.online)
  }
  get signedIn() {
    return [...this.#entries.values()].some((entry) => profile(entry).signedIn)
  }
  get models() {
    return profile(this.#entry()).models
  }
  get accountDefault() {
    return profile(this.#entry()).accountDefault
  }
  get version() {
    return this.#entry().client.version
  }

  accounts() {
    return Array.from(this.#entries.values(), (entry) => ({
      id: entry.id,
      name: entry.name,
      provider: entry.provider,
      online: entry.online,
      ...(entry.client.accountChanged === true && { accountChanged: true }),
      signedIn: !!profile(entry).signedIn,
      models: (profile(entry).models ?? []).map(({ id, name, defaultEffort, efforts }) => ({
        id,
        name,
        defaultEffort,
        efforts: [...(efforts ?? [])],
      })),
      defaultModel: profile(entry).accountDefault,
    }))
  }

  async #connect(refresh) {
    const jobs = Array.from(this.#entries.values(), async (entry) => {
      entry.closed = false
      if (!entry.online) await entry.client.connect()
      else if (refresh) await refreshProfile(entry)
    })
    const results = await Promise.allSettled(jobs)
    if (results.every((result) => result.status === 'rejected')) throw results[0].reason
  }

  connect() {
    return this.#connect(false)
  }
  refreshAccount() {
    return this.#connect(true)
  }
  close() {
    for (const entry of this.#entries.values()) {
      entry.closed = true
      this.#invalidate(entry)
      entry.client.close()
    }
  }
}
