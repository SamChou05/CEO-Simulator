import { WebSocketServer } from 'ws'
import { Terminals } from './sessions.mjs'

export function terminalOrigin(req, port) {
  const { host, origin } = req.headers
  return (
    ['127.0.0.1:' + port, 'localhost:' + port].includes(host) &&
    origin === 'http://' + host &&
    req.headers['sec-websocket-protocol'] === 'relay.terminal.v1'
  )
}

export function mountTerminals(server, port, projects, blocked) {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 128 * 1024, perMessageDeflate: false })
  const service = new Terminals(projects, undefined, blocked)
  server.on('upgrade', (req, socket, head) => {
    if (req.url?.split('?')[0] !== '/api/terminal') return
    if (!terminalOrigin(req, port)) {
      socket.destroy()
      return
    }
    const params = new URL(req.url, 'http://localhost').searchParams
    sockets.handleUpgrade(req, socket, head, (ws) => {
      ws.on('error', () => ws.terminate())
      const send = (message) => {
        if (ws.readyState !== ws.OPEN) return
        if (ws.bufferedAmount > 2 * 1024 * 1024) {
          ws.terminate()
          return
        }
        ws.send(JSON.stringify(message))
      }
      const error = (e) => send({ type: 'error', message: e.message || 'Terminal unavailable' })
      let client
      try {
        client = service.connect(params.get('project'), params.get('worker'), send)
      } catch (e) {
        error(e)
        ws.close(1008)
        return
      }
      ws.on('close', client.close)
      let handling = Promise.resolve()
      ws.on('message', (data) => {
        handling = handling.then(() => client.handle(JSON.parse(data.toString()))).catch(error)
      })
      handling = client.handle({ type: 'refresh' }).catch(error)
    })
  })
  return {
    close() {
      service.close()
      for (const ws of sockets.clients) ws.terminate()
      sockets.close()
    },
    count: () => [...service.sessions.values()].filter((s) => !s.exit).length,
    busy: (cwd) => service.busy(cwd),
  }
}
