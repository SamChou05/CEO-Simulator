import { randomUUID } from 'node:crypto'

// Both the HTTP state endpoint and the stream read in this process. A
// cursor orders those synchronous reads, not individual workspace writes.
export function snapshotCursor() {
  const boot = randomUUID()
  let sequence = 0
  return () => boot + ':' + ++sequence
}

// A write that triggers backpressure is already queued by Node. A subsequent
// drain only needs to flush changes that arrived while the client was busy.
export function createEventStream(snapshot, cursor) {
  const clients = new Set()
  const frame = () =>
    (cursor ? 'id: ' + cursor() + '\n' : '') + 'data: ' + JSON.stringify(snapshot()) + '\n\n'
  let timer, heartbeat

  function publish() {
    for (const client of clients) client.dirty = true
    if (timer || !clients.size) return
    timer = setTimeout(() => {
      timer = null
      let update
      for (const client of clients) {
        if (!client.dirty || client.res.writableNeedDrain) continue
        update ??= frame()
        client.dirty = false
        client.res.write(update)
      }
    }, 70)
  }

  function subscribe(res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    })
    const client = { res, dirty: false, remove }
    function drain() {
      if (timer || !client.dirty) return
      client.dirty = false
      res.write(frame())
    }
    function remove() {
      clients.delete(client)
      res.off('drain', drain)
      res.off('close', remove)
      if (!clients.size) {
        clearInterval(heartbeat)
        clearTimeout(timer)
        heartbeat = timer = null
      }
    }
    clients.add(client)
    res.on('drain', drain)
    res.on('close', remove)
    heartbeat ??= setInterval(() => {
      for (const { res } of clients) if (!res.writableNeedDrain) res.write(': heartbeat\n\n')
    }, 15000)
    res.write(frame())
  }

  function close() {
    for (const client of clients) {
      client.remove()
      client.res.end()
    }
  }

  return { publish, subscribe, close }
}
