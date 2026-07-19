import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const source = await readFile(new URL('../src/office/layout.ts', import.meta.url), 'utf8')
const { deskLayout, fittedRoom } = await import(
  'data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source))
)

const phone = { width: 390, height: 784 }
const desktop = { width: 924, height: 833 }
const staff = (n) => Array.from({ length: n }, (_, i) => ({ id: 'w' + i }))
const fit = (workers, size, options = {}) =>
  deskLayout(workers, {
    size,
    space: size,
    fitting: true,
    both: false,
    scale: 1,
    position: () => assert.fail('Unexpected default position'),
    ...options,
  })

test('dense Fit reserves the entire label and the protruding review button', () => {
  for (const count of [9, 12, 15]) {
    for (const both of [false, true]) {
      const grid = fittedRoom(phone, count, both)
      const slot = grid.position(0)
      const expected = fit(staff(count), phone, { both })
      // The first two cases only clip the phone action area, without
      // intersecting any part of the desk. The third overlaps the label.
      for (const [dx, dy] of [
        [grid.w + 2, 0],
        [0, grid.h + 2],
        [0, grid.h - 10],
      ]) {
        const workers = staff(count)
        const index = dx ? 1 : 3
        workers[index].pos = {
          x: ((slot.x + dx) * 100) / grid.space.width,
          y: ((slot.y + dy) * 100) / grid.space.height,
        }
        const saved = structuredClone(workers)
        const result = fit(workers, phone, { both })
        assert.deepEqual(result.coords, expected.coords)
        assert.deepEqual(workers, saved)
      }
    }
  }
})

test('Fit also repairs a small full-size office, while manual zoom and safe layouts honor saved desks', () => {
  const workers = staff(2)
  const pos = { x: 25, y: 40 }
  workers[0].pos = pos
  workers[1].pos = { ...pos }
  const fixed = fit(workers, desktop)
  const grid = fittedRoom(desktop, 2, false)
  assert.deepEqual([...fixed.coords.values()], [grid.position(0), grid.position(1)])
  const manual = fit(workers, desktop, { fitting: false })
  assert.deepEqual(manual.coords.get('w0'), manual.coords.get('w1'))
  workers[1].pos = { x: 65, y: 44 }
  const safe = fit(workers, desktop)
  assert.equal(safe.compact, undefined)
  assert.deepEqual(safe.coords.get('w0'), manual.coords.get('w0'))
  assert.equal(safe.coords.get('w1').x, desktop.width * 0.65)
  const crossing = fit(workers, desktop, { drag: { id: 'w0', pos: workers[1].pos } })
  assert.deepEqual(crossing.coords.get('w0'), safe.coords.get('w1'))
  assert.deepEqual(crossing.coords.get('w1'), safe.coords.get('w1'))
})

test('fitted desks keep labels clear of the toolbar without moving the saved edge position', () => {
  const workers = staff(1)
  workers[0].pos = { x: 100, y: 100 }
  const layout = fit(workers, desktop, { both: true })
  assert.ok(layout.coords.get('w0').y + layout.h / 2 <= layout.stage.height - 68)
  assert.deepEqual(workers[0].pos, { x: 100, y: 100 })
})

test('the recovery grid uses spare wall space before pushing phone controls below the viewport', () => {
  const size = { width: 320, height: 597 }
  const workers = staff(15)
  workers[0].pos = workers[14].pos = { x: 50, y: 50 }
  const { coords, stage, h } = fit(workers, size, { both: true })
  assert.deepEqual(stage, size)
  assert.ok(coords.get('w0').y - h / 2 >= 5)
  assert.ok(coords.get('w14').y + h / 2 <= size.height - 68)
})

