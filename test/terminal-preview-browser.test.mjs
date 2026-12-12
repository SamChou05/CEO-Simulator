import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const relay = 'http://127.0.0.1:49417/'
const trusted = 'http://127.0.0.1:49418/'
const root = '/fixture/shop'
const cwd = '/fixture/worktree'
const project = {
  id: 'shop',
  name: 'Shop',
  cwd: root,
  tasks: [],
  workers: [{ id: 'qa', name: 'Iris', cwd, branch: 'fix' }],
}
const key = (path) => 'relay:preview:server:v1:' + JSON.stringify([project.id, root, path])
const saved = { [key(root)]: 'http://127.0.0.1:49419/', [key(cwd)]: trusted }
const catalog = { type: 'catalog', root, cwd, branch: 'fix', warnings: [], actions: [] }
const dev = { id: 'a', title: 'dev', purpose: 'dev', action: 'private-command', exit: null, stopping: false }
const second = { ...dev, id: 'b' }
const attached = {
  type: 'attached',
  id: 'b',
  readOnly: false,
  buffer: 'private-output http://localhost:4321/\r\n',
}

// Keep Terminal mounted under Preview with the normal focus management.
async function bundle() {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
        import { Suspense, useState } from 'react'
        import { createRoot } from 'react-dom/client'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import { useModalFocus } from './src/ModalFocus'
        import { ToolPanel } from './src/ProjectTools'
        const parent = { kind: 'terminal' }
        function Stack() {
          const [p, update] = useState(window.fixture)
          const [child, show] = useState()
          const back = () => show(undefined)
          const open = panel => {
            if (window.beforeOpen) update(window.beforeOpen)
            window.opened = panel
            show(panel)
          }
          window.update = update
          const focus = useModalFocus('panel', child || parent)
          const panels = child ? [parent, child] : [parent]
          return <div className="app" {...focus}>
            {panels.map(panel => {
              const top = panel === panels.at(-1)
              return <div key={panel.kind} className={'shade panel-' + panel.kind}
                style={{display: top ? 'flex' : 'none'}}>
                <div className="modal" role="dialog" tabIndex={-1} data-active-layer={top ? 'panel' : undefined}>
                  {panel === child && <button className="back" onClick={back}>Back</button>}
                  <Suspense fallback={<div>Opening…</div>}>
                    <ToolPanel p={p} panel={panel} foreground={top} open={open} close={back}/>
                  </Suspense>
                </div>
              </div>
            })}
          </div>
        }
        createRoot(document.getElementById('root')).render(<Stack/>)
      `,
    },
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  return { script: output('.js'), style: output('.css') }
}

async function fixture(t, browser, app, width = 1366) {
  const page = await browser.newPage({ offline: true, viewport: { width, height: 820 } })
  page.setDefaultTimeout(5000)
  const visits = [],
    errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  t.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })
  await page.route('**/*', (route) => {
    const url = route.request().url()
    if (url === relay)
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    visits.push(url)
    return route.fulfill({ contentType: 'text/html', body: '<p>Shop</p>' })
  })
  await page.goto(relay)
  await page.evaluate(
    ({ project, saved }) => {
      window.fixture = project
      for (const [k, v] of Object.entries(saved)) localStorage.setItem(k, v)
      // No implicit acknowledgements. Tests control attachment, output and disconnects.
      window.events = []
      window.WebSocket = class {
        static OPEN = 1
        readyState = 1
        constructor(url) {
          window.socket = this
          const params = new URL(url).searchParams
          window.events.push(['connect', params.get('project'), params.get('worker')])
          queueMicrotask(() => this.onopen?.())
        }
        send(raw) {
          const { type, id } = JSON.parse(raw)
          if (type !== 'resize') window.events.push([type, id])
        }
        emit(packet) {
          this.onmessage({ data: JSON.stringify(packet) })
        }
        close() {
          this.readyState = 3
          this.onclose?.({ code: 1006 })
        }
      }
    },
    { project, saved },
  )
  await page.addStyleTag({ content: app.style })
  await page.addScriptTag({ content: app.script })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const preview = button('Open Preview')
  const emit = (...packets) => page.evaluate((list) => list.forEach((p) => window.socket.emit(p)), packets)
  const list = (...items) => emit({ type: 'sessions', items })
  const events = () => page.evaluate(() => window.events)
  await page.waitForFunction(() => window.socket)
  await page.getByLabel('Terminal checkout').selectOption('qa')
  await page.waitForFunction(() => window.events.length === 2)
  await emit(catalog)
  await list(dev, second)
  await page.locator('.term-tabs button').nth(1).click()
  assert.deepEqual(await events(), [
    ['connect', 'shop', ''],
    ['connect', 'shop', 'qa'],
    ['attach', 'b'],
  ])
  assert.equal(await preview.count(), 0)
  await emit(attached)
  await preview.waitFor()
  return { page, visits, button, preview, emit, list, events }
}

test('development session to local Preview', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for this browser test')
  }
  t.after(() => browser.close())
  const app = await bundle()
  for (const width of [1366, 390])
    await t.test(width + 'px · only Load requests the app, Back keeps the exact tab', async (t) => {
      const { page, visits, button, preview, emit, list, events } = await fixture(t, browser, app, width)
      const before = await events()
      await preview.click()
      const field = page.getByLabel('Dev server URL')
      const checkout = page.getByLabel('Checkout', { exact: true })
      assert.equal(await field.inputValue(), '')
      assert.deepEqual(await page.evaluate(() => window.opened), {
        kind: 'preview',
        worker: 'qa',
        terminalCheckout: { root, cwd },
      })
      assert.equal(await checkout.inputValue(), key(cwd))
      assert.doesNotMatch(await page.locator('.panel-preview').innerText(), /private-|4321/)
      await button('Use URL').click()
      assert.equal(await field.inputValue(), trusted)
      assert.equal(await page.locator('iframe').count(), 0)
      assert.deepEqual(visits, [])
      await button('Load').click()
      await page.frameLocator('iframe').frameLocator('iframe').getByText('Shop').waitFor()
      assert.deepEqual(visits, [trusted])
      assert.deepEqual(await page.evaluate(() => Object.fromEntries(Object.entries(localStorage))), saved)
      // xterm may parse a covered cursor query after Back has already restored the panel.
      await page.evaluate(() => {
        window.socket.emit({ type: 'data', id: 'b', data: '\x1b[6ncovered-marker' })
        document.querySelector('.back').click()
      })
      await page.locator('.xterm-rows').getByText('covered-marker').waitFor()
      assert.equal(await preview.evaluate((el) => document.activeElement === el), true)
      assert.equal(await page.locator('.term-tabs button').nth(1).getAttribute('aria-pressed'), 'true')
      assert.deepEqual(await events(), before)
      await page.locator('.xterm-helper-textarea').focus()
      await page.keyboard.type('x')
      assert.deepEqual(await events(), [...before, ['input', 'b']])
      await preview.click()
      await emit({ type: 'removed', id: 'b' })
      await list(dev)
      await button('Close preview').click()
      await page.getByText('Select a terminal tab to reconnect').waitFor()
      assert.deepEqual(await events(), [...before, ['input', 'b']])
    })
  await t.test('eligibility follows the confirmed local session and exact scope', async (t) => {
    const { page, preview, emit, list, visits } = await fixture(t, browser, app)
    for (const update of [
      { purpose: undefined },
      { purpose: 'check' },
      { stopping: true },
      { exit: { exitCode: 0 } },
    ]) {
      await list(dev, { ...second, ...update })
      await preview.waitFor({ state: 'detached' })
      await list(dev, second)
      await preview.waitFor()
    }
    for (const packet of [
      { ...catalog, root: '/other' },
      { ...catalog, cwd: root },
      { ...catalog, root: undefined },
      { type: 'error', message: 'Checkout changed' },
    ]) {
      await emit(packet)
      await preview.waitFor({ state: 'detached' })
      await emit(catalog)
      await preview.waitFor()
    }
    await page.locator('.term-tabs button').first().click()
    await emit(attached)
    assert.equal(await preview.count(), 0)
    await emit({ ...attached, id: 'a', readOnly: true })
    await page.locator('.term-tabs button[aria-pressed=true]').waitFor()
    assert.equal(await preview.count(), 0)
    assert.deepEqual(visits, [])
  })
  await t.test('a late reconnect cannot steal focus or redirect input after Back', async (t) => {
    const { page, preview, button, emit, events } = await fixture(t, browser, app)
    await preview.click()
    const field = page.getByLabel('Dev server URL')
    await field.focus()
    await page.evaluate(() => window.socket.close())
    await page.waitForFunction(() => window.socket.readyState === WebSocket.OPEN)
    await emit(catalog, { type: 'sessions', items: [dev, second] })
    assert.deepEqual((await events()).slice(-2), [
      ['connect', 'shop', 'qa'],
      ['attach', 'b'],
    ])
    assert.equal(await field.evaluate((el) => el === document.activeElement), true)
    await button('Back').click()
    const before = await events()
    await emit(attached)
    await preview.waitFor()
    assert.equal(await page.evaluate(() => !!document.activeElement.closest('.term-host')), false)
    assert.deepEqual(await events(), before)
    await page.locator('.xterm-helper-textarea').focus()
    await page.keyboard.type('x')
    assert.deepEqual(await events(), [...before, ['input', 'b']])
  })
  await t.test('a moved checkout cannot inherit the shortcut during or after opening', async (t) => {
    const { page, preview, visits, events, button, emit } = await fixture(t, browser, app)
    const moved = { ...project, workers: [{ ...project.workers[0], cwd: root }] }
    const before = await events()
    await page.evaluate((next) => (window.beforeOpen = next), moved)
    await preview.click()
    await page.getByText(/Terminal checkout changed/).waitFor()
    const checkout = page.getByLabel('Checkout', { exact: true })
    assert.equal(await checkout.inputValue(), '')
    await page.evaluate(() => window.update(window.fixture))
    await checkout.selectOption(key(cwd))
    await page.evaluate(() => window.update({ ...window.fixture, cwd: '/other' }))
    await page.getByText(/Terminal checkout changed/).waitFor()
    assert.equal(await checkout.inputValue(), '')
    assert.deepEqual(visits, [])
    assert.deepEqual(await events(), before)
    await button('Back').click()
    await page.getByText('Connected', { exact: true }).waitFor()
    await emit({ ...catalog, root: '/other' }, { type: 'sessions', items: [dev, second] })
    await page.getByText('Select a terminal tab to reconnect').waitFor()
    assert.deepEqual(await events(), [...before, ['connect', 'shop', 'qa']])
  })
})
