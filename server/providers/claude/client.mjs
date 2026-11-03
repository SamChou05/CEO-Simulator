import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { lstatSync, opendirSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, sep } from 'node:path'
import { ClaudeError, createClaudeAdapter } from './index.mjs'

function unsupported() {
  throw new ClaudeError('UNSUPPORTED')
}

function fields(value, keys) {
  if (
    !value ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    Reflect.ownKeys(value).some((key) => !keys.includes(key))
  )
    unsupported()
}

function directory(path, privateOnly = false) {
  try {
    if (isAbsolute(path)) {
      const cwd = realpathSync.native(path)
      const stat = statSync(cwd, { bigint: true })
      if (stat.isDirectory() && (!privateOnly || (stat.mode & 0o077n) === 0n))
        return { cwd, key: JSON.stringify([cwd, String(stat.dev), String(stat.ino)]) }
    }
  } catch {
    // Never forward a host path or native filesystem diagnostic.
  }
  throw new ClaudeError('INVALID_INPUT')
}

function separate(cwd, home) {
  const a = join(cwd, sep)
  const b = join(home, sep)
  if (a.startsWith(b) || b.startsWith(a)) throw new ClaudeError('INVALID_INPUT')
}

// Never run the configured text client in a checkout. A linked worktree
// can have a .git file rather than a directory. Do not follow either.
function textWorkspace(path, home) {
  const workspace = directory(path, true)
  if (workspace.cwd !== path) throw new ClaudeError('INVALID_INPUT')
  separate(path, home)
  try {
    const dir = opendirSync(path)
    try {
      if (dir.readSync()) throw new ClaudeError('INVALID_INPUT')
    } finally {
      dir.closeSync()
    }
    for (let parent = dirname(path); ; parent = dirname(parent)) {
      if (lstatSync(join(parent, '.git'), { throwIfNoEntry: false })) throw new ClaudeError('INVALID_INPUT')
      if (dirname(parent) === parent) break
    }
  } catch {
    throw new ClaudeError('INVALID_INPUT')
  }
  return workspace
}

function prompt(input) {
  if (!Array.isArray(input) || input.length !== 1) unsupported()
  const [item] = input
  fields(item, ['type', 'text', 'text_elements'])
  if (
    item.type !== 'text' ||
    ('text_elements' in item && (!Array.isArray(item.text_elements) || item.text_elements.length))
  )
    unsupported()
  return item.text
}

// One client owns one local thread. Claude's session UUID
// never leaves the adapter boundary as an addressable Relay thread or turn.
// In particular a local turn/start acknowledgement means submitted locally,
// not that a remote service accepted it.
export class ClaudeClient extends EventEmitter {
  #adapter
  #home
  #workspace
  #selection
  #closed = false
  #probe
  #status
  #thread
  #active

  constructor(config, apiKey) {
    super()
    fields(config, ['executable', 'home', 'timeoutMs', 'workspace', 'selection'])
    const { executable, home, timeoutMs, workspace, selection } = config
    this.#home = directory(home, true)
    if (workspace !== undefined) this.#workspace = textWorkspace(workspace, this.#home.cwd)
    if (selection !== undefined) {
      fields(selection, ['model', 'effort'])
      if (!this.#workspace || !selection.effort) unsupported()
      this.#selection = Object.freeze({ model: selection.model, effort: selection.effort })
    }
    this.#adapter = createClaudeAdapter(
      {
        executable,
        home: this.#home.cwd,
        timeoutMs,
        selection: this.#selection,
      },
      apiKey,
    )
  }

  get provider() {
    return 'claude'
  }

  // These settings are a fixed request, not a discovered capability.
  claudeBinding() {
    if (!this.#workspace || !this.#selection) return
    try {
      this.#verifyDirectories()
    } catch {
      return
    }
    return {
      cwd: this.#workspace.cwd,
      ...this.#selection,
      threadId: this.#thread?.id ?? null,
      status: this.#probe ? 'unknown' : this.status,
      version: this.version,
      busy: !!this.#active,
      retired: this.#closed || !!this.#thread?.retired,
    }
  }

  get online() {
    return !this.#closed && ['signed-in', 'signed-out'].includes(this.status)
  }

  get status() {
    return this.#closed ? 'closed' : this.#status?.status
  }

  get signedIn() {
    return this.online && !this.#probe && this.status === 'signed-in'
  }

  get version() {
    return this.#status?.version
  }

  get models() {
    if (!this.#selection) return []
    const { model, effort } = this.#selection
    return [{ id: model, name: model, efforts: [effort], defaultEffort: effort }]
  }

  get accountDefault() {
    return this.#selection?.model
  }

  connect() {
    return this.#probe ?? (this.online ? Promise.resolve() : this.refreshAccount())
  }

  refreshAccount() {
    if (!this.#probe) {
      const wasOnline = this.online
      this.#probe = this.#check(wasOnline).finally(() => {
        this.#probe = undefined
        if (!wasOnline && this.online) this.emit('ready')
      })
    }
    return this.#probe
  }

