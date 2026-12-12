import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

// Intercept every request, including the dev server, in a fresh browser context.
// Bundle only this panel and the shared styles, in memory, without starting Relay.
const relay = 'http://127.0.0.1:49180'
const server = 'http://127.0.0.1:49181'
const start = server + '/app?view=grid&locale=en#home'
const fixture = `<!doctype html><style>
  body{margin:0;font:16px system-ui;color:#262838;background:#f4f6fb}h1{margin:0;padding:26px;background:white}
  section{margin:28px;padding:24px;background:white}button{background:#293242;color:white;padding:12px 30px;border:0;border-radius:6px}
  a{margin:12px}
</style>
<h1>Northwind</h1><section><h2>Shipping details</h2>
<p>Review your order before proceeding.</p>
<button onclick="this.textContent='Saved'">Save</button>
<a href="${relay}/forbidden">Leave app</a>
</section>`

async function bundle() {
  const result = await build({
    absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
    stdin: {
      contents: `
        import { createRoot } from 'react-dom/client'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import Preview from './src/preview/Preview'
        const root = createRoot(document.querySelector('.modal'))
        const workers = [{id:'a',name:'Ari'},{id:'b',name:'Bo'},{id:'c',name:'Cee',archived:true}]
        window.render = (id) => root.render(<Preview
          p={{id, name: id, workers: id === 'Empty' ? [] : workers, demo: id==='Orbit'}}
          panel={{kind:'preview', worker:'b'}}
          open={panel => window.opened = panel}
          close={() => root.unmount()}
          act={() => { throw new Error('Unexpected task submission') }}
        />)
        window.render('Garden')
      `,
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
    },
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const output = (ext) => result.outputFiles.find((file) => file.path.endsWith(ext)).text
  return `<!doctype html><style>${output('.css')}</style>
    <div class="app"><div class="shade panel-preview"><div class="modal" role="dialog"></div></div></div>
    <script>${output('.js')}</script>`
}

test('isolated preview', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (e) {
    if (!e.message.includes("Executable doesn't exist")) throw e
    return t.skip('Install Playwright Chromium to run preview browser checks')
  }
  t.after(() => browser.close())
  const harness = await bundle()

  async function setup(t) {
    const page = await browser.newPage({ viewport: { width: 1366, height: 810 } })
    const errors = []
    page.on('pageerror', (err) => errors.push(err.message))
    t.after(async () => {
      await page.close()
      assert.deepEqual(errors, [])
    })
    const requests = []
    await page.context().route('**/*', (route) => {
      const request = route.request()
      if (request.url() === relay + '/') return route.fulfill({ contentType: 'text/html', body: harness })
      requests.push(request)
      if (request.url() === server + '/redirect') {
        return route.fulfill({ status: 302, headers: { location: relay + '/forbidden' } })
      }
      return route.fulfill({ contentType: 'text/html', body: fixture })
    })
    page.setDefaultTimeout(4000)
    await page.goto(relay)
    const button = (name) => page.getByRole('button', { name, exact: true })
    const address = page.getByLabel('Dev server URL')
    async function load(url) {
      await address.fill(url)
      await button('Load').click()
    }
    const app = page.frameLocator('iframe').frameLocator('iframe')
    return { page, button, address, load, requests, app }
  }

  await t.test(
    'requires a manual loopback URL, isolates bookmarks by project and rejects untrusted storage',
    async (t) => {
      const { page, button, address, load, requests, app } = await setup(t)
      await page.evaluate((relay) => {
        localStorage.setItem(
          'relay:preview:bookmarks:Garden',
          JSON.stringify(['bad', relay, 'https://invalid.example', null]),
        )
      }, relay)
      await page.reload()
      await address.waitFor()
      assert.equal(await page.locator('iframe, a, .pv-chip').count(), 0)
      for (const url of ['https://not-local.example', 'http://localhost:49180/settings', 'javascript:1']) {
        await load(url)
        await page.getByRole('alert').waitFor()
      }
      assert.equal(requests.length, 0)
      await load('http://[::1]:5173')
      const external = page.getByRole('link', { name: 'Open in new tab' })
      assert.equal(await external.getAttribute('href'), 'http://[::1]:5173/')
      assert.equal(await page.locator('iframe').count(), 0)
      await load(start)
      await app.getByText('Shipping details').waitFor()
      assert.equal(await external.getAttribute('href'), start)
      assert.equal(await external.getAttribute('rel'), 'noopener noreferrer')
      assert.equal(await external.getAttribute('target'), '_blank')
      await button('Bookmark preview').click()
      await page.reload()
      await button(start).waitFor()
      assert.equal(await address.inputValue(), '')
      assert.equal(await page.locator('iframe').count(), 0)
      assert.equal(requests.length, 1)
      await page.evaluate(() => window.render('Orbit'))
      await page.getByText('Orbit · Demo project').waitFor()
      assert.equal(await button(start).count(), 0)
      await page.evaluate(() => window.render('Garden'))
      await button(start).click()
      await app.getByText('Shipping details').waitFor()
      await button('Remove bookmark ' + start).click()
      await page.reload()
      await address.waitFor()
      assert.equal(await button(start).count(), 0)
    },
  )

  await t.test('sandbox limits navigation, omits referrer and reloads the start URL', async (t) => {
    const { page, button, load, requests, app } = await setup(t)
    await page.context().addCookies([{ name: 'fixture', value: 'dummy', url: relay }])
    await load(start)
    const frame = page.locator('iframe')
    assert.equal(await frame.getAttribute('sandbox'), 'allow-scripts allow-forms')
    await app.getByRole('button', { name: 'Save' }).click()
    await app.getByText('Saved').waitFor()
    const headers = await requests[0].allHeaders()
    assert.equal(headers.referer, undefined)
    assert.equal(headers.cookie, undefined)
    await button('Reload preview').click()
    await app.getByText('Save', { exact: true }).waitFor()
    assert.equal(requests.length, 2)
    const blocked = () => page.waitForEvent('console', (msg) => msg.text().includes('frame-src'))
    await Promise.all([blocked(), app.getByText('Leave app').click()])
    await Promise.all([blocked(), load(server + '/redirect')])
    assert.equal(requests.length, 3)
    assert.ok(requests.every((r) => r.url().startsWith(server + '/')))
    assert.equal(page.url(), relay + '/')
  })

  await t.test(
    'keeps bookmarks in memory when storage fails and prevents drafting without an agent',
    async (t) => {
      const { page, button, load } = await setup(t)
      await page.evaluate(() => {
        Object.defineProperty(window, 'localStorage', {
          get() {
            throw new DOMException('Unavailable', 'SecurityError')
          },
        })
        window.render('Empty')
      })
      await page.getByText('Empty', { exact: true }).waitFor()
      await load(start)
      await button('Bookmark preview').click()
      await page.getByText(/Bookmarks are in memory/).waitFor()
      await button('Annotate').click()
      await button('Enter coordinates').click()
      await page.getByLabel('Label', { exact: true }).fill('Button disabled')
      await page.getByLabel('Reproduction notes').fill('Fill all fields. Save remains disabled.')
      await button('Save note').click()
      assert.equal(await button('Draft task (1)').isDisabled(), true)
      assert.equal(await page.evaluate(() => window.opened), undefined)
      await page.evaluate(() => window.render('Garden'))
      await page.getByText('Garden', { exact: true }).waitFor()
      assert.equal(await page.locator('iframe, .pv-chip').count(), 0)
    },
  )

  await t.test(
    'scales viewport coordinates and drafts only selected feedback without dispatch',
    async (t) => {
      const { page, button, load, app, requests } = await setup(t)
      const annotate = button('Annotate')
      await load(start)
      await app.getByText('Shipping details').waitFor()
      const size = () => app.locator('body').evaluate(() => [window.innerWidth, window.innerHeight])
      assert.deepEqual(await size(), [1280, 800])
      await annotate.click()
      const layer = page.getByLabel('Draw an annotation')
      await layer.hover()
      const { x, y, width, height } = await layer.boundingBox()
      await page.mouse.move(x + width * 0.5, y + height * 0.5)
      await page.mouse.down()
      await page.mouse.move(x + width * 0.25, y + height * 0.25)
      await page.mouse.up()
      async function note(label, text) {
        await page.getByLabel('Label', { exact: true }).fill(label)
        await page.getByLabel('Reproduction notes').fill(text)
        await button('Save note').click()
      }
      await note('Missing hover', 'Hover over Save. Expect a highlight.')
      await button('Select area 1 Missing hover').click()
      assert.equal(await button('Draft task (0)').isDisabled(), true)
      await button('Tablet').click()
      assert.deepEqual(await size(), [768, 1024])
      assert.equal(await page.locator('.pv-box').count(), 0)
      await button('Enter coordinates').click()
      await note('Skip this', 'Tablet-specific problem')
      await page.getByLabel('Include Skip this').uncheck()
      await button('Mobile').click()
      assert.deepEqual(await size(), [390, 844])
      await button('Enter coordinates').click()
      await page.getByLabel('Width', { exact: true }).fill('390')
      await note('Narrow title', 'Open details. Title clips.')
      await button('Edit Narrow title').click()
      await note('Narrow title', 'Open details. Title should wrap.')
      await page.getByLabel('Include Missing hover').check()
      assert.equal(await page.getByLabel('Assign to').inputValue(), 'b')
      await page.getByLabel('Assign to').selectOption('a')
      assert.equal(requests.length, 1)
      await button('Draft task (2)').click()
      const panel = await page.evaluate(() => window.opened)
      assert.equal(panel.kind, 'task')
      assert.equal(panel.worker, 'a')
      assert.ok(panel.contextDraft.includes(start))
      assert.match(panel.contextDraft, /Desktop · 1280 × 800 px/)
      assert.match(
        panel.contextDraft,
        /#1 Missing hover \(x=32[0-1], y=20[0-1], width=32[0-1], height=20[0-1]\)/,
      )
      assert.doesNotMatch(panel.contextDraft, /Tablet|Skip this/)
      assert.match(panel.contextDraft, /Mobile · 390 × 844 px/)
      assert.match(panel.contextDraft, /Narrow title .*width=390.*\nOpen details. Title should wrap./)
      await page.setViewportSize({ width: 390, height: 844 })
      await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
      await button('Delete Skip this').click()
      assert.equal(await page.locator('.pv').evaluate((el) => el.scrollWidth > el.clientWidth), false)
      await button('Close preview').click()
      assert.equal(await page.locator('iframe').count(), 0)
    },
  )
})
