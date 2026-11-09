// Static imports keep the interpreter and embedded WASM in one local worker asset.
import { QuickJSFFI } from '@jitl/quickjs-singlefile-browser-release-sync/ffi'
import loadModule from '@jitl/quickjs-singlefile-browser-release-sync/emscripten-module'
import { newQuickJSWASMModuleFromVariant, Scope, type QuickJSWASMModule } from 'quickjs-emscripten-core'

let engine: QuickJSWASMModule | undefined

// Capture the JSON primitives in the guest before loading any component code.
// Reject lossy serializations. Never walk a guest object or a thrown value in
// the browser, and never give the guest a callback into the worker.
// Clock subscriptions follow actual access to props.now during a render.
const bridge = `(() => {
  const {parse, stringify} = JSON
  const finite = Number.isFinite
  const define = Object.defineProperty
  return (render, input) => {
    const props = parse(input)
    const now = props.now
    let timed = false
    define(props, 'now', {get() { timed = true; return now }, __proto__:null})
    const result = render(props)
    const json = stringify({__proto__:null, timed, result}, (_, v) => {
      const t = typeof v
      if (t === 'number' && !finite(v) || t === 'undefined' || t === 'function' || t === 'symbol') throw null
      return v
    })
    return json.length > 64000 ? null : json
  }
})()`

function evaluate(module: QuickJSWASMModule, source: string, data: string) {
  return Scope.withScope((scope) => {
    // The WASM module is shared between renders. Every call gets a new runtime
    // and realm, with no module loader, browser globals or pending work.
    const vm = scope.manage(module.newContext())
    vm.runtime.setMemoryLimit(8 * 1024 * 1024)
    vm.runtime.setMaxStackSize(64 * 1024)
    const deadline = performance.now() + 100
    vm.runtime.setInterruptHandler(() => performance.now() >= deadline)
    const invoke = scope.manage(vm.evalCode(bridge, 'bridge.js', { type: 'global', strict: true }))
    if (invoke.error) return { error: 'Could not prepare the component runtime.' }
    const input = scope.manage(vm.newString(data))
    const fn = scope.manage(
      vm.evalCode(source + '\n;render', 'component.js', { type: 'global', strict: true }),
    )
    if (performance.now() >= deadline) return { error: 'Component exceeded its time limit.' }
    if (fn.error || vm.typeof(fn.value) !== 'function')
      return { error: 'Check the component syntax and render function.' }
    const output = scope.manage(vm.callFunction(invoke.value, vm.undefined, fn.value, input))
    if (performance.now() >= deadline) return { error: 'Component exceeded its time limit.' }
    if (output.error) return { error: 'Component failed to render a JSON result within its limits.' }
    if (vm.typeof(output.value) !== 'string') return { error: 'Component output is too large.' }
    return { json: vm.getString(output.value) }
  })
}

self.onmessage = async ({ data: { source, data } }) => {
  if (!engine) {
    try {
      engine = await newQuickJSWASMModuleFromVariant({
        type: 'sync',
        importFFI: async () => QuickJSFFI,
        importModuleLoader: async () => loadModule,
      })
    } catch {
      self.postMessage({ error: 'The browser could not initialize the component runtime.' })
      return
    }
    self.postMessage({ ready: true })
  }
  try {
    self.postMessage(evaluate(engine, source, data))
  } catch {
    self.postMessage({ error: 'Component runtime failed. Try simplifying the component.' })
  }
}
