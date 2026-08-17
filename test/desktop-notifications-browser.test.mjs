import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'

function project(id) {
  return {
    ...makeProject('Secret ' + id, '/private/' + id, 'main'),
    id,
    workers: [{ id: 'owner', name: 'Private Agent', role: 'Developer', skin: 1, chat: [] }],
  }
}
const issue = (id, kind = 'question') => ({ id, kind, title: 'Private /work/' + id, worker: 'owner', at: 1 })
const toggle = (page, name = 'Notify me when a live project needs input') =>
  page.getByRole('switch', { name, exact: true })
async function settings(page) {
  if (!(await page.locator('aside .connection').isVisible())) await page.getByTitle('Show sidebar').click()
  await page.locator('aside .connection').click()
  await page.getByRole('heading', { name: 'Notifications' }).waitFor()
}

test('desktop notices use only fresh, live, project-scoped issues', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for desktop notification checks')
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
  const html =
    '<!doctype html><meta name="viewport" content="width=device-width"><style>' +
    output('.css') +
    '</style><div id="root"></div><script src="/app.js"></script>'
  async function fixture(t, { permission = 'granted', enabled = false, width = 1220 } = {}) {
    const context = await browser.newContext({
      offline: true,
      viewport: { width, height: 780 },
      isMobile: width < 700,
    })
    const pages = [],
      errors = []
    t.after(async () => {
      await context.close()
      assert.deepEqual(errors, [])
    })
    context.setDefaultTimeout(4000)
    await context.route('**/*', (route) => {
      const path = new URL(route.request().url()).pathname
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: html })
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: output('.js') })
      if (path === '/relay.svg') return route.fulfill({ status: 204 })
      errors.push(path)
      return route.abort()
    })
    await context.addInitScript(
      ({ permission, enabled }) => {
        if (enabled && !localStorage.getItem('relay:alerts')) localStorage.setItem('relay:alerts', 'on')
        window.EventSource = class {
          constructor() {
            window.publish = (projects) =>
              this.onmessage({ data: JSON.stringify({ projects, online: true, signedIn: true }) })
          }
          close() {}
        }
        window.notices = []
        window.prompts = 0
        window.Notification =
          permission === 'unsupported'
            ? undefined
            : class {
                static permission = permission
                static async requestPermission() {
                  window.prompts++
                  return (this.permission = 'denied')
                }
                constructor(title, options) {
                  this.title = title
                  this.options = options
                  window.notices.push(this)
                }
                set onclick(fn) {
                  if (fn) this.saved = fn
                }
                close() {
                  this.closed = true
                }
              }
      },
      { permission, enabled },
    )
    const tab = async () => {
      const page = await context.newPage()
      pages.push(page)
      page.on('pageerror', (error) => errors.push(error.message))
      await page.goto('https://relay.invalid/')
      await page.waitForFunction(() => !!window.publish)
      return page
    }
    const publish = async (projects) => {
      await Promise.all(
        pages.map(async (page) => {
          await page.evaluate((data) => window.publish(data), projects)
          await page.locator('header h1').waitFor()
          await page.evaluate(
            () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
          )
        }),
      )
    }
    const read = async () =>
      (
        await Promise.all(
          pages.map((page, n) =>
            page.evaluate(
              (tab) =>
                window.notices.map(({ title, options, closed }, i) => ({
                  tab,
                  i,
                  title,
                  ...options,
                  closed,
                })),
              n,
            ),
          ),
        )
      ).flat()
    async function count(n) {
      let rows = await read()
      for (let i = 0; i < 80 && rows.length < n; i++) {
        await delay(20)
        rows = await read()
      }
      assert.equal(rows.length, n, JSON.stringify(rows))
      return rows
    }
    const click = async ({ tab, i }) => pages[tab].evaluate((index) => window.notices[index].saved(), i)
    return { tab, pages, publish, count, click }
  }

  await t.test('two tabs, colliding IDs, exact clicks, stale closures and silent startup', async (t) => {
    const { tab, pages, publish, count, click } = await fixture(t, { enabled: true })
    await tab()
    await tab()
    const a = project('alpha'),
      b = project('beta'),
      demo = { ...project('demo'), demo: true }
    a.issues = [issue('already-open')]
    const projects = [demo, a, b]
    await publish(projects)
    await count(0)
    demo.issues = [issue('old-demo')]
    a.issues.push(issue('shared'))
    b.issues = [{ ...issue('shared'), title: 'Beta question' }]
    await publish(projects)
    await publish(projects)
    const notices = await count(2)
    assert.equal(new Set(notices.map((n) => n.tag)).size, 2)
    const beta = notices.find((n) => n.body === 'Beta question')
    const alpha = notices.find((n) => n.body === 'Private /work/shared')
    assert.equal(alpha.title, 'Secret alpha needs your input')
    await click(beta)
    const target = pages[beta.tab]
    await target.getByRole('dialog').getByText('Beta question', { exact: true }).waitFor()
    assert.equal(await target.evaluate(() => localStorage.getItem('relay:project')), b.id)
    await target.keyboard.press('Escape')
    a.issues.pop()
    await publish(projects)
    await click(alpha)
    assert.equal(await pages[alpha.tab].getByRole('dialog').count(), 0)
    assert.ok((await count(2)).every((n) => n.closed))
    a.issues.push(issue('shared'))
    await publish(projects)
    const reopened = (await count(3)).find((notice) => !notice.closed)
    assert.equal(reopened.tag, alpha.tag)
    await publish([demo, b])
    await click(reopened)
    assert.equal(await pages[reopened.tab].getByRole('dialog').count(), 0)
    await count(3)
  })

  await t.test(
    'quiet and private preferences sync without changing the Inbox or replaying old work',
    async (t) => {
      const { tab, publish, count } = await fixture(t)
      const a = await tab(),
        b = await tab()
      const p = project('private-project')
      await publish([p])
      p.issues.push(issue('before-opt-in'))
      await publish([p])
      await settings(a)
      await settings(b)
      await toggle(a, 'Only blockers and decisions').check()
      await toggle(a, 'Hide details').check()
      await toggle(a).check()
      await b.waitForFunction(
        () =>
          document.querySelector('[aria-label="Hide details"]').checked &&
          document.querySelector('[aria-label^="Notify me"]').checked,
      )
      assert.ok(await toggle(b).isChecked())
      assert.equal(await a.evaluate(() => window.prompts), 0)
      const task = (id, deps = []) => ({
        id,
        title: id,
        status: 'blocked',
        worker: 'owner',
        deps,
        at: 1,
        context: '',
        expected: '',
      })
      p.tasks = [task('independent'), task('upstream'), task('downstream', ['upstream'])]
      p.issues.push(
        { ...issue('routine', 'review'), task: 'independent' },
        { ...issue('needs-review', 'review'), task: 'upstream' },
        issue('approval', 'permission'),
        { ...issue('proposal', 'review'), proposalId: 'plan' },
        { ...issue('changed', 'review'), reviewChanges: [{ id: 'd' }] },
        issue('error', 'failed'),
        issue('exchange', 'exchange'),
      )
      await publish([p])
      const sent = await count(6)
      for (const { title, body, tag } of sent) {
        assert.equal(title, 'Relay')
        assert.equal(body, 'Open your Inbox to review a new request.')
        assert.doesNotMatch(tag, /private-project|Private|owner|proposal|approval|changed|exchange|error/)
      }
      assert.match(await b.title(), /^\(8\)/)
      await toggle(b, 'Only blockers and decisions').uncheck()
      await publish([p])
      await count(6)
      p.issues.push(issue('new-result', 'review'))
      await publish([p])
      await count(7)
      await toggle(a).uncheck()
      p.issues.push(issue('muted'))
      await publish([p])
      assert.ok((await count(7)).every((n) => n.closed))
      assert.match(await b.title(), /^\(10\)/)
    },
  )

  await t.test('privacy retires visible details and a queued delivery rechecks live scope', async (t) => {
    const { tab, publish, count, click } = await fixture(t, { enabled: true })
    const page = await tab()
    const p = project('sensitive')
    await publish([p])
    p.issues.push(issue('shown'))
    await publish([p])
    const [shown] = await count(1)
    await settings(page)
    await toggle(page, 'Hide details').check()
    assert.ok((await count(1))[0].closed)
    await click(shown)
    assert.ok(await toggle(page).isVisible())

    // Stall the claim so the issue disappears between scheduling and display.
    await page.evaluate(() => {
      const request = navigator.locks.request.bind(navigator.locks)
      navigator.locks.request = (key, options, callback) =>
        new Promise((resolve) => {
          window.release = () => resolve(request(key, options, callback))
          navigator.locks.request = request
        })
    })
    p.issues.push(issue('expired'))
    await publish([p])
    await page.waitForFunction(() => !!window.release)
    p.issues.pop()
    await publish([p])
    await page.evaluate(() => window.release())
    p.issues.push(issue('budget:task:build', 'budget'))
    await publish([p])
    const fresh = (await count(2))[1]
    await click(fresh)
    await page.getByRole('heading', { name: 'Usage & limits' }).waitFor()
    await count(2)
  })

  await t.test('a late permission grant cannot undo another tab’s opt-out', async (t) => {
    const { tab, publish, count } = await fixture(t, { permission: 'default' })
    const a = await tab(),
      b = await tab()
    const p = project('permission')
    await publish([p])
    await settings(a)
    await a.evaluate(() => {
      Notification.requestPermission = () =>
        new Promise((resolve) => {
          window.grant = () => resolve((Notification.permission = 'granted'))
        })
    })
    await toggle(a).click()
    await a.waitForFunction(() => !!window.grant)
    await b.evaluate(() => localStorage.setItem('relay:alerts', 'on'))
    await a.waitForFunction(() => document.querySelector('[aria-label^="Notify me"]').checked)
    await b.evaluate(() => localStorage.setItem('relay:alerts', 'off'))
    await a.waitForFunction(() => !document.querySelector('[aria-label^="Notify me"]').checked)
    await a.evaluate(() => window.grant())
    p.issues.push(issue('later'))
    await publish([p])
    await count(0)
    assert.equal(await a.evaluate(() => localStorage.getItem('relay:alerts')), 'off')
  })

  await t.test('a failed privacy write mutes this tab and closes detailed notices', async (t) => {
    const { tab, publish, count } = await fixture(t, { enabled: true })
    const page = await tab()
    const p = project('private')
    await publish([p])
    p.issues.push(issue('shown'))
    await publish([p])
    await count(1)
    await settings(page)
    await page.evaluate(() => {
      const save = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) {
        if (key === 'relay:alerts:hidden') throw new Error('storage full')
        return save.call(this, key, value)
      }
    })
    await toggle(page, 'Hide details').press('Space')
    await page.getByText(/This tab is muted/).waitFor()
    assert.ok((await count(1))[0].closed)
    p.issues.push(issue('private-title'))
    await publish([p])
    await count(1)
    assert.match(await page.title(), /^\(2\)/)
  })

  await t.test('without Web Locks, tabs still share opaque recent claims', async (t) => {
    const { tab, publish, count } = await fixture(t, { enabled: true })
    const p = project('sensitive')
    for (const page of [await tab(), await tab()])
      await page.evaluate(() => Object.defineProperty(navigator, 'locks', { value: undefined }))
    await publish([p])
    p.issues.push(issue('secret'))
    await publish([p])
    await count(1)
    await publish([p])
    await count(1)
  })

  for (const permission of ['default', 'denied', 'unsupported'])
    await t.test('phone settings with permission ' + permission, async (t) => {
      const { tab, publish, count } = await fixture(t, { permission, width: 360 })
      const page = await tab()
      const p = project('phone')
      await publish([p])
      await settings(page)
      if (permission === 'unsupported') {
        await page.getByText(/notifications are unavailable/).waitFor()
        assert.equal(await toggle(page).count(), 0)
      } else {
        if (permission === 'default') await toggle(page).click()
        await page.getByText(/Notifications are blocked/).waitFor()
        assert.equal(await toggle(page).isChecked(), false)
      }
      assert.ok(await page.locator('.pref-content').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      assert.equal(await page.evaluate(() => window.prompts), permission === 'default' ? 1 : 0)
      p.issues.push(issue('approval', 'permission'))
      await publish([p])
      await count(0)
      assert.match(await page.title(), /^\(1\)/)
    })
})
