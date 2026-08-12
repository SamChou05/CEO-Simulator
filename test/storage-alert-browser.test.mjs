import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'

const error =
  'Could not save the workspace. Check available disk space and access to the Relay database, then retry.'

test('storage holds are visible across projects and retries are bound to one exact warning', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (e) {
    if (!e.message.includes("Executable doesn't exist")) throw e
    return t.skip('Install Playwright Chromium for storage alert checks')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
    entryPoints: ['src/main.tsx'],
    loader: { '.woff2': 'dataurl' },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  for (const width of [1440, 390, 320])
    await t.test('retry and reconcile at ' + width, async (t) => {
      const page = await browser.newPage({
        offline: true,
        hasTouch: width < 700,
        isMobile: width < 700,
        viewport: { width, height: width === 320 ? 568 : 840 },
      })
      t.after(() => page.close())
      page.setDefaultTimeout(3800)
      const errors = [],
        actions = []
      page.on('pageerror', (e) => errors.push(e.message))
      const current = makeProject('API', '/work/api', 'main')
      const ui = makeProject('Frontend', '/work/ui', 'main')
      const other = makeProject('API', '/client/api', 'main')
      const hold = { id: 'original', since: Date.now() }
      const example = { ...makeProject('Example', '/demo', 'main'), demo: true, storageHold: hold }
      const snapshot = { projects: [current, ui, other, example], online: true, signedIn: true }
      const requests = []
      await page.route('**/*', async (route) => {
        const path = new URL(route.request().url()).pathname
        if (path === '/')
          return route.fulfill({
            contentType: 'text/html',
            body:
              '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1.0"><style>' +
              output('.css') +
              '</style><body style="margin:0"><div id="root"></div><script src="/app.js"></script>',
          })
        if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: output('.js') })
        if (path === '/relay.svg') return route.fulfill({ status: 204 })
        if (path === '/api/state') return route.fulfill({ json: snapshot })
        if (path === '/api/action') {
          actions.push(route.request().postDataJSON())
          const response = requests.shift()
          if (response) return route.fulfill(await response.promise)
        }
        errors.push(path)
        return route.abort()
      })
      await page.addInitScript((dark) => {
        localStorage.setItem('relay:prefs', JSON.stringify({ theme: dark ? 'dark' : 'light' }))
        window.EventSource = class {
          constructor() {
            window.publish = (s) => this.onmessage({ data: JSON.stringify(s) })
          }
          close() {}
        }
      }, width === 390)
      await page.goto('https://relay.invalid/')
      const publish = async () => {
        await page.waitForFunction(() => !!window.publish)
        await page.evaluate((s) => window.publish(s), snapshot)
        await page.locator('header h1').waitFor()
        await page.evaluate(() => document.fonts.ready)
      }
      const region = page.getByRole('region', { name: 'Unsaved turn activity' })
      const primary = region.getByRole('button', { name: 'Retry save for Frontend' })
      const secondary = region.getByRole('button', { name: 'Retry save for API · /client/api' })
      const fits = async () => {
        assert.ok(
          await region.evaluate(
            (el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().bottom < innerHeight,
          ),
        )
        assert.ok(await page.locator('.desk-space').evaluate((el) => el.clientHeight > 80))
      }
      const reachable = async (locator) => {
        assert.ok(
          await locator.evaluate((el) => {
            const { left, right, top, bottom } = el.getBoundingClientRect()
            return [top + 2, bottom - 2].every((y) =>
              el.contains(document.elementFromPoint((left + right) / 2, y)),
            )
          }),
        )
      }
      const retry = async (button) => {
        const response = Promise.withResolvers()
        requests.push(response)
        const request = page.waitForRequest('**/api/action')
        if (width < 700) await button.tap()
        else await button.press('Enter')
        await request
        await button.getByText('Saving…').waitFor()
        assert.ok(await button.isDisabled())
        return response.resolve
      }
      await publish()
      assert.equal(await region.count(), 0)
      ui.storageHold = other.storageHold = hold
      current.paused = true
      snapshot.online = false
      await publish()
      await region.getByText(/2 projects/).waitFor()
      assert.match(
        await region.getByRole('alert').innerText(),
        /only in memory.*Active turns may continue.*Do not restart/,
      )
      assert.equal(await region.getByRole('button').count(), 2)
      await page.getByText(/Codex is offline/).waitFor()
      await fits()
      assert.deepEqual(actions, [])
      const failed = await retry(primary)
      await primary.evaluate((el) => el.click())
      const saved = await retry(secondary)
      assert.deepEqual(
        actions.map(({ type, project, id }) => ({ type, project, id })),
        [
          { type: 'retryStorage', project: ui.id, id: hold.id },
          { type: 'retryStorage', project: other.id, id: hold.id },
        ],
      )
      delete other.storageHold
      saved({ json: { result: true } })
      await region.getByText(/1 project/).waitFor()
      assert.ok(await primary.isDisabled())
      failed({ status: 503, json: { error } })
      await region.getByText(error).waitFor()
      assert.equal(await page.getByText(error).count(), 1)
      assert.equal(
        await primary.getAttribute('aria-describedby'),
        await region.getByText(error).getAttribute('id'),
      )
      await reachable(region.getByText(error))
      await fits()
      const late = await retry(primary)
      ui.storageHold = { id: 'new', since: hold.since + 2000 }
      await publish()
      await region.locator('time[datetime="' + new Date(ui.storageHold.since).toISOString() + '"]').waitFor()
      assert.ok(await primary.isEnabled())
      late({ status: 409, json: { error: 'The storage warning changed. Refresh and try again.' } })
      const retryNew = await retry(primary)
      assert.equal(actions.at(-1).id, 'new')
      assert.equal(actions.at(-1).project, ui.id)
      // A response alone does not clear a warning in the current snapshot.
      retryNew({ json: { result: true } })
      await primary.getByText('Retry save').waitFor()
      assert.equal(await region.count(), 1)
      assert.equal(await page.getByText(/storage warning changed/).count(), 0)
      delete ui.storageHold
      await publish()
      await region.waitFor({ state: 'hidden' })
      assert.equal(await page.locator('header h1').innerText(), current.name)
      for (let i = 0; i < 8; i++)
        snapshot.projects.push({
          ...makeProject('Cross-platform-integration-' + i, '/client/app-' + i, 'main'),
          storageHold: hold,
        })
      await publish()
      await region.getByText(/8 projects/).waitFor()
      await fits()
      const buttons = region.getByRole('button')
      assert.equal(await buttons.count(), 8)
      await buttons.first().focus()
      for (let i = 1; i < 8; i++) await page.keyboard.press('Tab')
      assert.ok(await buttons.last().evaluate((el) => el === document.activeElement))
      await reachable(buttons.last())
      assert.equal(actions.length, 4)
      assert.equal(new Set(actions.map((a) => a.key)).size, 4)
      assert.deepEqual(errors, [])
    })
})