async function officePage(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium to test Office Fit')
    return
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import {createRoot} from 'react-dom/client'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import {Office} from './src/Office'
        import {useSettings} from './src/preferences'
        const root=createRoot(document.getElementById('root'))
        window.actions=[]
        function App({p}){
          const ui=useSettings()
          return <Office p={p} ui={ui} focusMode={false} toggleFocus={()=>{}}
            open={panel=>window.actions.push(panel)} act={async(type,data)=>window.actions.push({type,data})}/>
        }
        window.render=p=>root.render(<App p={p}/>)
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  const html =
    '<!doctype html><meta name="viewport" content="width=device-width">' +
    '<style>' +
    output('.css') +
    'body{margin:0}#root{display:flex;height:100dvh}</style><div id="root"></div><script>' +
    output('.js') +
    '</script>'
  const page = await browser.newPage({ offline: true, viewport: desktop, hasTouch: true })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  t.after(() => assert.deepEqual(errors, []))
  page.setDefaultTimeout(3500)
  const url = 'http://127.0.0.1:49013/'
  await page.route('**/*', (r) =>
    r.request().url() === url ? r.fulfill({ contentType: 'text/html', body: html }) : r.abort(),
  )
  await page.goto(url)
  return page
}

test('resizing a saved office keeps both controls reachable, restores positions and permits dragging', async (t) => {
  const page = await officePage(t)
  if (!page) return
  const workers = staff(9).map((w, i) => ({
    ...w,
    name: i === 2 ? 'Cleo' : 'Agent ' + i,
    role: 'Engineer',
    skin: i % 5,
    chat: [],
  }))
  // A free slot in the desktop’s fourth column coincides with the ninth
  // default desk in the phone’s three-column grid.
  workers[2].pos = { x: (100 * 5) / 6, y: 79 }
  const p = {
    id: 'fit',
    workers,
    tasks: [],
    messages: [],
    events: [],
    issues: [{ worker: 'w2', id: 'review', title: 'Review tax rounding', kind: 'review' }],
  }
  await page.evaluate((p) => window.render(p), p)
  const centers = async (size) => {
    await page.setViewportSize(size)
    await page.waitForFunction(({ width, height }) => {
      const stage = document.querySelector('.pan > div')
      return (
        stage?.offsetWidth === width &&
        stage.offsetHeight === height &&
        stage.querySelectorAll('.station').length === 9
      )
    }, size)
    return page.locator('.station').evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect()
        for (const target of el.querySelectorAll('.worker-tag,.thought')) {
          const b = target.getBoundingClientRect()
          const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)
          if (!target.contains(hit)) throw new Error('Masked control: ' + target.outerHTML.slice(0, 150))
        }
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      }),
    )
  }
  const actions = () => page.evaluate(() => window.actions.splice(0))
  const original = await centers(desktop)
  assert.ok(Math.abs(original[2].x - (desktop.width * 5) / 6) < 1)
  await centers({ width: 801, height: 839 })
  const fitted = await centers(phone)
  await page.getByTitle('Zoom in').click()
  await page.getByTitle('Fit to view').click()
  assert.deepEqual(await centers(phone), fitted)
  assert.deepEqual(await actions(), [])
  await page.getByRole('button', { name: /Open Cleo/ }).tap()
  await page.getByRole('button', { name: /Review tax rounding/ }).tap()
  assert.deepEqual(await actions(), [
    { kind: 'thread', id: 'w2' },
    { kind: 'issue', id: 'review' },
  ])
  assert.deepEqual(await centers(desktop), original)

  // Drag from the visible grid slot after a collision.
  const before = await centers(phone)
  const { x, y } = before[2]
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x - 12, y, { steps: 4 })
  await page.locator('.station.dragging').waitFor()
  const during = await centers(phone)
  assert.ok(Math.abs(during[2].x - (x - 12)) < 1)
  assert.deepEqual(during[8], before[8])
  await page.mouse.up()
  await page.locator('.station.dragging').waitFor({ state: 'detached' })
  const moves = await actions()
  assert.equal(moves.length, 1)
  assert.equal(moves[0].type, 'move')
  assert.equal(moves[0].data.id, 'w2')
  assert.ok(Math.abs((moves[0].data.x * phone.width) / 100 - (x - 12)) < 1)
  assert.ok(Math.abs((moves[0].data.y * phone.height) / 100 - y) < 1)
})
