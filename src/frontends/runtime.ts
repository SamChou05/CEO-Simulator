import { parseFrame, type Control, type Frame, type Frontend } from './protocol'

export function startSession(app: Frontend, checkpoint?: string) {
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
  let pending: ((e: Error) => void) | undefined
  let closed = false
  function close() {
    closed = true
    worker.terminate()
    pending?.(new Error('Workspace closed.'))
  }
  function send(event: null | Control | { type: 'result'; value: unknown }): Promise<Frame> {
    if (closed || pending) return Promise.reject(new Error('Workspace unavailable.'))
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => fail(new Error('Workspace timed out. Check for loops.')),
        event ? 1500 : 10000,
      )
      function done() {
        clearTimeout(timer)
        pending = undefined
        worker.onmessage = worker.onmessageerror = worker.onerror = null
      }
      function fail(e: Error) {
        done()
        close()
        reject(e)
      }
      pending = fail
      worker.onerror = worker.onmessageerror = () => fail(new Error('Could not start the isolated renderer.'))
      worker.onmessage = ({ data }) => {
        try {
          if (data.error) throw new Error(data.error)
          const frame = parseFrame(data.json, app, event?.type === 'onClick')
          done()
          resolve(frame)
        } catch (e) {
          fail(e instanceof Error ? e : new Error('Invalid workspace output.'))
        }
      }
      worker.postMessage(
        event
          ? { event }
          : {
              event: checkpoint === undefined ? null : { type: 'resume', checkpoint },
              source: app.source,
            },
      )
    })
  }
  return { send, close }
}

export async function preflight(app: Frontend, signal: AbortSignal) {
  const session = startSession(app)
  signal.addEventListener('abort', session.close)
  try {
    signal.throwIfAborted()
    await session.send(null)
    for (const api of app.apis) {
      const r = await fetch('/api/component-api/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api }),
        signal,
      })
      if (!r.ok) throw new Error((await r.json()).error || 'Generated API checks failed.')
    }
  } finally {
    signal.removeEventListener('abort', session.close)
    session.close()
  }
}
