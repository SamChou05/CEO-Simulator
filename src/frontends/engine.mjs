import { QuickJSFFI } from '@jitl/quickjs-singlefile-browser-release-sync/ffi'
import loadModule from '@jitl/quickjs-singlefile-browser-release-sync/emscripten-module'
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core'
import { transform } from 'sucrase'

export async function startEngine(source, library) {
  if (typeof source !== 'string' || !source.trim() || source.length > 60000)
    throw Error('Use up to 60,000 characters of TSX.')
  const { code } = transform(source, {
    transforms: ['typescript', 'jsx'],
    production: true,
    jsxRuntime: 'classic',
  })
  const module = await newQuickJSWASMModuleFromVariant({
    type: 'sync',
    importFFI: async () => QuickJSFFI,
    importModuleLoader: async () => loadModule,
  })
  const vm = module.newContext()
  vm.runtime.setMemoryLimit(32 * 1024 * 1024)
  vm.runtime.setMaxStackSize(512 * 1024)
  let until = performance.now() + 1100
  vm.runtime.setInterruptHandler(() => performance.now() > until)
  const script = library + '\nconst React=RelayRuntime.React;\n' + code + '\n;RelayRuntime.start(Workspace)'
  const fn = vm.evalCode(script, 'workspace.js', { type: 'global', strict: true })
  if (fn.error || vm.typeof(fn.value) !== 'function') {
    fn.dispose()
    vm.dispose()
    throw Error('Could not load Workspace. Use a function named Workspace with no imports or exports.')
  }
  return {
    close() {
      fn.dispose()
      vm.dispose()
    },
    dispatch(event) {
      until = performance.now() + 300
      const input = vm.newString(JSON.stringify(event))
      const out = vm.callFunction(fn.value, vm.undefined, input)
      input.dispose()
      try {
        if (out.error || vm.typeof(out.value) !== 'string')
          throw Error(
            'The workspace failed to render within its limits. Check events, component names and hook usage.',
          )
        const data = vm.getString(out.value)
        if (data.length > 512000) throw Error('The workspace output is too large.')
        return data
      } finally {
        out.dispose()
      }
    },
  }
}
