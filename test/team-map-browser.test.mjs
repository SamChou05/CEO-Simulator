import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { demo as makeDemo } from '../server/demo.mjs'

async function fixture(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium for Team map checks')
    return
  }
  t.after(() => browser.close())
  const bundle = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import {createRoot} from 'react-dom/client'
        import {flushSync} from 'react-dom'
        import '@fontsource-variable/inter/index.css'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import './src/office.css'
        import {TeamMap} from './src/office/TeamMap'
        const root = createRoot(document.getElementById('root'))
        window.opened = []
        window.show = (p, motion=false) => flushSync(() => root.render(
          <TeamMap p={p} motion={motion} open={panel => window.opened.push(panel)}/>
        ))
      `,
    },
    loader: { '.woff2': 'dataurl' },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const output = (ext) => bundle.outputFiles.find((file) => file.path.endsWith(ext)).text
  const page = await browser.newPage({ viewport: { width: 1100, height: 760 } })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', (route) => route.abort())
  await page.setContent(
    '<!doctype html><meta name="viewport" content="width=device-width">' +
      '<body style="margin:0"><div id="root" class="desk-space"></div>',
  )
  await page.addStyleTag({ content: output('.css') + '#root{display:flex;width:100%;height:100dvh}' })
  await page.addScriptTag({ content: output('.js') })
  const p = makeDemo()
  await page.evaluate(async (project) => {
    window.show(project)
    await document.fonts.ready
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
  }, p)
  const map = page.locator('.team-map[aria-label="Team map"]')
  await map.waitFor()
  const opened = () => page.evaluate(() => window.opened.splice(0))
  return { p, page, map, opened, errors }
}

// Four Atlas delegations share their routes with messages. The fifth work
// route is Pip's dependency, while Fern's handoff to Nova has no work edge.
const shared = ['Atlas Bolt', 'Atlas Fern', 'Atlas Nova', 'Atlas Pip']
const routes = {
  All: [...shared, 'Bolt Pip', 'Fern Nova'],
  Work: [...shared, 'Bolt Pip'],
  Messages: [...shared, 'Fern Nova'],
}

function pair(map, endpoints) {
  const [a, b] = endpoints.split(' ')
  const name = new RegExp(`(?=.*\\b${a}\\b)(?=.*\\b${b}\\b)`)
  return map.locator('.team-map-link').and(map.getByRole('button', { name }))
}

const filter = (map, name) => map.getByRole('button', { name, exact: true })

async function checkRoutes(map, selected, expected = routes[selected]) {
  for (const name of Object.keys(routes))
    assert.equal(await filter(map, name).getAttribute('aria-pressed'), String(name === selected))
  const paths = await map
    .locator('.team-map-lines .team-map-hit')
    .evaluateAll((rows) => rows.map((path) => (path.getTotalLength() > 0 ? path.getAttribute('d') : null)))
  assert.equal(paths.length, expected.length)
  assert.ok(paths.every(Boolean))
  assert.equal(new Set(paths).size, paths.length)
  assert.equal(await map.locator('.team-map-link').count(), expected.length)
  for (const endpoints of expected)
    assert.ok(await pair(map, endpoints).isVisible(), `${selected} should connect ${endpoints}`)
}

test('Team map filters real Orbit routes and opens their exact records', { timeout: 30000 }, async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { p, page, map, opened, errors } = app
  const cards = map.locator('.map-card')
  assert.equal(await cards.count(), p.workers.length)
  for (const w of p.workers) {
    const card = cards.filter({ has: page.getByRole('button', { name: `Focus ${w.name}`, exact: true }) })
    assert.ok(
      await card.getByRole('button', { name: `Open ${w.name} conversation`, exact: true }).isVisible(),
    )
  }
  await checkRoutes(map, 'All')
  for (const name of ['Work', 'Messages', 'All']) {
    await filter(map, name).press('Space')
    await checkRoutes(map, name)
  }
  assert.deepEqual(await opened(), [])

  const inspector = map.locator('.team-map-inspector')
  const issue = p.issues.find((row) => row.worker === 'Bolt')
  const focus = cards.getByRole('button', { name: 'Focus Bolt', exact: true })
  // Reach a card using real tab stops, including when route labels come first.
  const focused = () => focus.evaluate((el) => el === document.activeElement)
  const stops = await map.getByRole('button').count()
  for (let i = 0; i < stops && !(await focused()); i++) await page.keyboard.press('Tab')
  assert.ok(await focused())
  await page.keyboard.press('Enter')
  assert.equal(await focus.getAttribute('aria-pressed'), 'true')
  await inspector.getByText('Bolt', { exact: true }).waitFor()
  await checkRoutes(map, 'All', ['Atlas Bolt', 'Bolt Pip'])
  assert.deepEqual(await opened(), [])
  await inspector.getByRole('button', { name: /^Review question/ }).press('Enter')
  await cards.getByRole('button', { name: 'Open Bolt conversation' }).press('Enter')
  assert.deepEqual(await opened(), [
    { kind: 'issue', id: issue.id },
    { kind: 'thread', id: 'Bolt' },
  ])
  const clear = inspector.getByRole('button', { name: 'Clear selection' })
  await clear.click()
  assert.equal(await focus.getAttribute('aria-pressed'), 'false')

  // One line represents two independent destinations. Selecting it must
  // reveal both records without navigating until a specific row is chosen.
  const nova = p.tasks.find((task) => task.worker === 'Nova')
  const note = p.messages.find((message) => message.from === 'Atlas' && message.to === 'Nova')
  const link = pair(map, 'Atlas Nova')
  await link.click()
  assert.equal(await link.getAttribute('aria-pressed'), 'true')
  await inspector.getByRole('heading', { name: 'Connection details' }).waitFor()
  assert.deepEqual(await opened(), [])
  await inspector.getByRole('button', { name: /Atlas delegated to Nova/ }).click()
  await inspector.getByRole('button', { name: /Atlas → Nova/ }).click()
  assert.deepEqual(await opened(), [
    { kind: 'task', id: nova.id },
    { kind: 'message', id: note.id },
  ])
  await page.keyboard.press('Escape')
  await checkRoutes(map, 'All')
  assert.equal(await link.getAttribute('aria-pressed'), 'false')

  await page.setViewportSize({ width: 320, height: 568 })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  await filter(map, 'Work').click()
  await cards.getByRole('button', { name: 'Focus Pip', exact: true }).click()
  await checkRoutes(map, 'Work', ['Atlas Pip', 'Bolt Pip'])
  await inspector.getByRole('button', { name: /^Waiting for Bolt/ }).click()
  await inspector.getByRole('button', { name: 'Open thread', exact: true }).click()
  assert.deepEqual(await opened(), [
    { kind: 'issue', id: issue.id },
    { kind: 'thread', id: 'Pip' },
  ])
  // The graph may pan inside its own viewport. The page and inspector must fit.
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  assert.ok(
    await inspector.evaluate((el) => {
      const rect = el.getBoundingClientRect()
      return (
        rect.left >= -1 &&
        rect.right <= innerWidth + 1 &&
        rect.top >= -1 &&
        rect.bottom <= innerHeight + 1 &&
        el.scrollWidth <= el.clientWidth + 1
      )
    }),
  )
  assert.deepEqual(errors, [])
})

test('Only a newly confirmed delivery moves and the map follows the receipt', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { p, page, map, errors } = app
  await filter(map, 'Messages').click()
  // Compare updates within the same project and the same selected layer.
  p.demo = false
  const handoff = p.messages.find((m) => m.from === 'Fern' && m.to === 'Nova')
  const update = async (state) => {
    handoff.state = state
    return page.evaluate((project) => {
      window.show(project, true)
      return document.querySelectorAll('.team-map-lines .office-traffic').length
    }, p)
  }
  const link = pair(map, 'Fern Nova')
  assert.equal(await update('sent'), 0)
  assert.match(await link.getAttribute('aria-label'), /Sent/)
  assert.equal(await update('received'), 1)
  assert.match(await link.getAttribute('aria-label'), /Received/)
  assert.equal(await update('acted'), 0)
  assert.match(await link.getAttribute('aria-label'), /Acted on/)
  await filter(map, 'Work').click()
  await filter(map, 'Messages').click()
  assert.equal(await map.locator('.office-traffic').count(), 0)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  assert.equal(await update('sent'), 0)
  assert.equal(await update('received'), 0)
  await link.click()
  p.workers.find((w) => w.name === 'Fern').archived = true
  await update('received')
  assert.equal(await link.count(), 0)
  assert.equal(await map.getByRole('heading', { name: 'Connection details' }).count(), 0)
  assert.deepEqual(errors, [])
})

test('Resizing the map from desktop to laptop keeps agent cards and inspector in view', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { map, page } = app
  for (const height of [910, 648]) {
    await page.setViewportSize({ width: 1050, height })
    await page.waitForFunction(() => {
      const stage = document.querySelector('.team-map-stage')
      const viewport = document.querySelector('.team-map-viewport')
      return (
        stage.clientHeight === viewport.clientHeight &&
        viewport.getBoundingClientRect().bottom <= innerHeight + 1
      )
    })
    const bounds = await map
      .locator('.team-map-node, .team-map-link, .team-map-inspector')
      .evaluateAll((items) => items.map((el) => el.getBoundingClientRect().bottom))
    assert.equal(bounds.length, 12)
    assert.ok(bounds.every((bottom) => bottom <= height + 1))
  }
})
