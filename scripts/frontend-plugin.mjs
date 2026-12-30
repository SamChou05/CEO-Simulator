import { buildSync } from 'esbuild'
import { fileURLToPath } from 'node:url'

// Ship the exact React reconciler used at build time as guest source data.
// No compiler, package manager or network connection is needed on the desktop.
export function frontendPlugin() {
  const id = 'virtual:relay-frontend-runtime'
  const entry = fileURLToPath(new URL('../src/frontends/guest.js', import.meta.url))
  return {
    name: 'relay-frontend-runtime',
    resolveId(name) {
      if (name === id) return '\0' + id
    },
    load(name) {
      if (name !== '\0' + id) return
      this.addWatchFile(entry)
      const { outputFiles } = buildSync({
        entryPoints: [entry],
        write: false,
        bundle: true,
        minify: true,
        format: 'iife',
        globalName: 'RelayRuntime',
        platform: 'browser',
        // React schedules passive cleanup after a subtree is removed. QuickJS
        // has no timer loop. Drain that work with the renderer's bounded queue.
        banner: { js: 'const relayJobs = []; const enqueueJob = fn => relayJobs.push(fn);' },
        define: { 'process.env.NODE_ENV': '"production"', setImmediate: 'enqueueJob' },
      })
      return 'export default ' + JSON.stringify(outputFiles[0].text)
    },
  }
}
