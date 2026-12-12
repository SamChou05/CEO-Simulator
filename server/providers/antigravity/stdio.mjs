import { Buffer } from 'node:buffer'

const frameLimit = 1024 * 1024
const errors = {
  unsupported_client:
    'No compatible Antigravity ACP v1 handshake. Check that the executable supports agy acp.',
  authentication_required: 'Antigravity CLI requires authentication outside Relay.',
  session_missing: 'Antigravity CLI could not find this session.',
  session_required: 'Create or resume an Antigravity session first.',
  unsupported: 'Unsupported Antigravity ACP operation or response.',
  binding: 'The Antigravity account, checkout or session does not match.',
  busy: 'An Antigravity session or turn is already active.',
  invalid: 'Invalid Antigravity adapter input.',
  protocol: 'Invalid Antigravity ACP message.',
  limit: 'Antigravity ACP message limit reached.',
  rejected: 'Antigravity ACP rejected the request.',
  timeout: 'Antigravity ACP timed out. The outcome is unknown.',
  closed: 'The Antigravity ACP connection closed.',
}

// CLI messages, stderr and exception causes may contain prompts, paths or secrets.
export function failure(code) {
  return Object.assign(new Error(errors[code]), { code })
}

export const record = (value) => !!value && typeof value === 'object' && !Array.isArray(value)
export const identifier = (value) =>
  typeof value === 'string' && value.length <= 512 && !!value.trim() && !/[\x00-\x1f]/.test(value)

// A single outstanding client request. Agent requests have an independent ID
// space and must be answered even while the prompt is awaiting its response.
export function stdio(child, timeoutMs, onUpdate, deny) {
  const bytes = Buffer.allocUnsafe(frameLimit)
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let length = 0
  let sequence = 0
  let pending
  let closed = false
  let connected = false
  let exited = false
  let killTimer
  let frames = 0
  let received = 0

  function close(code = 'closed') {
    if (closed) return
    closed = true
    if (pending) {
      clearTimeout(pending.timer)
      pending.reject(failure(code))
      pending = undefined
    }
    child.stdin.destroy()
    child.stdout.destroy()
    if (!exited && child.pid) {
      killTimer = setTimeout(() => {
        if (!exited) child.kill('SIGKILL')
      }, 500).unref()
      child.kill('SIGTERM')
    }
  }

  function send(message) {
    const line = JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n'
    if (Buffer.byteLength(line) + child.stdin.writableLength > frameLimit) return close('limit')
    try {
      child.stdin.write(line)
    } catch {
      lost()
    }
  }

  function dispatch(packet) {
    if (!record(packet) || packet.jsonrpc !== '2.0') return close('protocol')
    const { id, method, params } = packet
    const prompting = pending?.method === 'session/prompt'
    if (typeof method === 'string') {
      if ('result' in packet || 'error' in packet) return close('protocol')
      if (id === undefined) {
        if (method === 'session/update') onUpdate(params, prompting)
        return
      }
      if (!Number.isSafeInteger(id) && !identifier(id)) return close('protocol')
      if (method === 'session/request_permission') {
        const outcome = prompting && !pending.cancelled && deny(params)
        send({ id, result: { outcome: outcome || { outcome: 'cancelled' } } })
      } else {
        send({ id, error: { code: -32601, message: 'Method not found' } })
      }
      return
    }
    if (
      'method' in packet ||
      !pending ||
      id !== pending.id ||
      Object.hasOwn(packet, 'result') === Object.hasOwn(packet, 'error')
    )
      return close('protocol')
    if ('error' in packet) {
      const code = packet.error?.code
      if (code === -32000) return close('authentication_required')
      if (code === -32002) return close('session_missing')
      return close(connected ? 'rejected' : 'unsupported_client')
    }
    if (!record(packet.result)) return close('protocol')
    clearTimeout(pending.timer)
    if (pending.method === 'initialize') connected = true
    pending.resolve(packet.result)
    pending = undefined
  }

  function receive(chunk) {
    // Scan bytes before decoding, including partial UTF-8 and unterminated
    // frames. Bound the total per request as well as individual messages.
    try {
      for (let start = 0; !closed && start < chunk.length;) {
        const newline = chunk.indexOf(10, start)
        const end = newline < 0 ? chunk.length : newline
        const count = end - start
        received += count
        if (length + count > frameLimit || received > 8 * frameLimit) return close('limit')
        chunk.copy(bytes, length, start, end)
        length += count
        if (newline < 0) return
        if (++frames > 4096) return close('limit')
        const line = decoder.decode(bytes.subarray(0, length))
        length = 0
        start = end + 1
        dispatch(JSON.parse(line))
      }
    } catch {
      close(connected ? 'protocol' : 'unsupported_client')
    }
  }

  function lost() {
    close(connected ? 'closed' : 'unsupported_client')
  }
  function exit() {
    exited = true
    clearTimeout(killTimer)
    lost()
  }
  child.once('exit', exit)
  child.once('close', exit)
  child.on('error', lost)
  child.stdin.on('error', lost)
  child.stdout.on('error', lost)
  child.stdout.once('end', lost)
  child.stdout.on('data', receive)

  return {
    get closed() {
      return closed
    },
    close,
    async request(method, params, deadline = timeoutMs) {
      if (closed) throw failure('closed')
      if (pending) throw failure('busy')
      frames = received = 0
      return new Promise((resolve, reject) => {
        const id = ++sequence
        const timer = setTimeout(() => close(connected ? 'timeout' : 'unsupported_client'), deadline)
        pending = { id, method, resolve, reject, timer }
        send({ id, method, params })
      })
    },
    cancel(sessionId) {
      if (pending?.method !== 'session/prompt' || pending.cancelled) return false
      pending.cancelled = true
      clearTimeout(pending.timer)
      pending.timer = setTimeout(() => close('timeout'), timeoutMs)
      send({ method: 'session/cancel', params: { sessionId } })
      return !closed
    },
  }
}
