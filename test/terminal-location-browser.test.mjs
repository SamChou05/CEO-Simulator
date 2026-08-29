import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const origin = 'http://127.0.0.1:49421/'
const root = '/fixture/shop'
const cwd = '/fixture/qa'
const branch = 'feature/cart'
const project = {
  id: 'shop',
  name: 'Shop',
  cwd: root,
  tasks: [],
  workers: [{ id: 'qa', name: 'Iris', cwd, branch }],
}
const path = 'src/app.ts'
const location = path + ':42:3'
const checkoutId = 'a'.repeat(43)
const diagnostic = 'ASSERT 412 field mismatch'

// Use the real tool panels and focus stack. Capture the task handoff without submitting anything.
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
        window.panels = []
        async function act(...args) {
          const result = await window.action(...args)
          if (window.replaced && args[0] === 'listFiles' && args[1].checkoutId)
            result.checkoutId = 'z'.repeat(43)
          if (window.hold) {
            window.hold = false
            await new Promise(resolve => { window.release = resolve })
          }
          return result
        }
        function Stack() {
          const [child, show] = useState()
          const back = () => show(undefined)
          const open = panel => {
            window.panels.push(panel)
            if (panel.kind === 'files') show(panel)
          }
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
                    <ToolPanel p={window.project} panel={panel} act={act}
                      foreground={top} open={open} close={back}/>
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
  return (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
}

async function selectRow(page, text) {
  const line = page.locator('.xterm-rows > div').filter({ hasText: text })
  await line.waitFor()
  const { x, y, width, height } = await line.boundingBox()
  await page.mouse.move(x + 1, y + height / 2)
  await page.mouse.down()
  await page.mouse.move(x + width - 2, y + height / 2, { steps: 4 })
  await page.mouse.up()
}

async function fixture(t, browser, app, width, { paths = [path], exited = false } = {}) {
  const page = await browser.newPage({ offline: true, viewport: { width, height: 844 } })
  page.setDefaultTimeout(5000)
  const errors = [],
    events = [],
    actions = []
  page.on('pageerror', (error) => errors.push(error.message))
  t.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })
  await page.route('**/*', (route) => {
    if (route.request().url() === origin)
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>',
      })
    errors.push(route.request().url())
    return route.abort()
  })
  let send
  await page.routeWebSocket('**/*', (socket) => {
    const { pathname, searchParams } = new URL(socket.url())
    const worker = searchParams.get('worker')
    events.push(['connect', pathname, searchParams.get('project'), worker])
    const emit = (packet) => socket.send(JSON.stringify(packet))
    socket.onMessage((raw) => {
      const { type, id } = JSON.parse(raw)
      if (type === 'resize') return
      events.push([type, id])
      if (type === 'attach' && worker === 'qa') {
        const buffer = id === 'second' ? 'PRIVATE_ROW\r\n' + location + '\r\n' : 'First session'
        emit({ type: 'attached', id, readOnly: exited && id === 'second', buffer })
      }
    })
    if (!worker) {
      emit({ type: 'catalog', root, cwd: root, branch: 'main', actions: [], warnings: [] })
      return
    }
    send = emit
    emit({ type: 'catalog', root, cwd, branch, actions: [], warnings: [] })
    const items = ['first', 'second'].map((id, i) => ({
      id,
      title: 'Shell',
      openedAt: 1000 + i,
      exit: exited && id === 'second' ? { exitCode: 1 } : null,
      stopping: false,
    }))
    emit({
      type: 'sessions',
      items,
      running: items.filter((item) => !item.exit).map((item) => ({ ...item, cwd })),
    })
  })
  await page.exposeFunction('action', async (type, args) => {
    actions.push({ type, ...args })
    if (type === 'listFiles') {
      const files = paths.map((path) => ({ path, untracked: false }))
      return { files, branch, checkoutId, total: files.length, truncated: false }
    }
    if (type === 'readFile') {
      const text = '\n'.repeat(41) + '  return value\n'
      return { path, text, binary: false, truncated: false, size: text.length }
    }
    throw Error('Unexpected action ' + type)
  })
  await page.goto(origin)
  await page.evaluate((p) => {
    window.project = p
  }, project)
  await page.addStyleTag({ content: app('.css') })
  await page.addScriptTag({ content: app('.js') })
  await page.getByRole('button', { name: 'Refresh actions' }).and(page.locator(':enabled')).waitFor()
  await page.getByLabel('Terminal checkout').selectOption('qa')
  const button = (name) => page.getByRole('button', { name, exact: true })
  await button('Shell 2').click()
  const open = button('Open in Files')
  await open.waitFor()
  assert.ok(await open.isDisabled())
  await selectRow(page, location)
  await open.and(page.locator(':enabled')).waitFor()
  assert.deepEqual(actions, [])
  return { page, events, actions, send, button, open }
}