  #verifyDirectories() {
    if (directory(this.#home.cwd, true).key !== this.#home.key) throw new ClaudeError('SESSION_MISMATCH')
    if (this.#workspace && textWorkspace(this.#workspace.cwd, this.#home.cwd).key !== this.#workspace.key)
      throw new ClaudeError('SESSION_MISMATCH')
  }

  async #check(wasOnline) {
    if (this.#closed) throw new ClaudeError('UNAVAILABLE')
    try {
      this.#verifyDirectories()
      const diagnostic = await this.#adapter.checkStatus()
      this.#verifyDirectories()
      this.#status = diagnostic
      if (!this.online) throw new ClaudeError('UNAVAILABLE')
      if (this.#thread && this.status !== 'signed-in') throw new ClaudeError('SESSION_MISMATCH')
    } catch (error) {
      if (wasOnline) this.close()
      throw error
    }
  }

  async rpc(method, params) {
    if (!this.online) throw new ClaudeError('UNAVAILABLE')
    if (method === 'turn/interrupt') {
      fields(params, ['threadId', 'turnId'])
      if (
        !this.#active ||
        this.#thread.id !== params.threadId ||
        this.#active.id !== params.turnId ||
        !this.#active.interrupt()
      )
        throw new ClaudeError('SESSION_MISMATCH')
      return {}
    }
    if (!this.signedIn) throw new ClaudeError('UNAVAILABLE')
    this.#verifyDirectories()
    if (method === 'thread/start') fields(params, ['cwd'])
    else if (method === 'turn/start') fields(params, ['threadId', 'cwd', 'input'])
    else unsupported()
    if (this.#workspace && params.cwd !== this.#workspace.cwd) throw new ClaudeError('SESSION_MISMATCH')
    if (method === 'thread/start') {
      if (this.#thread) throw new ClaudeError('BUSY')
      const checkout = this.#workspace ?? directory(params.cwd)
      separate(checkout.cwd, this.#home.cwd)
      const id = randomUUID()
      this.#thread = { ...checkout, id }
      return { thread: { id, cwd: checkout.cwd, status: { type: 'idle' } } }
    }
    const thread = this.#thread
    if (
      !thread ||
      thread.retired ||
      params.threadId !== thread.id ||
      directory(params.cwd).key !== thread.key
    )
      throw new ClaudeError('SESSION_MISMATCH')
    if (this.#active) throw new ClaudeError('BUSY')
    const turn = this.#adapter.startTurn({
      cwd: thread.cwd,
      sessionId: thread.session,
      prompt: prompt(params.input),
    })
    const id = randomUUID()
    this.#active = {
      id,
      interrupt: turn.interrupt,
      done: turn.result.then(
        (reply) => this.#finish(id, reply),
        (error) => this.#finish(id, undefined, error),
      ),
    }
    const started = { id, status: 'inProgress', items: [] }
    this.emit('event', { method: 'turn/started', params: { threadId: thread.id, turn: { ...started } } })
    return { turn: started }
  }

  #finish(id, reply, error) {
    if (this.#closed) {
      this.#active = undefined
      return
    }
    if (!error && this.#workspace) {
      try {
        this.#verifyDirectories()
      } catch {
        error = new ClaudeError('SESSION_MISMATCH')
      }
    }
    const threadId = this.#thread.id
    let turn
    if (error) {
      // An uncertain invocation may already have written a native transcript.
      // Never continue from it or silently start a replacement conversation.
      this.#thread.retired = true
      const { code, message } = error instanceof ClaudeError ? error : new ClaudeError('CLI_ERROR')
      turn = {
        id,
        status: code === 'INTERRUPTED' ? 'interrupted' : 'failed',
        items: [],
        error: { code, message },
      }
    } else {
      this.#thread.session = reply.sessionId
      // The CLI reports per-invocation usage. Publish a local watermark only
      // for complete readings. Cache writes have distinct pricing, so never
      // reuse a Codex price breakdown or add up the session's reported cost.
      const usage = reply.turnUsage
      if (usage?.usageStatus === 'complete') {
        const tokens = usage.inputTokens + usage.outputTokens
        const total = (this.#thread.tokens ?? 0) + tokens
        if (Number.isSafeInteger(total)) {
          this.#thread.tokens = total
          const tokenUsage = { total: { totalTokens: total }, last: { totalTokens: tokens } }
          this.emit('event', {
            method: 'thread/tokenUsage/updated',
            params: { threadId, turnId: id, tokenUsage },
          })
        }
      }
      const item = { type: 'agentMessage', id: randomUUID(), phase: 'final_answer', text: reply.text }
      turn = { id, status: 'completed', items: [item] }
      this.emit('event', { method: 'item/completed', params: { threadId, turnId: id, item } })
    }
    this.#active = undefined
    if (!this.#closed) this.emit('event', { method: 'turn/completed', params: { threadId, turn } })
  }

  async history() {
    unsupported()
  }
  answer() {
    unsupported()
  }
  send() {
    unsupported()
  }

  close() {
    if (!this.#closed) {
      this.#closed = true
      this.#active?.interrupt()
      this.emit('offline', 'Claude client closed.')
    }
    // Status probes have their own bounded process timeouts. A closed
    // client never publishes late readiness or a terminal answer.
    return Promise.allSettled([this.#active?.done, this.#probe])
  }
}
