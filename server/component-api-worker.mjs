import { parentPort, workerData } from 'node:worker_threads'
import { QuickJSFFI } from '@jitl/quickjs-singlefile-browser-release-sync/ffi'
import loadModule from '@jitl/quickjs-singlefile-browser-release-sync/emscripten-module'
import { newQuickJSWASMModuleFromVariant, Scope } from 'quickjs-emscripten-core'

// The guest never receives host functions, references, imports or message
// ports. Only JSON strings cross the WASM boundary. Capture intrinsics before
// loading the generated source, and never dump guest exceptions to the host.
const bridge = `(() => {
  const {parse,stringify}=JSON
  const finite=Number.isFinite
  const prototype=Object.prototype
  const getPrototype=Object.getPrototypeOf
  const isArray=Array.isArray
  return (handle,input) => {
    const result=handle(parse(input))
    try{
      const json=stringify(result,(_,value)=>{
        if(value===null)return value
        switch(typeof value){
          case 'string':
          case 'boolean':return value
          case 'number':if(finite(value))return value
            break
          case 'object':
            if(isArray(value)||getPrototype(value)===prototype||getPrototype(value)===null)return value
        }
        throw null
      })
      return json.length<=64000 ? json : null
    }catch{return false}
  }
})()`

function run(engine, { source, input }) {
  return Scope.withScope((scope) => {
    const vm = scope.manage(engine.newContext())
    vm.runtime.setMemoryLimit(16 * 1024 * 1024)
    vm.runtime.setMaxStackSize(256 * 1024)
    const deadline = performance.now() + 200
    const expired = () => performance.now() >= deadline
    vm.runtime.setInterruptHandler(expired)
    const invoke = scope.manage(vm.evalCode(bridge, 'bridge.js', { type: 'global', strict: true }))
    if (invoke.error) return { error: 'failed' }
    const data = scope.manage(vm.newString(input))
    const fn = scope.manage(vm.evalCode(source + '\n;handle', 'api.js', { type: 'global', strict: true }))
    if (expired()) return { error: 'timeout' }
    if (fn.error || vm.typeof(fn.value) !== 'function') return { error: 'syntax' }
    const output = scope.manage(vm.callFunction(invoke.value, vm.undefined, fn.value, data))
    if (expired()) return { error: 'timeout' }
    if (output.error) return { error: 'runtime' }
    if (vm.typeof(output.value) === 'boolean') return { error: 'result' }
    if (vm.typeof(output.value) !== 'string') return { error: 'size' }
    return { json: vm.getString(output.value) }
  })
}

try {
  const engine = await newQuickJSWASMModuleFromVariant({
    type: 'sync',
    importFFI: async () => QuickJSFFI,
    importModuleLoader: async () => loadModule,
  })
  parentPort.postMessage(run(engine, workerData))
} catch {
  parentPort.postMessage({ error: 'failed' })
}
