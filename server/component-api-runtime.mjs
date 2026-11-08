import { Worker } from 'node:worker_threads'

// Limit the actual workers, including torn-down requests awaiting termination.
// Do not retain queued payloads from other projects on a busy host.
const maxWorkers = 4
let active = 0
const messages = {
  syntax: 'Check the API syntax and define a synchronous handle function.',
  result: 'The API must return a JSON result with finite numbers and no undefined values.',
  runtime: 'The API handler failed. Check its inputs, code and memory use.',
  size: 'The API result exceeds 64,000 characters. Return less data.',
  timeout: 'The API exceeded its execution time limit.',
  failed: 'Relay could not run the API in its isolated worker.',
  cancelled: 'The API request was cancelled.',
}

function encode(payload) {
  try {
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
      const json = JSON.stringify(payload)
      if (json.length <= 512000) return json
    }
  } catch {
    // Never expose input, file paths or serializer diagnostics.
  }
  throw new Error('The API needs a JSON input object of at most 512,000 characters.')
}

export async function runHandler(source, payload, signal) {
  if (signal?.aborted) throw new Error(messages.cancelled)
  if (typeof source !== 'string' || source.length > 18000 || !source.trim())
    throw new Error('The API needs JavaScript source of at most 18,000 characters.')
  if (active >= maxWorkers) throw new Error('Too many APIs are running. Try again shortly.')
  const input = encode(payload)
  let worker
  try {
    // Keep preload hooks (including the desktop parent watcher), credentials
    // and CLI options out of this worker. The only guest boundary is QuickJS.
    worker = new Worker(new URL('./component-api-worker.mjs', import.meta.url), {
      env: {},
      execArgv: [],
      workerData: { source, input },
      stdout: true,
      stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: 48, maxYoungGenerationSizeMb: 8, stackSizeMb: 4 },
    })
  } catch {
    throw new Error(messages.failed)
  }
  active++
  const { resolve, promise } = Promise.withResolvers()
  const cancel = () => resolve({ error: 'cancelled' })
  // Includes WASM startup and host cleanup paths outside the VM interrupt.
  const timer = setTimeout(() => resolve({ error: 'timeout' }), 3000)
  try {
    worker.once('error', () => resolve({ error: 'failed' }))
    worker.once('exit', () => resolve({ error: 'failed' }))
    worker.once('message', resolve)
    signal?.addEventListener('abort', cancel, { once: true })
    if (signal?.aborted) cancel()
    const reply = await promise
    if (reply.error)
      throw new Error(Object.hasOwn(messages, reply.error) ? messages[reply.error] : messages.failed)
    try {
      return JSON.parse(reply.json)
    } catch {
      throw new Error(messages.result)
    }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
    try {
      await worker.terminate()
    } finally {
      active--
    }
  }
}
