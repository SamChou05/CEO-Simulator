// Standalone, offline, production-mode benchmark. Run with node test/map-scale.mjs.
// Report medians, never assert a time budget on a shared machine.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { demo } from '../server/demo.mjs'

function team(count, history) {
  const workers = Array.from({ length: count }, (_, i) => ({
    id: 'w' + i,
    name: 'Peer ' + i,
    role: 'Reviewer',
    skin: i % 8,
    chat: [],
  }))
  const messages = []
  for (let i = 0; i < count; i++)
    for (let j = i + 1; j < count; j++) {
      // Each agent talks to adjacent teammates plus a reviewer four seats
      // away in the middle fixture. The stress case connects every pair.
      if (history === 'chain' && j !== i + 1) continue
      if (history === 'review' && ![1, 4, count - 1, count - 4].includes(j - i)) continue
      for (let k = 0; k < (history === 'chain' ? 1 : 3); k++) {
        messages.push({
          id: 'm' + messages.length,
          from: workers[k % 2 ? j : i].id,
          to: workers[k % 2 ? i : j].id,
          kind: 'message',
          text: 'Review the current change',
          state: 'received',
          at: 1 + messages.length,
        })
      }
    }
  return {
    ...demo(),
    id: 'scale-' + count + '-' + history,
    events: [],
    issues: [],
    missions: [],
    tasks: [],
    workers,
    messages,
  }
}

