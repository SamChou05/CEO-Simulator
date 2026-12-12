import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const relay = 'http://127.0.0.1:49325/'
const url = 'http://127.0.0.1:49326/cart'
const key = 'relay:preview:checks:Garden'
// Checks share a label and URL. Ada captured the original issue, but Bo owns the fix.
const check = {
  id: 'private-cart-check',
  taskId: 'repair',
  worker: 'ada',
  annotation: {
    id: 2,
    label: 'Total',
    note: 'Add two apples and check the total.',
    url,
    viewport: { name: 'Mobile', width: 390, height: 844 },
    rect: { x: 15, y: 20, width: 170, height: 40 },
  },
  expected: 'Four dollars',
  actual: 'Two dollars',
}
const decoy = {
  ...check,
  id: 'private-other-check',
  taskId: 'other',
  annotation: { ...check.annotation, id: 1, note: 'Add one pear instead.' },
}
const attempt = {
  id: 'cart-attempt',
  turn: 'cart-turn',
  worker: 'bo',
  cwd: '/fixture/blue',
  status: 'completed',
  shared: false,
  startedAt: 2000,
  endedAt: 3000,
  after: { branch: 'blue', revision: 'c'.repeat(40), dirty: false },
}
const task = {
  id: check.taskId,
  title: 'Fix checkout',
  worker: attempt.worker,
  status: 'completed',
  assignmentVersion: 'a'.repeat(32),
  attempts: [attempt],
  at: 1000,
  deps: [],
  context: '',
  expected: '',
  result: 'Updated the total.',
  evidence: { kind: 'preview', edited: false, text: check.annotation.note },
}
const retry = {
  ...task,
  attempts: [attempt, { ...attempt, id: 'next-attempt', turn: 'next-turn', startedAt: 4000, endedAt: 5000 }],
}
const replacements = [
  retry,
  { ...task, worker: 'ada', attempts: [{ ...attempt, worker: 'ada', cwd: '/fixture/red' }] },
  { ...task, assignmentVersion: 'b'.repeat(32) },
]
const project = {
  id: 'Garden',
  name: 'Garden',
  cwd: '/fixture',
  branch: 'main',
  workers: ['ada', 'bo'].map((id, i) => ({
    id,
    name: i ? 'Bo' : 'Ada',
    cwd: i ? attempt.cwd : '/fixture/red',
    branch: i ? 'blue' : 'red',
    skin: i,
    chat: [],
  })),
  notes: [],
  issues: [],
  messages: [],
  events: [],
}

// Keep a mounted panel across live project updates. Route the exact panel from TaskPanel.
async function harness() {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const { outputFiles } = await build({
    absWorkingDir: root,
    write: false,
    bundle: true,
    outdir: 'memory',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    stdin: {
      resolveDir: root,
      loader: 'tsx',
      contents: `
      import { createRoot } from 'react-dom/client'
      import { flushSync } from 'react-dom'
      import { Details } from './src/Details'
      import Preview from './src/preview/Preview'
      import './src/style.css'
      import './src/workspace.css'
      import './src/themes.css'
      const root = createRoot(document.querySelector('main'))
      let p, panel
      function render() {
        const Component = panel.kind === 'preview' ? Preview : Details
        const snapshot = { online: false, projects: [p] }
        root.render(<Component {...{ p, panel, open, snapshot, act: window.action, close: () => {} }} />)
      }
      function open(next) {
        if (window.replacement) p = window.replacement
        panel = next
        window.opened = next
        render()
      }
      window.snapshot = (project, id) => {
        p = project
        if (id) panel = { kind: 'task', id }
        flushSync(render)
      }
    `,
    },
  })
  const asset = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  return (
    '<!doctype html><style>' +
    asset('.css') +
    '</style><div class="app"><div class="shade panel-preview"><main class="modal"></main></div></div><script>' +
    asset('.js') +
    '</script>'
  )
}

