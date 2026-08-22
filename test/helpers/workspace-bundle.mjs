import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

// Bundle the real entry point without starting a server or touching dist.
// Layout suites need Inter, while most interaction tests can omit the fonts.
export async function workspaceBundle({ fonts = false, production = false } = {}) {
  const { outputFiles } = await build({
    absWorkingDir: fileURLToPath(new URL('../..', import.meta.url)),
    entryPoints: ['src/main.tsx'],
    loader: { '.woff2': fonts ? 'dataurl' : 'empty' },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    ...(production && { minify: true, define: { 'process.env.NODE_ENV': '"production"' } }),
  })
  return (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
}
