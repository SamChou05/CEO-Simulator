import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { demo } from '../server/demo.mjs'

async function fixture(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for the Team map')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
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
        import {TeamMap} from './src/office/TeamMap'
        const root = createRoot(document.getElementById('root'))
        window.opened = []
        window.show = ([p, accounts]) => flushSync(() => root.render(
          <TeamMap p={p} accounts={accounts} motion={false} open={panel => window.opened.push(panel)}/>
        ))
      `,
    },
    loader: { '.woff2': 'dataurl' },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 1100, height: 760 } })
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
  const show = (...args) =>
    page.evaluate(async (args) => {
      window.show(args)
      await document.fonts.ready
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    }, args)
  return { page, show }
}

test('Map keeps approval and live work visible alongside independent queue and project pauses', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, show } = app
  const p = demo()
  p.demo = false
  p.cwd = '/fixture/orbit'
  p.paused = true
  const agent = p.workers[0]
  const task = p.tasks.find((row) => row.worker === agent.id)
  task.title = 'Check the compatibility of the latest release with all existing integrations'
  task.status = 'blocked'
  agent.queuePaused = true
  agent.accountId = 'studio'
  agent.run = { task: task.id, turn: 'current', settings: { model: 'gpt-5.3-codex', effort: 'high' } }
  p.issues = [
    { id: 'consent', task: task.id, worker: agent.id, kind: 'permission', title: 'Approve command' },
  ]
  const accounts = [
    { id: 'studio', name: 'Studio West Engineering', provider: 'codex', online: true, signedIn: true },
  ]
  const card = page.getByRole('button', { name: 'Focus ' + agent.name, exact: true })
  const badge = card.locator('.map-card-pause')
  const work = page.locator('.mi-work')
  const description = () => card.getAttribute('aria-description')
  for (const width of [910, 320]) {
    if (width === 320) await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
    await page.setViewportSize({ width, height: 720 })
    await show(p, accounts)
    await card.press('Enter')
    await work.waitFor()
    assert.match(await description(), /Needs you · Queue paused · Project paused/)
    assert.match(await description(), /Studio West Engineering · Current turn · gpt-5.3-codex/)
    assert.equal(await badge.getAttribute('title'), 'Queue paused · Project paused')
    assert.match(await work.innerText(), /Queue paused · Project paused · New turns wait/)
    assert.match(await work.innerText(), /Needs you/)
    assert.ok(await work.locator('.mi-wait').isVisible())
    assert.ok(await work.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    assert.ok(
      await card.evaluate((el) => {
        const box = (selector) => el.querySelector(selector).getBoundingClientRect()
        const icon = box('.map-card-pause')
        return (
          icon.width > 0 &&
          icon.left >= box('.map-card-task').right &&
          icon.bottom <= box('.map-card-head').top &&
          box('.map-card-account').bottom <= box('.model-hint').top &&
          el.scrollWidth <= el.clientWidth &&
          el.scrollHeight <= el.clientHeight
        )
      }),
      'pause, task and model fit at ' + width,
    )
    await work.locator('.mi-wait').press('Enter')
    assert.deepEqual(await page.evaluate(() => window.opened.pop()), { kind: 'issue', id: 'consent' })
    if (width === 910) await card.press('Enter')
  }

  p.paused = false
  p.issues = []
  task.status = 'working'
  await show(p, accounts)
  assert.match(await description(), /Working · Queue paused/)
  assert.doesNotMatch(await work.innerText(), /Project paused/)
  p.paused = true
  agent.queuePaused = false
  agent.run = { delivery: 'message', turn: 'next' }
  await show(p, accounts)
  assert.match(await description(), /Reviewing message · Team lead · Working · Project paused/)
  assert.match(await work.innerText(), /Project paused · New turns wait/)
  assert.doesNotMatch(await work.innerText(), /Queue paused/)
  agent.queuePaused = true
  p.activityStale = true
  await show(p, accounts)
  assert.match(await description(), /Offline/)
  assert.doesNotMatch(await description(), /paused/i)
  assert.equal(await badge.count(), 0)
  assert.doesNotMatch(await work.innerText(), /paused/i)
  p.activityStale = false
  delete agent.run
  task.status = 'queued'
  await show(p, accounts)
  assert.match(await description(), /Queued · Queue paused · Project paused/)
  assert.equal(await card.locator('.map-card-state').textContent(), 'Paused')
  agent.queuePaused = p.paused = false
  await show(p, accounts)
  assert.equal(await badge.count(), 0)
  assert.equal(await card.locator('.map-card-state').textContent(), 'Queued')
  assert.doesNotMatch(await work.innerText(), /paused/i)
})
