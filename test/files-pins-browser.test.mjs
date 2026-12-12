import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const first = 'src/client [app].ts'
const other = 'src/shared.ts'

async function viewer(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium for Files shortcuts')
    return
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
        import Files from './src/files/Files'
        const root=createRoot(document.querySelector('.modal'))
        window.show=(id, linked=true)=>{
          const cwd='/sandbox-only/' + id
          const p={id,name:'Catalog',cwd,workers:[{id:'qa',name:'Morgan',cwd:linked ? cwd+'/linked' : undefined}]}
          const act=(type,args)=>window.action(id,type,args)
          flushSync(()=>root.render(<Files p={p} act={act} panel={{kind:'files'}} />))
        }
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 390, height: 844 }, hasTouch: true })
  page.setDefaultTimeout(3500)
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  const origin = 'https://relay.invalid/'
  await page.route(origin, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><meta name="viewport" content="width=device-width"><div class="shade panel-files"><div class="modal"></div></div>',
    }),
  )
  const mount = async () => {
    if (page.url() === origin) await page.reload()
    else await page.goto(origin)
    await page.addStyleTag({ content: output('.css') })
    await page.addScriptTag({ content: output('.js') })
  }
  return { page, mount }
}

test('Files shortcuts restore relative paths per checkout and read fresh text only on demand', async (t) => {
  const ui = await viewer(t)
  if (!ui) return
  const { page, mount } = ui
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  t.after(() => assert.deepEqual(errors, []))
  let project = 'atlas'
  let worker = ''
  let branch = 'main'
  let revision = 1
  const all = ['README.md', first, other]
  let listed = all
  let requested
  let reads = 0
  const body = (path, n) => 'SourceOnly ' + [project, worker || 'shared', path, n].join(' ')
  await page.exposeFunction('action', (id, type, args) => {
    try {
      assert.equal(id, project)
      const checkoutId = createHash('sha256')
        .update(JSON.stringify([id, worker, branch, revision]))
        .digest('base64url')
      if (type === 'listFiles') {
        assert.deepEqual(args, { worker, query: '' })
        const files = listed.map((path) => ({ path, untracked: false }))
        const total = listed.length ? all.length : 0
        return { checkoutId, branch, files, total, truncated: total > files.length }
      }
      assert.equal(type, 'readFile')
      // Each explicit open authorizes exactly one checked read, even after reload.
      assert.ok(requested, 'Unexpected read of ' + args.path)
      const path = requested
      requested = undefined
      assert.deepEqual(args, { worker, checkoutId, path })
      const text = body(path, ++reads)
      return { path, text, size: text.length, binary: false, truncated: false }
    } catch (error) {
      errors.push(error.message)
      throw error
    }
  })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const pin = (path) => button('Open pinned file ' + path)
  const recent = (path) => button('Open recent file ' + path)
  const ready = async () => {
    await page.locator('button[aria-label="Refresh files"]:enabled').waitFor()
    assert.deepEqual(errors, [])
  }
  const show = async (id) => {
    project = id
    worker = ''
    await page.evaluate((value) => window.show(value), id)
    await ready()
  }
  const switchTo = async (value) => {
    worker = value
    await page.getByLabel('Checkout').selectOption(value)
    await ready()
  }
  const empty = async () =>
    assert.equal(await page.getByRole('button', { name: /^Open (pinned|recent) file / }).count(), 0)
  const open = async (path, link = button(path)) => {
    requested = path
    const next = reads + 1
    await link.press('Enter')
    await page
      .getByRole('region', { name: 'Source code' })
      .getByText(body(path, next), { exact: true })
      .waitFor()
    assert.equal(reads, next)
  }
  const fromTree = async (path) => {
    await button('src').tap()
    await open(path)
  }
  const refresh = async () => {
    await button('Refresh files').tap()
    await ready()
  }
  const back = () => button('Back to files').tap()
  await mount()
  await show('atlas')
  await empty()
  await fromTree(first)
  await button('Pin file').press('Space')
  await button('Unpin file').waitFor()
  await back()
  await pin(first).waitFor()
  await open(other)
  await back()
  await recent(other).waitFor()

  await page.setViewportSize({ width: 1280, height: 900 })
  await mount()
  await show('atlas')
  await pin(first).waitFor()
  await recent(other).waitFor()
  assert.equal(reads, 2)
  const [pins, recents] = await page.evaluate(() => [
    JSON.stringify(localStorage),
    JSON.stringify(sessionStorage),
  ])
  assert.ok(pins.includes(first))
  assert.ok(recents.includes(other))
  assert.doesNotMatch(pins + recents, /SourceOnly|sandbox-only/)
  await page.setViewportSize({ width: 390, height: 844 })
  assert.ok(await page.locator('.files-rail').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))

  branch = 'release'
  await refresh()
  await empty()
  await fromTree(first)
  await button('Pin file').waitFor()
  branch = 'main'
  await refresh()
  await pin(first).waitFor()

  // A late response after switching must never fill or update the other checkout.
  await page.evaluate(() => {
    const action = window.action
    window.action = async (...args) => {
      const result = await action(...args)
      if (args[1] === 'readFile') {
        window.action = action
        await new Promise((resolve) => (window.release = resolve))
      }
      return result
    }
  })
  requested = first
  await pin(first).press('Enter')
  await page.waitForFunction(() => !!window.release)
  await switchTo('qa')
  await page.evaluate(() => window.release())
  await empty()
  await fromTree(other)
  await button('Pin file').tap()
  await back()
  await pin(other).waitFor()
  assert.equal(await recent(first).count(), 0)
  // A linked worker losing its registered path must not fall back to shared.
  await page.evaluate(() => window.show('atlas', false))
  await page.getByText(/This checkout is unavailable/i).waitFor()
  await empty()
  await page.evaluate(() => window.show('atlas'))
  await pin(other).waitFor()
  await switchTo('')
  await pin(first).waitFor()
  assert.equal(await pin(other).count(), 0)
  await show('harbor')
  await empty()
  await fromTree(first)
  await button('Pin file').waitFor()
  await show('atlas')
  await open(other, recent(other))
  // The same displayed branch can refer to a replacement checkout.
  revision++
  await refresh()
  await pin(first).waitFor()
  await open(first, pin(first))
  await button('Unpin file').press('Enter')
  await back()
  assert.equal(await pin(first).count(), 0)
  await switchTo('qa')
  await pin(other).waitFor()
  assert.doesNotMatch(
    await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])),
    /SourceOnly|sandbox-only/,
  )
  // Outside the first page is not proof of deletion. A complete empty listing is.
  listed = ['README.md']
  await refresh()
  await open(other, pin(other))
  await back()
  listed = []
  await refresh()
  await button('Unpin ' + other).waitFor()
  assert.ok(await pin(other).isDisabled())
  await button('Unpin ' + other).tap()
  assert.equal(await pin(other).count(), 0)

  // With storage blocked, live pins survive checkout switches in memory.
  listed = all
  await page.addInitScript(() => {
    for (const key of ['localStorage', 'sessionStorage'])
      Object.defineProperty(window, key, {
        get() {
          throw new DOMException('Denied', 'SecurityError')
        },
      })
  })
  await mount()
  await show('atlas')
  await empty()
  await fromTree(first)
  await button('Pin file').tap()
  await page.getByText(/Browser storage unavailable/).waitFor()
  await back()
  await switchTo('qa')
  await switchTo('')
  await open(first, pin(first))
})
