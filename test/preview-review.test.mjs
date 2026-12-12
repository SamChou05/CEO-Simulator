import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const source = await readFile(new URL('../src/preview/taskReceipt.ts', import.meta.url), 'utf8')
const { captureTaskReceipt, currentTaskReceipt, taskReceiptState, parseTaskReceipt } = await import(
  'data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source))
)
const relay = 'http://127.0.0.1:49730/'
const url = 'http://127.0.0.1:49731/cart?mode=local'
const key = 'relay:preview:checks:shop'
const worker = { id: 'ari', name: 'Ari', role: 'Designer', skin: 1, chat: [] }
const attempt = {
  id: 'try-1',
  worker: worker.id,
  turn: 'turn-1',
  cwd: '/fixture',
  status: 'completed',
  startedAt: 100,
  endedAt: 200,
  after: { revision: 'a'.repeat(40), dirty: true, branch: 'main' },
}
const task = {
  id: 'fix',
  title: 'Correct the cart',
  worker: worker.id,
  status: 'blocked',
  at: 10,
  deps: [],
  attempts: [attempt],
  assignmentVersion: 'v1',
  result: 'Changed the total.',
  review: true,
}
const issue = {
  id: 'review-1',
  kind: 'review',
  task: task.id,
  worker: worker.id,
  at: 210,
  title: 'Review cart fix',
  result: task.result,
}
const project = {
  id: 'shop',
  name: 'Shop',
  cwd: attempt.cwd,
  workers: [worker],
  tasks: [task],
  issues: [issue],
  events: [],
  messages: [],
  notes: [],
}
const check = {
  id: 'cart',
  taskId: task.id,
  worker: worker.id,
  annotation: {
    id: 1,
    label: 'Cart total',
    note: 'Local annotation',
    url,
    viewport: { name: 'Mobile', width: 390, height: 844 },
    rect: { x: 10, y: 22, width: 93, height: 27 },
  },
  steps: 'Add two items',
  expected: 'Four dollars',
  actual: 'Two dollars',
  before: { id: 'before', addedAt: 220 },
  result: { status: 'fail', at: 240, actual: 'Still two', image: { id: 'after', addedAt: 250 } },
}
const receipt = captureTaskReceipt(project, check)
const saved = { ...check, result: { ...check.result, receipt } }
const other = {
  ...check,
  id: 'second',
  actual: 'Different observation',
  before: undefined,
  result: undefined,
}

