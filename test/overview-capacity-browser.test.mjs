import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const origin = 'http://127.0.0.1:49197'
const full = { limit: 3, revision: 4, occupied: 3, connecting: 1 }

function project(id, demo = false) {
  const at = Date.now()
  const workers = ['builder', 'lead'].map((name) => ({ id: name, name, role: 'Engineer', skin: 1, chat: [] }))
  if (!demo) workers.push({ ...workers[0], id: 'dev', name: 'Dev', run: { key: 'running', turn: 'started' } })
  if (id === 'north') workers.push({ ...workers[0], id: 'qa', name: 'QA', run: { key: 'connecting' } })
  return {
    id,
    demo,
    name: id,
    cwd: '/repo/' + id,
    branch: 'main',
    workers,
    brief: { goals: '', constraints: '', conventions: '' },
    notes: [],
    messages: [],
    events: [],
    issues:
      id === 'north' ? [{ id: 'issue', kind: 'question', title: 'Keep this API?', worker: 'lead', at }] : [],
    tasks: [{ id: 'task', title: 'Build ' + id, status: 'queued', worker: 'builder', at, deps: [] }],
    usage: {
      workers: workers.map(({ id, run }) => ({
        worker: id,
        active: !!run,
        startedAt: run?.turn ? at : undefined,
        turns: 0,
        elapsedMs: 0,
      })),
      limits: { concurrent: 0, peer: 0, turns: 0 },
      roots: [],
      waits: [
        {
          kind: 'capacity',
          workspace: true,
          reason: 'Waiting for a workspace turn slot.',
          worker: 'builder',
          root: 'task:task',
          task: 'task',
        },
      ],
    },
  }
}

// Route the production main → Work → Overview path entirely in memory.
async function fixture(t, browser, output, width) {
  const page = await browser.newPage({
    offline: true,
    viewport: { width, height: width === 320 ? 568 : 844 },
    hasTouch: width < 700,
    isMobile: width < 700,
  })
  page.setDefaultTimeout(5000)
  const errors = [],
    calls = [],
    replies = []
  page.on('pageerror', (e) => errors.push(e.message))
  t.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })
  const demo = project('example', true)
  const real = [project('north'), project('south')]
  const snapshot = { projects: [demo, ...real], online: true, signedIn: true }
  await page.route('**/*', async (route) => {
    const url = route.request().url()
    if (url === origin + '/')
      return route.fulfill({
        contentType: 'text/html',
        body:
          '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>' +
          output('.css') +
          '</style><body style="margin:0"><div id="root"></div><script src="/app.js"></script>',
      })
    if (url === origin + '/app.js')
      return route.fulfill({ contentType: 'text/javascript', body: output('.js') })
    if (url === origin + '/relay.svg') return route.fulfill({ status: 204 })
    if (url === origin + '/api/state') return route.fulfill({ json: snapshot })
    if (url === origin + '/api/action') {
      const body = route.request().postDataJSON()
      if (body.type === 'history') return route.fulfill({ json: { result: [] } })
      calls.push(body)
      const next = replies.shift()
      if (next) return route.fulfill(await next.promise)
    }
    errors.push(url)
    return route.abort()
  })
  await page.addInitScript(
    (theme) => {
      localStorage.setItem('relay:prefs', JSON.stringify({ theme, start: 'overview' }))
      localStorage.setItem('relay:project', 'example')
      window.EventSource = class {
        constructor() {
          window.publish = (data) => this.onmessage({ data: JSON.stringify(data) })
        }
        close() {}
      }
    },
    width === 390 ? 'dark' : 'light',
  )
  await page.goto(origin + '/')
  await page.waitForFunction(() => !!window.publish)
  const section = page.getByRole('region', { name: 'Workspace turns' })
  const button = (name) => section.getByRole('button', { name, exact: true })
  const input = section.getByRole('textbox', { name: 'Concurrent turns' })
  async function publish(capacity, projects = [demo, ...real]) {
    snapshot.workspaceCapacity = capacity
    snapshot.projects = projects
    await page.evaluate((s) => window.publish(s), snapshot)
    await page.locator('.ov').waitFor()
  }
  async function fits() {
    assert.ok(
      await section.evaluate((el) => {
        const work = el.closest('.work')
        return (
          work.scrollWidth <= work.clientWidth + 1 &&
          [el, ...el.querySelectorAll('input,button')].every((control) => {
            const box = control.getBoundingClientRect()
            return (
              box.left >= 0 && box.right <= innerWidth + 1 && control.scrollWidth <= control.clientWidth + 1
            )
          })
        )
      }),
      'Workspace controls fit at ' + width,
    )
  }
  async function submit(limit, expectedRevision) {
    const reply = Promise.withResolvers()
    replies.push(reply)
    const sent = page.waitForRequest(
      (req) => req.url() === origin + '/api/action' && req.postDataJSON().type === 'workspaceCapacity',
    )
    if (width < 700) await button('Save limit').tap()
    else await button('Save limit').press('Enter')
    const { key, ...body } = (await sent).postDataJSON()
    assert.ok(key)
    assert.deepEqual(body, { type: 'workspaceCapacity', project: 'north', limit, expectedRevision })
    await button('Saving…').waitFor()
    return reply.resolve
  }
  return { page, section, input, button, calls, publish, fits, submit, demo, real }
}