function withTask(fix) {
  return { ...project, tasks: [{ ...task, id: 'unlinked' }, fix] }
}

test('task details → manual Preview retest', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium to run Preview retests')
  }
  t.after(() => browser.close())
  const html = await harness()

  async function setup(t) {
    const context = await browser.newContext({ offline: true, viewport: { width: 1366, height: 850 } })
    context.setDefaultTimeout(5000)
    const errors = []
    const visits = []
    const actions = []
    t.after(async () => {
      await context.close()
      assert.deepEqual(errors, [])
      assert.deepEqual(actions, [], 'Retests and screenshots must stay in this browser')
    })
    context.on('weberror', (e) => errors.push(e.error().message))
    await context.exposeFunction('action', (...args) => actions.push(args))
    await context.route('**/*', (route) => {
      const req = route.request()
      const headers = JSON.stringify(req.headers())
      if (
        /private-cart|cart-attempt|cart-turn|Both apples counted|data:image|blob:|iVBORw0KGgo/i.test(headers)
      )
        errors.push('Private observation in request headers')
      if (req.method() === 'GET' && !req.postDataBuffer() && req.resourceType() === 'document') {
        if (req.url() === relay) return route.fulfill({ contentType: 'text/html', body: html })
        if (req.url() === url && !req.headers().referer) {
          visits.push(req.url())
          return route.fulfill({
            contentType: 'text/html',
            body: '<!doctype html><style>h1{background:#008899;color:white;padding:20px}</style><h1>Total $4</h1>',
          })
        }
      }
      errors.push(req.method() + ' ' + req.url())
      return route.abort()
    })
    const page = await context.newPage()
    await page.goto(relay)
    await page.evaluate(
      ([key, rows]) => localStorage.setItem(key, JSON.stringify(rows)),
      [key, [decoy, check]],
    )
    const button = (name) => page.getByRole('button', { name, exact: true })
    const snapshot = (fix, id) => page.evaluate(([p, id]) => window.snapshot(p, id), [withTask(fix), id])
    const read = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), key)
    async function consent(fix = task) {
      const count = visits.length
      await snapshot(fix, task.id)
      await button('Retest fix').click()
      await button('Open preview').waitFor()
      const { reviewTarget, ...route } = await page.evaluate(() => window.opened)
      assert.deepEqual(route, {
        kind: 'preview',
        task: task.id,
        target: check.id,
        reviewedEdit: (await read())[1].editVersion ?? 0,
      })
      if (reviewTarget) assert.equal(reviewTarget.attempt, fix.attempts.at(-1).id)
      await page.getByText(check.annotation.note, { exact: true }).waitFor()
      assert.equal(await page.locator('iframe').count(), 0)
      assert.equal(visits.length, count)
    }
    async function load() {
      const count = visits.length
      await button('Open preview').click()
      const app = page.frameLocator('iframe').frameLocator('iframe').getByText('Total $4')
      await app.waitFor()
      assert.equal(visits.length, count + 1)
      assert.deepEqual(await app.evaluate(() => [innerWidth, innerHeight]), [390, 844])
      return app
    }
    async function attach(app) {
      await page.getByLabel('Choose screenshot').setInputFiles({
        name: 'private-cart.png',
        mimeType: 'image/png',
        buffer: await app.screenshot(),
      })
      await page.getByAltText('Selected screenshot', { exact: true }).waitFor()
    }
    return { page, button, snapshot, read, consent, load, attach, visits }
  }

  await t.test(
    'only the linked check receives the receipt and image, which survive a later run',
    async (t) => {
      const { page, button, snapshot, read, consent, load, attach, visits } = await setup(t)
      await snapshot(task, 'unlinked')
      await page.getByText('Task details', { exact: true }).waitFor()
      assert.equal(await button('Retest fix').count(), 0)
      await consent()
      await page.getByText(attempt.cwd, { exact: true }).waitFor()
      await page.getByText('Bo · Turn ' + attempt.turn, { exact: true }).waitFor()
      assert.deepEqual(visits, [])
      const app = await load()
      await page.getByLabel('Retest notes').fill('Both apples counted')
      await attach(app)
      assert.equal((await read())[1].result, undefined)
      await button('Pass').click()
      await page.locator('[data-result=pass]').waitFor()
      const [other, saved] = await read()
      assert.deepEqual(other, decoy)
      assert.equal(saved.result.status, 'pass')
      assert.ok(saved.result.image.id)
      const { definition, ...binding } = saved.result.receipt
      assert.ok(definition)
      assert.deepEqual(binding, {
        project: project.id,
        check: check.id,
        task: task.id,
        assignmentVersion: task.assignmentVersion,
        worker: task.worker,
        attempt: attempt.id,
        turn: attempt.turn,
        cwd: attempt.cwd,
        ...attempt.after,
      })
      await page.reload()
      await snapshot(task, task.id)
      await page.getByText(/Manual pass · Latest run/).waitFor()
      for (const replacement of replacements) {
        await snapshot(replacement)
        await page.getByText(/Prior manual pass/).waitFor()
      }
      await page.reload()
      await consent(retry)
      await button('Cancel').click()
      const row = page.locator('.pv-check').filter({ hasText: check.annotation.note })
      await row.getByText(/Previous · Passed/).waitFor()
      await row.locator('summary').click()
      await row.getByText(/Both apples counted/).waitFor()
      // Decode a pixel from the saved screenshot after reload.
      const photo = row.getByAltText('Latest retest screenshot', { exact: true })
      const color = await photo.evaluate(async (img) => {
        await img.decode()
        const ctx = document.createElement('canvas').getContext('2d')
        ctx.drawImage(img, 0, 0)
        return [...ctx.getImageData(2, 2, 1, 1).data]
      })
      assert.ok(color.every((value, i) => Math.abs(value - [0, 136, 153, 255][i]) < 6))
      assert.deepEqual((await read())[1], saved)
      await row.getByRole('button', { name: 'Draft feedback for Total' }).click()
      const reference = await page.locator('textarea[name=evidence]').inputValue()
      assert.ok(reference.includes(check.annotation.note))
      assert.doesNotMatch(reference, /private-cart|cart-attempt|cart-turn|data:image|blob:|iVBORw0KGgo/i)
      for (const value of [saved.result.image.id, definition, attempt.cwd, task.assignmentVersion])
        assert.ok(!reference.includes(value))
      assert.deepEqual(visits, [url])
    },
  )

  await t.test('Retest fix holds the clicked run while Preview mounts', async (t) => {
    const { page, button, snapshot, visits } = await setup(t)
    await snapshot(task, task.id)
    await page.evaluate((p) => (window.replacement = p), withTask(retry))
    await button('Retest fix').click()
    await page.getByText(/linked assignment changed/).waitFor()
    assert.equal(await button('Open preview').count(), 0)
    assert.deepEqual(visits, [])
  })

  await t.test('a changed run, owner or assignment invalidates the pending confirmation', async (t) => {
    const { page, button, consent, snapshot, read, visits } = await setup(t)
    for (const replacement of replacements) {
      await consent()
      await snapshot(replacement)
      await page.getByText(/linked assignment changed/).waitFor()
      assert.equal(await button('Open preview').count(), 0)
      assert.equal(await button('Pass').count(), 0)
    }
    assert.deepEqual(visits, [])
    assert.deepEqual(await read(), [decoy, check])
  })

  await t.test(
    'a different branch at the same path stops a retest and preserves the prior observation',
    async (t) => {
      const { page, button, consent, load, read, visits } = await setup(t)
      await page.setViewportSize({ width: 390, height: 844 })
      const changeBranch = (branch, id) =>
        page.evaluate(
          ([p, id]) => window.snapshot(p, id),
          [
            {
              ...withTask(task),
              workers: project.workers.map((w) => (w.id === task.worker ? { ...w, branch } : w)),
            },
            id,
          ],
        )
      await consent()
      await page.getByText('Recorded branch blue').waitFor()
      await load()
      await page.getByLabel('Retest notes').fill('First observation')
      await button('Pass').click()
      await page.locator('[data-result=pass]').waitFor()
      const previous = await read()
      await page.reload()
      await changeBranch('redesign', task.id)
      await page.getByText(/Prior manual pass · Checkout mismatch/).waitFor()
      await button('Retest fix').click()
      const mismatch = page.getByText(/Attempt branch “blue”.*“redesign”/)
      await mismatch.waitFor()
      assert.match(await mismatch.innerText(), /stay with the check only/)
      await page.getByText(/First observation/).waitFor()
      assert.deepEqual(visits, [url])
      await button('Cancel').click()
      await page.getByText('Previous · Passed').waitFor()
      await changeBranch('blue')
      await page.locator('[data-result=pass]').waitFor()
      const retest = page
        .locator('.pv-check')
        .filter({ hasText: check.annotation.note })
        .getByRole('button', { name: 'Retest Total' })
      await retest.click()
      await load()
      await page.getByLabel('Retest notes').fill('Unsaved observation')
      await changeBranch('redesign')
      await page.getByText(/Retest stopped.*“blue”.*“redesign”/).waitFor()
      await changeBranch('blue')
      assert.equal(await button('Pass').count(), 0)
      assert.equal(await page.getByLabel('Unsaved notes').inputValue(), 'Unsaved observation')
      assert.deepEqual(await read(), previous)
      await button('Back to checks').click()
      await changeBranch('redesign')
      await retest.click()
      await load()
      await mismatch.waitFor()
      await button('Fail').click()
      await page.getByText('Previous · Failed').waitFor()
      assert.equal((await read())[1].result.receipt, undefined)
      assert.deepEqual(visits, [url, url, url])
    },
  )

  await t.test('ambiguous attempt IDs leave the manual observation unverified', async (t) => {
    const { page, button, read, consent, load } = await setup(t)
    await consent({ ...task, attempts: [attempt, { ...attempt, turn: 'other-turn' }] })
    await page.getByText(/no verified completed turn/).waitFor()
    await load()
    await button('Fail').click()
    await page.getByText(/Previous · Failed/).waitFor()
    const { result } = (await read())[1]
    assert.equal(result.status, 'fail')
    assert.equal(result.receipt, undefined)
  })

  await t.test('a newer attempt during screenshot storage prevents a stale pass', async (t) => {
    const { page, button, consent, load, attach, read } = await setup(t)
    await consent()
    await attach(await load())
    // Deliver the replacement snapshot between choosing Pass and the image commit.
    await page.evaluate((p) => {
      const add = IDBObjectStore.prototype.add
      IDBObjectStore.prototype.add = function (...args) {
        IDBObjectStore.prototype.add = add
        window.snapshot(p)
        return add.apply(this, args)
      }
    }, withTask(retry))
    await button('Pass').click()
    await page.getByText(/linked assignment changed/).waitFor()
    await button('Back to checks').click()
    assert.equal(await page.locator('[data-result=pass]').count(), 0)
    assert.deepEqual(await read(), [decoy, check])
  })

  await t.test('changing the saved URL requires fresh consent', async (t) => {
    const { page, button, consent, visits } = await setup(t)
    await consent()
    const peer = await page.context().newPage()
    await peer.goto(relay)
    await peer.evaluate((key) => {
      const rows = JSON.parse(localStorage.getItem(key))
      rows[1].annotation.url += '?changed'
      localStorage.setItem(key, JSON.stringify(rows))
    }, key)
    await page.getByText(/checklist changed in another tab/).waitFor()
    assert.equal(await button('Open preview').count(), 0)
    assert.equal(await page.locator('iframe').count(), 0)
    assert.deepEqual(visits, [])
  })
})