test('only one pending result and the exact latest completed attempt can receive a manual verdict', () => {
  assert.deepEqual(receipt.review, { id: issue.id, at: issue.at })
  assert.equal(receipt.attempt, attempt.id)
  assert.equal(taskReceiptState(project, saved, receipt), 'current')
  assert.equal(
    taskReceiptState(project, { ...saved, result: { ...saved.result, at: 100 } }, receipt),
    'historical',
  )
  assert.doesNotMatch(JSON.stringify(receipt), /mode=local|Local annotation|Changed the total|Still two/)
  const withTask = (patch) => ({ ...project, tasks: [{ ...task, ...patch }] })
  for (const p of [
    { ...project, issues: [] },
    { ...project, issues: [issue, { ...issue, id: 'other' }] },
    { ...project, issues: [issue, { ...issue, closed: 'Dismiss' }] },
    ...[
      { kind: 'permission' },
      { at: 150 },
      { worker: 'other' },
      { turn: 'other' },
      { result: 'different' },
      { proposalId: 'mission' },
      { closed: 'Send back' },
    ].map((patch) => ({ ...project, issues: [{ ...issue, ...patch }] })),
    withTask({ status: 'queued' }),
    withTask({ planOnly: true }),
    withTask({ assignmentVersion: undefined }),
    withTask({ attempts: [attempt, attempt] }),
    ...[
      { endedAt: undefined },
      { endedAt: 300 },
      { endedAt: -1 },
      { endedAt: '200' },
      { status: 'failed' },
      { worker: 'other' },
    ].map((patch) => withTask({ attempts: [{ ...attempt, ...patch }] })),
  ])
    assert.equal(captureTaskReceipt(p, check), undefined)
  for (const p of [
    withTask({ assignmentVersion: 'v2' }),
    withTask({ attempts: [{ ...attempt, id: 'try-2', turn: 'turn-2' }] }),
    { ...project, issues: [{ ...issue, id: 'review-2' }] },
    { ...project, issues: [{ ...issue, at: 220 }] },
  ]) {
    assert.ok(captureTaskReceipt(p, check))
    assert.equal(currentTaskReceipt(p, check, receipt), false)
  }
  for (const review of [null, {}, { id: '', at: 1 }, { id: 'r', at: -1 }])
    assert.equal(parseTaskReceipt({ ...receipt, review }), undefined)
  const accepted = {
    ...withTask({ status: 'completed' }),
    issues: [{ ...issue, closed: 'Accept result', acceptance: { attempt: attempt.id } }],
  }
  assert.equal(currentTaskReceipt(accepted, check, receipt), false, 'consent expired when review closed')
  assert.equal(taskReceiptState(accepted, saved, receipt), 'current')
  accepted.issues[0].acceptance.at = saved.result.at
  assert.equal(taskReceiptState(accepted, saved, receipt), 'current')
  accepted.issues[0].acceptance.at = saved.result.at - 1
  assert.equal(taskReceiptState(accepted, saved, receipt), 'historical', 'verdict arrived after acceptance')
  accepted.issues[0].acceptance.at = saved.result.at + 1
  for (const change of [{ turn: 'other' }, { proposalId: 'proposal' }, { result: 'Different' }]) {
    const changed = { ...accepted, issues: [{ ...accepted.issues[0], ...change }] }
    assert.equal(taskReceiptState(changed, saved, receipt), 'historical')
  }
  accepted.issues[0].acceptance.attempt = 'other'
  assert.equal(taskReceiptState(accepted, saved, receipt), 'historical')
})

