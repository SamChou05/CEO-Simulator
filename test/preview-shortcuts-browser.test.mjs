import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const relay = 'http://127.0.0.1:49280'
const main = '/fixture/main/catalog'
const linked = '/fixture/linked/catalog'
const shared = '/fixture/shared/catalog'
const server = 'http://127.0.0.1:49281/'
const other = 'http://127.0.0.1:49282/'
const replacement = 'http://127.0.0.1:49283/'
const start = server + 'app%2Fprivate?token=fixture#billing'
const key = (cwd) => 'relay:preview:server:v1:' + JSON.stringify(['one', main, cwd])

async function bundle() {
  const dir = fileURLToPath(new URL('..', import.meta.url))
  const result = await build({
    absWorkingDir: dir,
    stdin: {
      contents: `
        import { createRoot } from 'react-dom/client'
        import { flushSync } from 'react-dom'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import Preview from './src/preview/Preview'
        const root = createRoot(document.querySelector('.modal'))
        window.paint = ({project, worker}) => flushSync(() => root.render(
          <Preview p={project} panel={{kind:'preview', worker}} />
        ))
      `,
      loader: 'tsx',
      resolveDir: dir,
    },
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const output = (ext) => result.outputFiles.find((file) => file.path.endsWith(ext)).text
  return `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
    <style>${output('.css')}</style>
    <div class="app"><div class="shade panel-preview"><div class="modal" role="dialog"></div></div></div>
    <script>${output('.js')}</script>`
}

async function setup(t, browser, html, viewport, worker) {
  const mobile = viewport.width < 500
  const context = await browser.newContext({ viewport, offline: true, isMobile: mobile, hasTouch: mobile })
  const errors = []
  const visits = []
  context.on('weberror', (event) => errors.push(event.error().message))
  t.after(async () => {
    await context.close()
    assert.deepEqual(errors, [])
  })
  await context.route('**/*', (route) => {
    const url = route.request().url()
    if (url === relay + '/') return route.fulfill({ contentType: 'text/html', body: html })
    if (url === relay + '/peer')
      return route.fulfill({ contentType: 'text/html', body: '<title>Peer</title>' })
    visits.push(url)
    return route.fulfill({ contentType: 'text/html', body: '<title>Catalog</title><h1>Catalog</h1>' })
  })
  const page = await context.newPage()
  page.setDefaultTimeout(5000)
  await page.goto(relay)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const inactive = async (name) =>
    assert.equal(await button(name).and(page.locator(':enabled')).count(), 0, name)
  const address = page.getByLabel('Dev server URL')
  const checkout = page.getByLabel('Checkout', { exact: true })
  const selected = () => checkout.locator('option:checked').innerText()
  const stored = (cwd) => page.evaluate((key) => localStorage.getItem(key), key(cwd))
  async function change(name, cwd, expected) {
    await button(name).click()
    await page.waitForFunction(([k, value]) => localStorage.getItem(k) === value, [key(cwd), expected])
  }
  async function paint({ id = 'one', cwd = main, paths = [linked, undefined, shared, shared] } = {}) {
    const workers = paths.map((cwd, i) => ({ id: String(i), name: 'Ari', branch: 'main', cwd }))
    const project = { id, name: 'Catalog', branch: 'main', cwd, workers, tasks: [] }
    await page.evaluate((snapshot) => window.paint(snapshot), { project, worker })
    const summary = page.getByText('Checkout shortcut', { exact: true })
    if (!(await summary.evaluate((el) => el.closest('details').open))) await summary.click()
  }
  async function choose(path) {
    const options = checkout.locator('option').filter({ hasText: path })
    assert.equal(await options.count(), 1, 'one option per distinct path: ' + path)
    await checkout.selectOption({ label: await options.innerText() })
  }
  async function load(url) {
    await address.fill(url)
    await button('Load').click()
    await page.frameLocator('iframe').frameLocator('iframe').getByText('Catalog').waitFor()
  }
  await paint()
  return { page, paint, button, address, selected, choose, stored, change, load, inactive, visits }
}

test('checkout shortcuts in Preview', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium to run preview browser checks')
  }
  t.after(() => browser.close())
  const html = await bundle()
  for (const viewport of [
    { width: 1366, height: 810 },
    { width: 390, height: 844 },
  ]) {
    await t.test(
      `${viewport.width}px · explicit loads, per-path origins and independent bookmarks`,
      async (t) => {
        const { page, paint, button, address, selected, choose, stored, change, load, inactive, visits } =
          await setup(t, browser, html, viewport)
        assert.ok(
          (await selected()).includes(main),
          'project launch uses root despite first agent being isolated',
        )
        await address.fill(start)
        await inactive('Remember server')
        await load(start)
        await change('Remember server', main, server)
        assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)), /private|token|billing/)
        await button('Bookmark preview').click()
        await choose(shared)
        await inactive('Remember server')
        await load(other + 'app')
        await change('Remember server', shared, other)
        await choose(main)
        await button('Use URL').click()
        assert.equal(await address.inputValue(), server)
        assert.ok(await button('Reload preview').isDisabled())
        assert.ok(await button('Open in new tab').isDisabled())
        await load(replacement)
        await change('Replace', main, replacement)
        await change('Forget', main, null)
        assert.equal(await stored(shared), other)
        // A bookmark-style URL with a private route is not a valid stored server origin.
        await page.evaluate(([k, value]) => localStorage.setItem(k, value), [key(main), start])
        await page.reload()
        await paint()
        await page.getByText('Invalid shortcut', { exact: true }).waitFor()
        await inactive('Use URL')
        assert.equal(await address.inputValue(), '')
        await button(start).waitFor()
        await choose(shared)
        await button('Use URL').click()
        assert.equal(await address.inputValue(), other)
        await paint({ id: 'two' })
        await choose(shared)
        await inactive('Use URL')
        assert.equal(await button(start).count(), 0)
        assert.equal(await page.locator('iframe').count(), 0)
        assert.deepEqual(visits, [start.split('#')[0], other + 'app', replacement])
      },
    )

    await t.test(`${viewport.width}px · stale worker, root and cross-tab selections`, async (t) => {
      const { page, paint, button, selected, choose, stored, change, load, inactive, visits } = await setup(
        t,
        browser,
        html,
        viewport,
        '0',
      )
      assert.ok((await selected()).includes(linked))
      await load(server)
      await change('Remember server', linked, server)
      // The old path still exists, but the launching agent moved to a different checkout.
      await paint({ paths: [shared, undefined, linked, shared] })
      await paint()
      await inactive('Use URL')
      await choose(linked)
      await button('Use URL').click()
      await load(other)
      await paint({ cwd: '/fixture/moved/catalog' })
      await inactive('Remember server')
      await inactive('Use URL')
      await paint()
      await inactive('Replace')
      await choose(linked)
      await inactive('Replace')
      await load(replacement)
      // Click before React receives the real peer storage event, while Replace still sees the old URL.
      const peer = await page.context().newPage()
      await peer.goto(relay + '/peer')
      await button('Replace').evaluate((button) => {
        window.addEventListener(
          'storage',
          () => {
            window.clicked = button.isConnected && !button.disabled
            button.click()
          },
          { once: true, capture: true },
        )
      })
      await peer.evaluate(([key, value]) => localStorage.setItem(key, value), [key(linked), other])
      await page.waitForFunction(() => window.clicked)
      await inactive('Replace')
      assert.equal(await stored(linked), other, 'queued peer change wins over stale Replace')
      assert.deepEqual(visits, [server, other, replacement])
    })
  }
})
