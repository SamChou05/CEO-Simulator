import { createServer } from 'node:http'
import { fork } from 'node:child_process'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { confirmPhone, phoneView } from './actions.mjs'

function matches(actual, expected) {
  return (
    typeof actual === 'string' &&
    Buffer.byteLength(actual) === expected.length &&
    timingSafeEqual(Buffer.from(actual), Buffer.from(expected))
  )
}

async function body(req) {
  const chunks = []
  let bytes = 0
  for await (const part of req) {
    if ((bytes += part.length) > 1024) throw new Error('Too large')
    chunks.push(part)
  }
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Expected an object')
  return data
}

// This port never mounts the normal API, SSE, terminal, web app or Vite.
// A pending Serve tunnel rejects everything until its HTTPS origin and
// identity are confirmed. A plain loopback listener accepts no proxy headers.
export function phoneListener(coordinator, now = Date.now, tunnel) {
  const files = new Map(
    [
      ['/', ['text/html', 'index.html']],
      ['/phone.js', ['text/javascript', 'phone.js']],
      ['/phone.css', ['text/css', 'phone.css']],
    ].map(([url, [type, path]]) => [url, [type, readFileSync(new URL(path, import.meta.url))]]),
  )
  let invitation, session
  function revoke() {
    invitation = undefined
    session = undefined
  }
  function invite() {
    revoke()
    invitation = { code: randomBytes(16).toString('base64url'), expires: now() + 120000, attempts: 0 }
    return invitation.code
  }
  const server = createServer({ requestTimeout: 10000, headersTimeout: 10000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
    )
    const send = (status, data = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(data))
    }
    const host = tunnel ? tunnel.host : '127.0.0.1:' + server.address()?.port
    const origin = (tunnel ? 'https://' : 'http://') + host
    const headers = req.headers
    if (
      !host ||
      headers.host !== host ||
      req.headersDistinct.host.length !== 1 ||
      headers['sec-fetch-site'] === 'cross-site'
    )
      return send(403)
    if (tunnel) {
      if (
        !tunnel.login ||
        headers['tailscale-user-login'] !== tunnel.login ||
        headers['x-forwarded-host'] !== host ||
        headers['x-forwarded-proto'] !== 'https' ||
        'tailscale-funnel-request' in headers
      )
        return send(403)
    } else if (Object.keys(headers).some((name) => /^(?:forwarded$|x-forwarded-|tailscale-)/.test(name))) {
      return send(403)
    }
    const file = files.get(req.url)
    if (file && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': file[0] + '; charset=utf-8' })
      return res.end(file[1])
    }
    if (
      req.method !== 'POST' ||
      !['/pair', '/status', '/inspect', '/confirm', '/disconnect'].includes(req.url)
    )
      return send(404)
    if (headers.origin !== origin || headers['content-type'] !== 'application/json') return send(403)
    let data
    try {
      data = await body(req)
    } catch {
      return send(400)
    }
    const fields = Object.keys(data)
    const only = (key) => fields.length === 1 && fields[0] === key
    if (req.url === '/pair') {
      if (
        !invitation ||
        invitation.expires <= now() ||
        invitation.attempts++ >= 5 ||
        !only('code') ||
        !matches(data.code, invitation.code)
      )
        return send(401)
      invitation = undefined
      session = { token: randomBytes(32).toString('base64url'), expires: now() + 900000 }
      return send(200, session)
    }
    const current = session
    const active = () => current === session && current.expires > now()
    if (!current || !active() || !matches(req.headers.authorization, 'Bearer ' + current.token))
      return send(401)
    try {
      if (req.url === '/disconnect' && !fields.length) {
        revoke()
        return send(200)
      }
      if (req.url === '/status' && !fields.length)
        return send(200, { projects: phoneView(coordinator).projects })
      if (req.url === '/inspect' && only('id')) {
        const choice = phoneView(coordinator).choices.get(data.id)
        if (!choice) return send(409)
        const ticket = randomBytes(16).toString('base64url')
        current.pending = { ticket, id: data.id, expires: now() + 60000 }
        return send(200, { ticket, card: choice.card })
      }
      if (req.url === '/confirm' && only('ticket')) {
        const decision = current.pending
        if (!decision || decision.expires <= now() || !matches(data.ticket, decision.ticket)) return send(409)
        delete current.pending
        await confirmPhone(coordinator, decision.id, () => active() && decision.expires > now())
        return send(200)
      }
      return send(400)
    } catch {
      // Local diagnostics can contain paths, command text or account details.
      return send(409)
    }
  })
  return {
    server,
    invite,
    revoke,
    close() {
      revoke()
      server.close()
      server.closeAllConnections()
    },
  }
}

export function startPhone(coordinator, configured, mainPort, tailscale) {
  if (!configured && !tailscale) return
  if (tailscale && tailscale !== '1') {
    console.warn('Phone access disabled. Set RELAY_PHONE_TAILSCALE=1 to enable Tailscale Serve.')
    return
  }
  const tunnel = tailscale ? {} : undefined
  const port = Number(configured || 0)
  if (
    (configured && (!/^\d+$/.test(configured) || port < 1024 || port > 65535 || port === mainPort)) ||
    !process.stdin.isTTY ||
    !process.stderr.isTTY
  ) {
    console.warn('Phone access disabled. Use a separate port from 1024 to 65535 in an interactive terminal.')
    return
  }
  const phone = phoneListener(coordinator, Date.now, tunnel)
  let lines, service
  let closed = false
  function close() {
    if (closed) return
    closed = true
    phone.close()
    lines?.close()
    if (service?.connected) service.disconnect()
  }
  phone.server.on('error', () => {
    console.warn('Phone access disabled. Choose another loopback port.')
    close()
  })
  phone.server.listen(port, '127.0.0.1', () => {
    const local = phone.server.address().port
    if (!tunnel) return ready('http://127.0.0.1:' + local + ' via your private tunnel')
    // Only forward the separate, already bound phone port. The helper owns
    // the foreground CLI session and stops it even if this process crashes.
    service = fork(new URL('./serve.mjs', import.meta.url), [String(local)], {
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      execArgv: [],
      env: { HOME: process.env.HOME, PATH: process.env.PATH },
    })
    const stopped = () => {
      if (closed) return
      console.warn(
        'Phone access disabled. Check Tailscale sign-in, HTTPS and availability of Serve port 9443.',
      )
      close()
    }
    service.once('error', stopped)
    service.once('exit', stopped)
    service.once('message', ({ host, login }) => {
      if (closed) return
      Object.assign(tunnel, { host, login })
      ready('https://' + host)
    })
  })
  function ready(address) {
    process.stderr.write(
      'Relay phone at ' + address + '. Type pair for a 15-minute session or unpair to revoke.\n',
    )
    lines = createInterface({ input: process.stdin, terminal: false })
    lines.on('line', (line) => {
      if (line === 'pair') {
        process.stderr.write(
          'This phone can view project names and checked reports, pause queues and accept checked results.\nOne-use code (2 minutes)  ' +
            phone.invite() +
            '\n',
        )
      } else if (line === 'unpair') {
        phone.revoke()
        process.stderr.write('Phone access revoked.\n')
      }
    })
    lines.on('close', close)
  }
  return { close }
}
