import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'

// Exercise the real map up to the composer boundary. No server or provider runs.
test('Map connects an exact pair by dragging, tapping or keyboard and drops stale selections', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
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
        import {missionScope} from './src/missions/scope'
        const root = createRoot(document.getElementById('root'))
        window.opened = []
        window.show = ([p, mission]) => flushSync(() => root.render(
          <TeamMap p={p} scope={missionScope(p, mission)} motion={false} open={panel=>window.opened.push(panel)}/>
        ))
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({
    offline: true,
    hasTouch: true,
    viewport: { width: 1200, height: 780 },
  })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  t.after(() => assert.deepEqual(errors, []))
  await page.setContent(
    '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<body style="margin:0"><div id="root" class="desk-space" style="height:100dvh"></div>',
  )
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })

  const p = makeProject('Garden', '/fixture', 'main')
  p.workers = ['agent-111111', 'agent-222222', 'analyst'].map((id, skin) => ({
    id,
    name: skin < 2 ? 'Ivy' : 'Analyst',
    role: 'Engineer',
    skin,
    chat: [],
    provider: skin < 2 ? 'codex' : 'claude',
  }))
  p.tasks = p.workers.map((w) => ({
    id: 'task-' + w.id,
    title: 'Check changes',
    status: 'completed',
    worker: w.id,
    deps: [],
  }))
  p.missions = [{ id: 'review', at: 1, name: 'Review', steps: p.tasks.map((t) => ({ task: t.id })) }]
  const [first, second] = p.workers
  const show = (mission) => page.evaluate((args) => window.show(args), [p, mission])
  const opened = () => page.evaluate(() => window.opened.splice(0))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const port = (w) => page.locator(`[data-worker="${w.id}"] > .map-connect-port`)
  const card = (w) => page.locator(`[data-worker="${w.id}"] .map-card-focus`)
  const draft = (a, b) => ({ kind: 'message', worker: a.id, source: b.id })
  const arrow = page.locator('.map-connect-preview > path[d]')
  const drag = async () => {
    await port(first).hover()
    await page.mouse.down()
    const box = await card(second).boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 })
    await arrow.waitFor()
    await button('Connect to Ivy · 222222').waitFor()
    assert.equal(await port(second).getAttribute('data-hover'), 'true')
    assert.match(await arrow.getAttribute('marker-end'), /url\(#/)
    assert.equal(await arrow.evaluate((el) => getComputedStyle(el).fill), 'none')
    assert.deepEqual(await opened(), [])
  }
  await show()
  await button('Connect from Ivy · 111111').waitFor()
  assert.equal(await port(p.workers[2]).count(), 0)
  await button('Connect').press('Enter')
  await page.getByText('Choose sender', { exact: true }).waitFor()
  assert.ok(await port(first).evaluate((el) => document.activeElement === el))
  await page.keyboard.press('Escape')
  await button('Connect').click()
  await card(first).click()
  await page.getByText('Choose recipient for Ivy · 111111', { exact: true }).waitFor()
  await button('Cancel').click()
  await button('Connect').click()
  await card(second).press('Enter')
  await card(first).press('Space')
  assert.deepEqual(await opened(), [draft(second, first)])
  await drag()
  await page.mouse.up()
  await arrow.waitFor({ state: 'detached' })
  assert.deepEqual(await opened(), [draft(first, second)])

  await drag()
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await arrow.waitFor({ state: 'detached' })
  await button('Connect from Ivy · 111111').waitFor()
  assert.deepEqual(await opened(), [])

  // A fresh snapshot can arrive between pointer down and drop.
  await drag()
  second.accountId = 'work'
  await show()
  await page.mouse.up()
  assert.deepEqual(await opened(), [])
  await button('Connect from Ivy · 111111').click()
  await button('Connect to Ivy · 222222').waitFor()
  await show('review')
  await button('Connect from Ivy · 111111').waitFor()
  assert.deepEqual(await opened(), [])

  await port(second).press('Enter')
  first.chat.push({ role: 'agent', text: 'A status update', id: 'update', at: 2 })
  await show('review')
  await button('Connect to Ivy · 111111').press('Space')
  assert.deepEqual(await opened(), [draft(second, first)])
  await port(first).press('Space')
  await port(first).press('Enter')
  assert.deepEqual(await opened(), [])

  await page.setViewportSize({ width: 320, height: 680 })
  await port(first).tap()
  await card(second).tap()
  assert.deepEqual(await opened(), [draft(first, second)])
  await port(first).click()
  first.archived = true
  await show()
  assert.equal(await page.locator('.map-connect-port').count(), 0)
  assert.deepEqual(await opened(), [])
})