async function harness() {
  const { outputFiles } = await build({
    bundle: true,
    write: false,
    jsx: 'automatic',
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
        import { createRoot } from 'react-dom/client'
        import { useState } from 'react'
        import { Details } from './src/Details'
        import Preview from './src/preview/Preview'
        import { storePicture } from './src/preview/pictures'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        window.storePicture = storePicture
        window.actions = []
        const act = async (type,data) => window.actions.push({type,data})
        const panel = {kind:'issue',id:'review-1'}
        function Stack() {
          const [p, update] = useState(window.fixture)
          const [next, show] = useState()
          window.update = update
          function open(child) {
            if (window.replacement) update(window.replacement)
            if (window.edited) window.save([window.edited])
            show(child)
          }
          const close = () => show(undefined)
          return <div className="app">
            <div className="shade panel-issue" style={{display:next?'none':'flex'}}>
              <div className="modal"><Details p={p} panel={panel} foreground={!next} open={open} close={close} act={act}/></div>
            </div>
            {next && <div className="shade panel-preview">
              <div className="modal">
                <button className="back" onClick={close}>Back</button>
                <Preview p={p} panel={next} open={open} close={close}/>
              </div>
            </div>}
          </div>
        }
        createRoot(document.querySelector('main')).render(<Stack/>)
      `,
    },
  })
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  return { script: output('.js'), style: output('.css') }
}

async function fixture(t, browser, app, p = project, width = 390) {
  const page = await browser.newPage({ offline: true, viewport: { width, height: 844 } })
  page.setDefaultTimeout(5000)
  const visits = [],
    errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  t.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })
  await page.route('**/*', (route) => {
    const target = route.request().url()
    if (target === relay)
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><main></main>' })
    visits.push(target)
    return route.fulfill({ contentType: 'text/html', body: '<p>Simulated cart</p>' })
  })
  await page.goto(relay)
  await page.evaluate(
    ({ p, key, saved }) => {
      window.fixture = p
      window.save = (checks) => {
        localStorage.setItem(key, JSON.stringify(checks))
        window.dispatchEvent(new StorageEvent('storage', { key }))
      }
      window.save([saved])
    },
    { p, key, saved },
  )
  await page.addStyleTag({ content: app.style })
  await page.addScriptTag({ content: app.script })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const summary = page.locator('summary').filter({ hasText: 'Preview evidence' })
  const evidence = page.locator('details').filter({ has: summary })
  const update = (next) => page.evaluate((p) => window.update(p), next)
  const save = (items) => page.evaluate((rows) => window.save(rows), items)
  const actions = () => page.evaluate(() => JSON.parse(JSON.stringify(window.actions)))
  await button('Accept result').waitFor()
  return { page, button, visits, summary, evidence, update, actions, save }
}

async function pictures(page) {
  await page.evaluate(async (check) => {
    for (const [slot, picture, size] of [
      ['before', check.before, 64],
      ['latest', check.result.image, 96],
    ]) {
      const canvas = document.createElement('canvas')
      canvas.width = size
      canvas.height = 48
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = slot === 'before' ? '#93463f' : '#335c90'
      ctx.fillRect(0, 0, size, 48)
      ctx.fillStyle = 'white'
      ctx.fillText(slot, 8, 28)
      const blob = await new Promise((done) => canvas.toBlob(done))
      await window.storePicture('shop', check.id, slot, picture, blob)
    }
  }, saved)
}

test('manual Preview evidence in a pending result review', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for this browser test')
  }
  t.after(() => browser.close())
  const app = await harness()
  await t.test('local observations and screenshots are opt-in and stay out of acceptance', async (t) => {
    const reviewChanges = [{ id: 'note', revision: 2 }]
    const { page, button, summary, evidence, visits, actions } = await fixture(t, browser, app, {
      ...project,
      issues: [{ ...issue, reviewChanges }],
    })
    await pictures(page)
    assert.equal(await button('Accept result').isDisabled(), true)
    assert.doesNotMatch(await evidence.textContent(), /cart|Local annotation|Still two/i)
    assert.equal(await evidence.locator('img').count(), 0)
    await summary.click()
    await evidence.getByText(/Matches the recorded attempt/).waitFor()
    const text = await evidence.innerText()
    for (const value of [
      url,
      '390 × 844',
      '93 × 27',
      'Local annotation',
      check.steps,
      check.expected,
      check.actual,
      'Still two',
      attempt.id,
      attempt.turn,
      'serving revision was not verified',
    ])
      assert.ok(text.includes(value), value)
    for (const [name, size] of [
      ['Before screenshot', 64],
      ['Latest retest screenshot', 96],
    ]) {
      await button('Inspect ' + name).click()
      const image = page.getByRole('dialog', { name }).locator('img')
      await image.evaluate((img) => img.decode())
      assert.equal(await image.evaluate((img) => img.naturalWidth), size)
      await button('Close screenshot').click()
    }
    await summary.click()
    await evidence.locator('img').first().waitFor({ state: 'detached' })
    assert.deepEqual(visits, [])
    assert.deepEqual(await actions(), [])
    await page.getByRole('checkbox', { name: /reviewed the changed decisions/ }).check()
    await button('Accept result').click()
    assert.deepEqual(await actions(), [
      { type: 'resolve', data: { id: issue.id, answer: 'Accept result', reviewChanges } },
    ])
  })
  await t.test(
    'an edit with the same check definition during navigation requires fresh consent',
    async (t) => {
      const { page, summary, button, evidence, visits } = await fixture(t, browser, app)
      await summary.click()
      await evidence.getByText(/Matches the recorded attempt/).waitFor()
      await page.evaluate((row) => (window.edited = row), { ...saved, editVersion: 2 })
      await button('Open check').click()
      await page.getByText(/checklist changed in another tab/).waitFor()
      assert.equal(await button('Open preview').count(), 0)
      assert.deepEqual(visits, [])
    },
  )
  await t.test(
    'a conflicting shared branch makes review evidence historical without loading the app',
    async (t) => {
      const { summary, button, evidence, visits, actions, update } = await fixture(t, browser, app, project)
      await summary.click()
      await evidence.getByText(/Matches the recorded attempt/).waitFor()
      await update({ ...project, branch: 'redesign' })
      await evidence.getByText(/Unverified for this attempt/).waitFor()
      await evidence.getByText(/Attempt branch “main”.*“redesign”/).waitFor()
      await button('Open check').click()
      await button('Open preview').waitFor()
      assert.deepEqual(visits, [])
      assert.deepEqual(await actions(), [])
    },
  )
  await t.test('explicit retest updates this review and preserves private feedback on Back', async (t) => {
    const { page, summary, button, visits, evidence, actions, save, update } = await fixture(
      t,
      browser,
      app,
      project,
      1366,
    )
    const feedback = page.getByLabel('Request changes')
    await feedback.fill('Adjust the rounding')
    await save([{ ...saved, result: { ...saved.result, receipt: undefined } }, other])
    await summary.click()
    await evidence.getByText(/Unverified for this attempt/).waitFor()
    const select = evidence.getByRole('combobox', { name: 'Preview check' })
    await select.selectOption(other.id)
    await evidence.getByText(other.actual).waitFor()
    await button('Open check').click()
    await button('Open preview').waitFor()
    assert.deepEqual(visits, [])
    assert.equal(await page.locator('iframe').count(), 0)
    await button('Open preview').click()
    await page.frameLocator('iframe').frameLocator('iframe').getByText('Simulated cart').waitFor()
    assert.deepEqual(visits, [url])
    await page.getByLabel('Retest notes').fill('Correct locally')
    await button('Pass').click()
    await page.waitForFunction(
      (key) => JSON.parse(localStorage.getItem(key))[1].result?.status === 'pass',
      key,
    )
    await button('Back').click()
    await evidence.getByText(/Manual pass · Matches the recorded attempt/).waitFor()
    assert.equal(await select.inputValue(), other.id)
    await evidence.getByText(/Correct locally/).waitFor()
    assert.equal(await feedback.inputValue(), 'Adjust the rounding')
    await update({ ...project, tasks: [{ ...task, assignmentVersion: 'v2' }] })
    await evidence.getByText(/Unverified for this attempt/).waitFor()
    await button('Send back').click()
    assert.deepEqual(await actions(), [
      { type: 'resolve', data: { id: issue.id, revise: true, answer: 'Adjust the rounding' } },
    ])
  })
  await t.test(
    'missing or corrupt pictures, replacement review and indirect links fail closed',
    async (t) => {
      const { page, summary, button, visits, evidence, save, update, actions } = await fixture(
        t,
        browser,
        app,
      )
      await page.evaluate(
        (before) =>
          window.storePicture('shop', 'cart', 'before', before, new Blob(['corrupt'], { type: 'image/png' })),
        check.before,
      )
      await summary.click()
      await evidence.getByText('Screenshot unavailable').nth(1).waitFor()
      assert.equal(await button('Inspect Before screenshot').count(), 0)
      const changed = { ...project, issues: [{ ...issue, at: 220 }] }
      await page.evaluate((p) => (window.replacement = p), changed)
      await button('Open check').click()
      await page.getByText(/linked assignment changed/).waitFor()
      assert.equal(await button('Open preview').count(), 0)
      await button('Back').click()
      await summary.click()
      await evidence.getByText(/Unverified for this attempt/).waitFor()
      await save([{ ...saved, taskId: 'different', earlierTaskIds: [task.id] }])
      await summary.waitFor({ state: 'detached' })
      await save([saved])
      await summary.waitFor()
      assert.equal(await evidence.evaluate((el) => el.open), false)
      assert.doesNotMatch(await evidence.textContent(), /Local annotation|Still two/)
      assert.equal(await evidence.locator('img').count(), 0)
      await update({ ...project, tasks: [task, task] })
      await page.getByText(/task link is ambiguous/).waitFor()
      assert.equal(await summary.count(), 0)
      await update({ ...project, issues: [{ ...issue, closed: 'Accept result' }] })
      await save([saved])
      await page.getByText('Review receipt', { exact: true }).waitFor()
      assert.equal(await summary.count(), 0)
      assert.deepEqual(visits, [])
      assert.deepEqual(await actions(), [])
    },
  )
})