test('workspace turn limit in Overview', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (e) {
    if (!e.message.includes("Executable doesn't exist")) throw e
    return t.skip('Install Playwright Chromium for Overview capacity checks')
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
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text

  await t.test(
    'real repositories only, explicit review of a changed revision, late POST cannot roll back a newer value',
    async (t) => {
      const { page, section, input, button, calls, publish, fits, submit, demo } = await fixture(
        t,
        browser,
        output,
        1366,
      )
      await publish(full, [demo])
      await page.getByText('Demo projects', { exact: true }).waitFor()
      assert.equal(await section.count(), 0)
      await publish(undefined)
      const decisions = page.getByRole('region', { name: 'Needs you' })
      await decisions.waitFor()
      assert.equal(await section.count(), 0)
      await publish(full)
      await section.waitFor()
      assert.ok((await decisions.boundingBox()).y < (await section.boundingBox()).y)
      assert.match(await section.innerText(), /3 \/ 3 slots in use \(1 connecting\) · 2 waiting/)
      const toggle = button('Edit limit')
      await toggle.press('Space')
      assert.ok(await input.evaluate((el) => el === document.activeElement))
      assert.equal(await input.inputValue(), '3')
      const save = button('Save limit')
      assert.ok(await save.isDisabled())
      for (const invalid of ['', ' ', '-1', '1.5', '51', '1e1']) {
        await input.fill(invalid)
        assert.equal(await input.getAttribute('aria-invalid'), 'true')
        assert.ok(await save.isDisabled())
      }
      await input.fill('50')
      await publish({ ...full, occupied: 2, connecting: 0 })
      await section.getByText(/2 \/ 3 slots/).waitFor()
      assert.equal(await input.inputValue(), '50')
      assert.ok(await save.isEnabled())
      await publish({ ...full, limit: 7, revision: 5 })
      await section.getByText(/current limit is 7/).waitFor()
      assert.ok(await save.isDisabled())
      await publish({ ...full, revision: 6 })
      await section.getByText(/back to 3/).waitFor()
      await input.press('Enter')
      assert.equal(await input.inputValue(), '50')
      assert.ok(await save.isDisabled())
      await button('Keep my draft').press('Enter')
      assert.ok(await input.evaluate((el) => el === document.activeElement))
      assert.deepEqual(calls, [])
      await fits()
      const finish = await submit(50, 6)
      await section.getByRole('form').evaluate((el) => el.requestSubmit())
      await publish({ ...full, limit: 50, revision: 7 })
      assert.equal(await section.getByRole('alert').count(), 0)
      await publish({ ...full, limit: 4, revision: 8 })
      finish({ json: { result: 7 } })
      await toggle.waitFor()
      assert.match(await section.innerText(), /3 \/ 4 slots/)
      assert.match(await section.innerText(), /Changed since your save/)
      await toggle.press('Enter')
      assert.equal(await input.inputValue(), '4')
      await page.keyboard.type('5')
      assert.equal(await input.inputValue(), '5')
      const conflict = await submit(5, 8)
      await publish({ ...full, limit: 12, revision: 9 })
      conflict({ status: 409, json: { error: 'Limit changed elsewhere.' } })
      await section.getByText(/current limit is 12/).waitFor()
      assert.equal(await input.inputValue(), '5')
      assert.ok(await save.isDisabled())
      await input.press('Escape')
      assert.ok(await toggle.evaluate((el) => el === document.activeElement))
      assert.equal(calls.length, 2)
    },
  )

  for (const width of [390, 320])
    await t.test(
      'phone at ' + width + 'px preserves failed edits, confirms revisions and shows over-limit occupancy',
      async (t) => {
        const { section, input, button, calls, publish, fits, submit, real } = await fixture(
          t,
          browser,
          output,
          width,
        )
        for (const p of real) p.usage.waits = []
        await publish({ ...full, revision: 0, limit: 0 })
        await section.getByText(/Unlimited · 0 waiting/).waitFor()
        await button('Edit limit').tap()
        await input.fill('1')
        assert.match(await section.innerText(), /demo work, commands and Codex sessions outside Relay/)
        assert.match(await section.innerText(), /start queued work immediately.*submitted turns finish/s)
        await fits()
        const fail = await submit(1, 0)
        fail({ status: 500, json: { error: 'Limit could not be saved.' } })
        await section.getByRole('alert').waitFor()
        assert.equal(await input.inputValue(), '1')
        await fits()
        const lowered = await submit(1, 0)
        lowered({ json: { result: 1 } })
        await section.getByText(/Saved limit · 1 · Updating usage/).waitFor()
        assert.doesNotMatch(await section.innerText(), /Unlimited/)
        await button('Edit limit').tap()
        assert.equal(await input.inputValue(), '1')
        assert.ok(await button('Save limit').isDisabled())
        await publish({ ...full, revision: 1, limit: 1 })
        await section.getByText(/3 \/ 1 slots in use/).waitFor()
        await input.fill('0')
        const raised = await submit(0, 1)
        await publish({ ...full, revision: 2, limit: 0 })
        raised({ json: { result: 2 } })
        await button('Edit limit').waitFor()
        assert.match(await section.innerText(), /Unlimited · 0 waiting · Saved/)
        await fits()
        assert.equal(calls.length, 3)
      },
    )
})