const bundle = await build({
  stdin: {
    loader: 'tsx',
    resolveDir: fileURLToPath(new URL('..', import.meta.url)),
    contents: `
    import {createRoot} from 'react-dom/client'
    import {flushSync} from 'react-dom'
    import './src/style.css'
    import './src/workspace.css'
    import './src/themes.css'
    import {TeamMap} from './src/office/TeamMap'
    import {mapLayout,mapRoutes} from './src/office/mapLayout'
    import {mapPairs} from './src/office/mapPairs'
    import {moveCard} from './src/office/mapArrangeLayout'
    const root=createRoot(document.getElementById('root'))
    window.show=p=>{
      flushSync(()=>root.render(<TeamMap p={p} motion={false} open={panel=>window.opened={project:p.id,panel}}/>))
      const canvas=document.querySelector('.team-map-viewport')
      const base=mapLayout(p.workers.map(w=>w.id),{width:canvas.clientWidth,height:canvas.clientHeight})
      const pairs=mapPairs(p,'All')
      window.route=()=>{
        const a=base.nodes[0]
        return mapRoutes(pairs,moveCard(base,a.id,{x:a.x+26,y:a.y+9}))
      }
    }`,
  },
  define: { 'process.env.NODE_ENV': '"production"' },
  jsx: 'automatic',
  bundle: true,
  minify: true,
  write: false,
  outdir: 'memory',
})
const output = (ext) => bundle.outputFiles.find((f) => f.path.endsWith(ext)).text
function median(values) {
  const sorted = values.sort((a, b) => a - b)
  const mid = Math.floor(values.length / 2)
  return Number(((sorted[mid] + sorted[values.length - 1 - mid]) / 2).toFixed(2))
}
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ offline: true, viewport: { width: 1360, height: 880 } })
  page.setDefaultTimeout(12000)
  await page.route('**/*', (r) =>
    r.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><body style="margin:0"><div id="root" class="desk-space" style="height:100dvh"></div>',
    }),
  )
  await page.goto('https://scale.invalid/')
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const results = []
  for (const n of [10, 20, 40])
    for (const history of ['chain', 'review', 'all pairs']) {
      const project = team(n, history)
      await page.evaluate((p) => window.show(p), project)
      const pairs = history === 'chain' ? n - 1 : history === 'review' ? n * 2 : (n * (n - 1)) / 2
      assert.equal(await page.locator('.team-map-hit').count(), pairs)
      assert.equal(await page.locator('.mi-row').count(), pairs)
      const geometry = await page.evaluate(() => {
        const times = []
        for (let i = 0; i < 13; i++) {
          const start = performance.now()
          for (let j = 0; j < 3; j++) window.route()
          if (i > 2) times.push((performance.now() - start) / 3)
        }
        return times
      })
      const grip = await button('Move Peer 0').boundingBox()
      const x = grip.x + grip.width / 2,
        y = grip.y + grip.height / 2
      await page.mouse.move(x, y)
      await page.mouse.down()
      // Input-to-commit excludes automation time. Intervals between drag
      // commits also include browser scheduling and pointer dispatch.
      await page.evaluate(() => {
        const costs = { drag: [], zoom: [], frames: [], layer: [] }
        let move = 0,
          zoom = 0,
          layer = 0,
          previous = 0
        const target = document.querySelector('[data-worker="w0"]')
        const stage = document.querySelector('.team-map-stage')
        const layers = document.querySelector('.team-map-tabs')
        const observer = new MutationObserver((rows) => {
          const now = performance.now()
          if (move && rows.some((row) => row.target === target)) {
            costs.drag.push(now - move)
            if (previous) costs.frames.push(now - previous)
            previous = now
            move = 0
          }
          if (zoom && rows.some((row) => row.target === stage)) {
            costs.zoom.push(now - zoom)
            zoom = 0
          }
          if (layer && rows.some((row) => row.attributeName === 'aria-pressed')) {
            costs.layer.push(now - layer)
            layer = 0
          }
        })
        observer.observe(target, { attributes: true, attributeFilter: ['style'] })
        observer.observe(stage, { attributes: true, attributeFilter: ['style'] })
        observer.observe(layers, { subtree: true, attributes: true, attributeFilter: ['aria-pressed'] })
        const onMove = () => (move = performance.now())
        const onKey = () => (zoom = performance.now())
        const onLayer = () => (layer = performance.now())
        document.addEventListener('pointermove', onMove, true)
        document.addEventListener('keydown', onKey, true)
        layers.addEventListener('click', onLayer, true)
        window.stopTiming = () => {
          observer.disconnect()
          document.removeEventListener('pointermove', onMove, true)
          document.removeEventListener('keydown', onKey, true)
          layers.removeEventListener('click', onLayer, true)
          return costs
        }
      })
      await page.mouse.move(x + 54, y + 27, { steps: 18 })
      await page.mouse.up()
      await button('Reset layout').waitFor()
      const canvas = page.getByRole('region', { name: 'Map canvas' })
      for (let i = 0; i < 6; i++) await canvas.press(i % 2 ? '-' : '+')
      // No work or rules in these histories. Opening message filters and
      // returning to All should leave every pair reachable in either view.
      for (let i = 0; i < 8; i++) {
        await button(i % 2 ? 'All' : 'Messages').click()
        assert.equal(await page.locator('.team-map-hit').count(), pairs)
      }
      const { drag, zoom, frames, layer } = await page.evaluate(() => window.stopTiming())
      const badges = await page.locator('.team-map-link').count()
      assert.ok(drag.length && zoom.length && frames.length)
      assert.equal(layer.length, 8)
      // Even on a saturated board, the oldest pair is reachable and opens
      // its latest receipt in the current project after map movement.
      const rows = page.locator('.mi-row')
      await rows.last().click()
      await rows.first().click()
      assert.deepEqual(await page.evaluate(() => window.opened), {
        project: project.id,
        panel: { kind: 'message', id: history === 'chain' ? 'm0' : 'm2' },
      })
      // Clearing a selection mounts every overview button. Measure through
      // browser layout here, since a DOM commit alone misses most of that work.
      const clear = button('Clear selection')
      const restore = []
      for (let i = 0; i < 5; i++) {
        if (i) await rows.first().click()
        await clear.evaluate((button) => {
          window.restoreMs = undefined
          button.addEventListener(
            'click',
            () => {
              const start = performance.now()
              const observer = new MutationObserver(() => {
                if (button.isConnected) return
                observer.disconnect()
                document.querySelector('.map-inspector').getBoundingClientRect()
                window.restoreMs = performance.now() - start
              })
              observer.observe(button.parentElement, { childList: true })
            },
            { once: true },
          )
        })
        await clear.click()
        assert.equal(await rows.count(), pairs)
        restore.push(await page.evaluate(() => window.restoreMs))
      }
      assert.ok(restore.every(Number.isFinite))
      results.push({
        agents: n,
        history,
        messages: project.messages.length,
        pairs,
        badges,
        geometryMs: median(geometry),
        dragMs: median(drag),
        stepMs: median(frames),
        zoomMs: median(zoom),
        layerMs: median(layer),
        clearLayoutMs: median(restore),
        moves: drag.length,
      })
    }
  console.table(results)
} finally {
  await browser.close()
}
