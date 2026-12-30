export type ComponentInput = ({ project: unknown } | { space: string }) & {
  state: unknown
  event: null | { id: string; value: string | boolean }
  now: number
}

// Allow for a cold download on first use. Once the VM is ready, this watchdog
// also covers work that may not reach a QuickJS interrupt check.
const startupMs = 8000
const watchdogMs = 1000

function start() {
  try {
    return new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
  } catch {
    throw new Error('The browser could not start the component worker.')
  }
}

export function createComponentRuntime() {
  let worker: Worker | undefined
  let cancel: (() => void) | undefined
  let disposed = false
  let timed = false

  function stop() {
    worker?.terminate()
    worker = undefined
  }

  return {
    get timed() {
      return timed
    },
    async run(source: string, input: ComponentInput): Promise<unknown> {
      if (disposed) throw new Error('Component closed.')
      if (cancel) throw new Error('Component is already rendering.')
      if (!source.trim() || source.length > 64000) throw new Error('Invalid component source.')
      const data = JSON.stringify(input)
      if (data.length > 256000) throw new Error('Component input is too large.')

      const cold = !worker
      const active = (worker ??= start())
      return new Promise((resolve, reject) => {
        const timeout = () => fail('Component exceeded its time limit.')
        let timer = setTimeout(timeout, cold ? startupMs : watchdogMs)
        function release() {
          clearTimeout(timer)
          active.onmessage = active.onerror = active.onmessageerror = null
          cancel = undefined
        }
        function fail(message: string) {
          release()
          stop()
          reject(new Error(message))
        }
        cancel = () => fail('Component closed.')
        active.onerror = (event) => {
          event.preventDefault()
          fail('The component worker stopped unexpectedly.')
        }
        active.onmessageerror = () => fail('Could not read component output.')
        active.onmessage = ({ data: reply }) => {
          if (reply.ready) {
            clearTimeout(timer)
            timer = setTimeout(timeout, watchdogMs)
            return
          }
          if (reply.error) return fail(reply.error)
          try {
            const { result, timed: usesClock } = JSON.parse(reply.json)
            timed = usesClock === true
            if (!result || !Object.hasOwn(result, 'state') || !Object.hasOwn(result, 'view'))
              return fail('Component must return an object with state and view.')
            release()
            resolve(result)
          } catch {
            fail('Invalid component output.')
          }
        }
        try {
          active.postMessage({ source, data })
        } catch {
          fail('Could not send component input.')
        }
      })
    },
    dispose() {
      disposed = true
      if (cancel) cancel()
      else stop()
    },
  }
}
