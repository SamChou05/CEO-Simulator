import library from 'virtual:relay-frontend-runtime'
import { startEngine } from './engine.mjs'

let session: Awaited<ReturnType<typeof startEngine>> | undefined
self.onmessage = async ({ data }) => {
  try {
    if (!session) session = await startEngine(data.source, library)
    self.postMessage({ json: session.dispatch(data.event) })
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message.slice(0, 260) : 'Workspace runtime failed.' })
  }
}
