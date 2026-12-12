import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Store } from './store.mjs'
import { Codex } from './codex.mjs'
import { Coordinator } from './coordinator.mjs'
import { mountTerminals } from './terminal/socket.mjs'

const port = Number(process.env.PORT || 4321)
const clients = new Set()
const codex = new Codex()
let workspace, store, vite, timer

// Batch token deltas. A refreshed browser always receives the latest state.
const frame = () => 'data: ' + JSON.stringify(workspace.snapshot()) + '\n\n'
function publish() {
  if (timer || !clients.size) return
  timer = setTimeout(() => {
    timer = null
    const update = frame()
    for (const response of clients) {
      if (!response.writableNeedDrain) response.write(update)
    }
  }, 70)
}
function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(data))
}
async function api(req, res, path) {
  res.setHeader('Cache-Control', 'no-store')
  if (req.method === 'GET') {
    if (path === '/api/terminal-count') return json(res, 200, { active: terminals.count() })
    if (path === '/api/cwd') return json(res, 200, { cwd: process.cwd() })
    if (path === '/api/state') return json(res, 200, workspace.snapshot())
    if (path === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      })
      clients.add(res)
      res.write(frame())
      res.on('drain', publish)
      res.on('close', () => clients.delete(res))
      return
    }
  }
  if (path === '/api/action' && req.method === 'POST') {
    if (req.headers['content-type']?.split(';')[0] !== 'application/json')
      return json(res, 415, { error: 'Expected JSON' })
    const chunks = []
    let length = 0
    for await (const chunk of req) {
      length += chunk.length
      if (length > 2 * 1024 * 1024) return json(res, 413, { error: 'The request exceeds 2 MB.' })
      chunks.push(chunk)
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const result = await workspace.action(body)
    return json(res, 200, { result: result ?? null })
  }
  return json(res, 404, { error: 'Unknown API route' })
}

const types = {
  html: 'text/html',
  css: 'text/css',
  js: 'text/javascript',
  svg: 'image/svg+xml',
  woff2: 'font/woff2',
  png: 'image/png',
  webp: 'image/webp',
}
async function assets(path, res) {
  const file = path === '/' ? '/index.html' : path
  const mime = types[file.split('.').pop()]
  if (!mime || !/^\/(?:assets\/)?[a-zA-Z0-9_\-.]+$/.test(file)) return json(res, 404, { error: 'Not found' })
  try {
    const bytes = await readFile(new URL('../dist' + file, import.meta.url))
    res.writeHead(200, { 'Content-Type': mime })
    res.end(bytes)
  } catch {
    json(res, 404, { error: 'Missing build. Run npm run build first.' })
  }
}

const server = createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  const host = req.headers.host
  if (
    !['127.0.0.1:' + port, 'localhost:' + port].includes(host) ||
    (req.headers.origin && req.headers.origin !== 'http://' + host) ||
    req.headers['sec-fetch-site'] === 'cross-site'
  )
    return json(res, 403, { error: 'Only local, same-origin requests are accepted.' })
  const path = req.url.split('?')[0]
  try {
    if (path.startsWith('/api/')) await api(req, res, path)
    else if (vite) vite.middlewares(req, res)
    else await assets(path, res)
  } catch (error) {
    json(res, 400, { error: error.message || 'Request failed' })
  }
})
if (process.argv.includes('--dev')) {
  const { createServer: createVite } = await import('vite')
  vite = await createVite({ server: { middlewareMode: true, hmr: { server } } })
}
const mask = process.umask(0o077)
store = new Store(process.env.RELAY_DB || join(homedir(), '.relay', 'workspace.sqlite'))
process.umask(mask)
workspace = new Coordinator(store, codex, publish)
const terminals = mountTerminals(server, port, () => workspace.projects)
const heartbeat = setInterval(() => {
  for (const client of clients) if (!client.writableNeedDrain) client.write(': heartbeat\n\n')
}, 15000)
server.listen(port, '127.0.0.1', () => {
  console.log('Relay available at http://127.0.0.1:' + port)
  codex.connect().catch((err) => console.warn('Codex unavailable:', err.message))
})
function close() {
  clearInterval(heartbeat)
  clearTimeout(timer)
  server.close()
  for (const client of clients) client.end()
  terminals.close()
  codex.close()
  store.close()
  process.exit(0)
}
process.once('SIGINT', close)
process.once('SIGTERM', close)