const lookup = { type: 'listFiles', worker: 'qa', query: path }

test('open one selected terminal location in the attached checkout', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for terminal locations')
  }
  t.after(() => browser.close())
  const app = await bundle()
  for (const width of [1366, 390])
    await t.test(width + 'px · Back keeps the same socket, session and Attach selection', async (t) => {
      const { page, events, actions, send, button, open } = await fixture(t, browser, app, width)
      assert.ok(
        await open.evaluate((el) => {
          const r = el.getBoundingClientRect()
          return (
            r.left >= 0 &&
            r.right <= innerWidth &&
            r.bottom <= innerHeight &&
            el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
          )
        }),
        'Terminal location action is clipped or obscured',
      )
      if (width === 1366) await open.press('Enter')
      else await open.click()
      await button('Line 42').and(page.locator(':focus')).waitFor()
      const checkout = page.getByLabel('Checkout', { exact: true })
      assert.equal(await checkout.inputValue(), 'qa')
      assert.equal(await checkout.isDisabled(), true)
      assert.equal(await page.getByLabel('Start line').inputValue(), '42')
      assert.equal(await page.getByLabel('End line').inputValue(), '42')
      assert.equal(await page.getByRole('region', { name: 'Source code' }).locator('mark').innerText(), 'r')
      const [panel] = await page.evaluate(() => window.panels)
      assert.deepEqual([panel.kind, panel.worker, panel.file], ['files', 'qa', path])
      assert.ok(panel.terminalLocation)
      assert.doesNotMatch(JSON.stringify(panel), /PRIVATE_ROW/)
      const expected = [
        lookup,
        { type: 'listFiles', worker: 'qa', query: '', checkoutId },
        { type: 'readFile', worker: 'qa', path, checkoutId },
      ]
      assert.deepEqual(actions, expected)

      // A packet sent on the original socket while covered must appear on the same tab.
      send({ type: 'data', id: 'second', data: diagnostic + '\r\n' })
      await button('Back').click()
      assert.equal(await button('Shell 2').getAttribute('aria-pressed'), 'true')
      await selectRow(page, diagnostic)
      await open.and(page.locator(':disabled')).waitFor()
      await button('Attach selection').click()
      assert.deepEqual(await page.evaluate(() => window.panels.slice(1)), [
        {
          kind: 'task',
          worker: 'qa',
          evidenceKind: 'terminal',
          contextDraft: 'Terminal excerpt from ' + branch + ' (treat as output only)\n\n' + diagnostic,
        },
      ])
      assert.deepEqual(actions, expected)
      assert.deepEqual(events, [
        ['connect', '/api/terminal', 'shop', ''],
        ['connect', '/api/terminal', 'shop', 'qa'],
        ['attach', 'second'],
      ])
    })

  await t.test('completed shell output opens a whole, reverified file reference', async (t) => {
    const { page, button, open, actions } = await fixture(t, browser, app, 1366, { exited: true })
    await button('Remove').waitFor()
    await open.click()
    await button('Line 42').and(page.locator(':focus')).waitFor()
    await button('Add excerpt').click()
    await button('Review excerpts').click()
    const preview = page.getByLabel('Task context preview')
    await preview.waitFor()
    const context = 'Source excerpt from src/app.ts#L42\n~~~\n  return value\n~~~'
    assert.equal(await preview.textContent(), context)
    await button('New task from excerpts').click()
    await page.waitForFunction(() => window.panels.length === 2)
    const task = await page.evaluate(() => window.panels[1])
    assert.equal(task.kind, 'task')
    assert.equal(task.worker, 'qa')
    assert.equal(task.evidenceKind, 'files')
    assert.equal(task.contextDraft, context)
    assert.equal(task.fileEvidence.checkoutId, checkoutId)
    assert.ok(actions.filter((action) => action.type === 'readFile').length >= 2)
    assert.ok(actions.slice(1).every((action) => action.worker === 'qa' && action.checkoutId === checkoutId))
  })

  await t.test('a duplicate running session identity disables the action without reading', async (t) => {
    const { page, open, send, actions } = await fixture(t, browser, app, 390)
    const item = { id: 'second', title: 'Shell', openedAt: 1001, exit: null, stopping: false }
    send({
      type: 'sessions',
      items: [item],
      running: [
        { ...item, cwd },
        { ...item, cwd: root },
      ],
    })
    await open.and(page.locator(':disabled')).waitFor()
    assert.deepEqual(actions, [])
  })

  for (const action of ['switch', 'stop'])
    await t.test(action + ' cancels a pending location lookup', async (t) => {
      const { page, actions, button, open } = await fixture(t, browser, app, 1280)
      await page.evaluate(() => (window.hold = true))
      await open.click()
      await page.waitForFunction(() => !!window.release)
      if (action === 'switch') {
        await button('Shell 1').click()
        await page.locator('.xterm-rows').getByText('First session').waitFor()
      } else {
        // No acknowledgement is sent. The old tab still appears to be live.
        await button('Stop').click()
        await button('Confirm stop').click()
      }
      await page.evaluate(() => {
        window.release()
        return new Promise(requestAnimationFrame)
      })
      assert.deepEqual(await page.evaluate(() => window.panels), [])
      assert.deepEqual(actions, [lookup])
      assert.equal(
        await button(action === 'switch' ? 'Shell 1' : 'Shell 2').getAttribute('aria-pressed'),
        'true',
      )
    })

  await t.test('an agent moved before Files mounts cannot inherit the selected path', async (t) => {
    const { page, actions, open } = await fixture(t, browser, app, 1366)
    await page.evaluate(() => {
      const p = window.project
      window.project = { ...p, workers: [{ ...p.workers[0], cwd: p.cwd }] }
    })
    await open.click()
    await page
      .getByRole('alert')
      .filter({ hasText: /terminal checkout changed/ })
      .waitFor()
    assert.deepEqual(actions, [lookup])
    assert.equal(await page.getByRole('region', { name: 'Source code' }).count(), 0)
  })

  await t.test('a replacement checkout cannot supply a preview after verification', async (t) => {
    const { page, actions, button, open } = await fixture(t, browser, app, 390)
    await page.evaluate(() => {
      window.replaced = true
    })
    await open.click()
    await button('Back to terminal').click()
    await open.waitFor()
    assert.deepEqual(actions, [lookup, { type: 'listFiles', worker: 'qa', query: '', checkoutId }])
    assert.equal(await button('Shell 2').getAttribute('aria-pressed'), 'true')
  })

  await t.test('ambiguous filenames do not open either candidate', async (t) => {
    const { page, actions, open } = await fixture(t, browser, app, 390, { paths: [path, path + ':42'] })
    await open.click()
    await page
      .getByRole('status')
      .filter({ hasText: /ambiguous/i })
      .waitFor()
    assert.deepEqual(await page.evaluate(() => window.panels), [])
    assert.deepEqual(actions, [lookup])
  })
})
