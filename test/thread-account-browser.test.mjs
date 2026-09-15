import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

test('thread checkout and queue follow the assigned Codex account across connection changes', async (t) => {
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
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
        import {createRoot} from 'react-dom/client'
        import {flushSync} from 'react-dom'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import {Details} from './src/Details'
        const root = createRoot(document.querySelector('.modal'))
        window.show = (snapshot) => flushSync(() => root.render(
          <Details snapshot={snapshot} p={snapshot.projects[0]} panel={{kind:'thread', id:'qa'}}
            act={() => { throw Error('Unexpected action') }} open={() => {}} close={() => {}} />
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
    viewport: { width: 320, height: 640 },
    colorScheme: 'dark',
  })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setContent(
    '<div class="app"><div class="shade drawer panel-thread"><div class="modal"></div></div></div>',
  )
  const code = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.addStyleTag({ content: code('.css') })
  await page.addScriptTag({ content: code('.js') })

  const worker = { id: 'qa', name: 'June', skin: 1, role: 'QA', chat: [], nextSettings: { model: 'shared' } }
  const project = {
    id: 'p',
    name: 'Docs',
    branch: 'main',
    cwd: '/docs',
    workers: [worker],
    tasks: [],
    issues: [],
    messages: [],
    notes: [],
    events: [],
  }
  const primary = {
    id: 'default',
    name: 'Default',
    provider: 'codex',
    online: true,
    signedIn: true,
    models: [{ id: 'shared', name: 'Primary model' }],
  }
  const side = {
    ...primary,
    id: 'side',
    name: 'Studio',
    online: false,
    signedIn: false,
    models: [
      { id: 'shared', name: 'Studio model' },
      { id: 'active', name: 'Running model' },
    ],
  }
  const show = (accounts) =>
    page.evaluate((s) => window.show(s), {
      projects: [project],
      online: true,
      signedIn: true,
      models: primary.models,
      accounts,
    })
  const checkout = page.locator('.rd-checkout')
  const summary = checkout.locator('summary')
  const identity = checkout.locator('.rd-checkout-account')
  const fits = () =>
    checkout.evaluate(
      (el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth,
    )

  await show()
  assert.equal(await identity.count(), 0)
  assert.match(await summary.innerText(), /Primary model/)
  await show([primary, side])
  assert.equal(await identity.innerText(), 'Codex · Default')
  worker.accountId = 'side'
  await show([primary, side])
  assert.match(await identity.innerText(), /Codex · Studio\s*Offline/)
  assert.match(await summary.innerText(), /Model unknown/)
  assert.ok(await page.getByText('Queue an assignment', { exact: true }).isVisible())
  assert.ok(await fits())

  side.online = true
  project.tasks = [{ id: 'queued', title: 'Test checkout', worker: 'qa', status: 'queued', at: 1, deps: [] }]
  await show([primary, side])
  assert.match(await identity.innerText(), /Signed out/)
  assert.match(await summary.innerText(), /Model unknown/)
  assert.ok(await page.getByText('Sign in to Codex to run queued work.').isVisible())

  side.signedIn = true
  await show([primary, { ...side, models: undefined }])
  assert.equal(await identity.innerText(), 'Codex · Studio')
  assert.match(await summary.innerText(), /Model unknown/)
  assert.equal(await page.getByText('Sign in to Codex to run queued work.').count(), 0)

  side.name = 'Studio'.repeat(14)
  worker.run = { key: 'run', turn: 'turn', settings: { model: 'active' } }
  await show([primary, side])
  assert.match(await summary.innerText(), /Running model/)
  assert.ok(await fits())
  await summary.press('Enter')
  assert.match(await checkout.innerText(), /Current turn\s*active.*Next turn\s*shared/s)
  assert.ok(await identity.locator('.rd-ellipsis').evaluate((el) => el.scrollWidth <= el.clientWidth))
  assert.ok(await fits())
  await summary.press('Enter')

  delete worker.run
  await show([primary])
  assert.match(await identity.innerText(), /Account unavailable/)
  assert.match(await summary.innerText(), /Model unknown/)
  assert.doesNotMatch(await summary.innerText(), /Primary model/)
  assert.ok(await page.getByText(/Codex account to be restored/).isVisible())
  await show([primary, side])
  assert.equal(await page.getByText(/Codex account to be restored/).count(), 0)
  assert.match(await summary.innerText(), /Studio model/)
  project.demo = true
  await show([primary, side])
  assert.equal(await identity.count(), 0)
  assert.match(await summary.innerText(), /Demo/)
  assert.deepEqual(errors, [])
})
