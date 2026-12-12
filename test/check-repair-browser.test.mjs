import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, makeProject, id } from '../server/store.mjs'
import { reviewCheckRepair } from '../server/checks/repair.mjs'

function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Garden', '/fixture/checkout', 'main')
  p.workers = ['Nova', 'Pip'].map((name, skin) => ({
    id: 'worker-' + skin,
    name,
    skin,
    role: 'Engineer',
    lead: skin === 0,
    chat: [],
  }))
  const worker = p.workers[0].id
  const failed = {
    id: 'failed-run',
    worker,
    cwd: p.cwd,
    branch: p.branch,
    revision: '1'.repeat(40),
    generation: 'generation',
    identity: 'a'.repeat(64),
    fingerprint: 'b'.repeat(64),
    source: 'relay.json',
    name: 'redirects',
    status: 'failed',
    code: 2,
    startedAt: Date.now() - 10_000,
    endedAt: Date.now(),
    reason: 'Untrusted output ONLY_LOCAL',
    stdout: { bytes: 35, digest: 'c'.repeat(64) },
    stderr: { bytes: 55, digest: 'd'.repeat(64) },
  }
  p.paused = true
  p.tasks = [
    {
      id: 'source',
      worker,
      title: 'Migrate redirects',
      context: '',
      files: '',
      expected: '',
      deps: [],
      status: 'waiting',
      requireCheck: true,
      checkGeneration: failed.generation,
      checkReason: 'Check failed.',
      checkRuns: [failed],
      at: failed.startedAt,
    },
  ]
  db.save(p)
  const c = new Coordinator(db, new EventEmitter())
  // Only checkout observation is synthetic. Review, duplicate suppression,
  // retries and task editing go through the actual coordinator and SQLite.
  const gate = Promise.withResolvers()
  let reads = 0
  c.checks.matches = async () => (++reads === 1 ? gate.promise : true)
  const project = c.projects[0]
  const snapshot = () => structuredClone(c.snapshot().projects[0])
  return { c, project, snapshot, gate, reads: () => reads }
}

async function browserPage(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (e) {
    if (!e.message.includes("Executable doesn't exist")) throw e
    return t.skip('Install Playwright Chromium for check repair tests')
  }
  t.after(() => browser.close())
  const result = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import {createRoot} from 'react-dom/client'
        import {flushSync} from 'react-dom'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import {Details} from './src/Details'
        const root=createRoot(document.querySelector('.modal'))
        let p
        window.show = (next,panel=window.panel) => {
          window.panel=panel
          p=next
          flushSync(()=>root.render(<Details p={p} panel={panel} open={open} act={act} close={()=>{window.closedEditor=true}}/>))
        }
        const open=panel=>window.show(p,panel)
        async function act(type,data) {
          const {result,state}=await window.execute(type,data)
          window.show(state)
          return result
        }
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 720 } })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  t.after(() => assert.deepEqual(errors, []))
  await page.route('**/*', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<div class="app"><div class="shade panel-task"><div class="modal"></div></div></div>',
    }),
  )
  await page.goto('https://relay.invalid/')
  const output = (ext) => result.outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  return page
}

test('a failed check yields one reviewed repair on its assigned agent with a durable source link', async (t) => {
  const page = await browserPage(t)
  if (!page) return
  const { c, project, snapshot, gate, reads } = fixture(t)
  const [task] = project.tasks
  const source = { kind: 'task', id: task.id }
  const show = (p, panel) => page.evaluate(([p, panel]) => window.show(p, panel), [p, panel])
  const calls = []
  let drop = true
  await page.exposeFunction('execute', async (type, data) => {
    calls.push({ type, ...data })
    const result = await c.action({ key: id(), type, project: project.id, ...data })
    if (drop) {
      drop = false
      throw new Error('Response lost')
    }
    return { result, state: snapshot() }
  })
  const button = (name) => page.getByRole('button', { name, exact: typeof name === 'string' })
  const prepare = button('Prepare repair'),
    assign = button('Assign repair')
  const goal = page.getByRole('textbox', { name: 'Repair goal' })
  const expected = page.getByRole('textbox', { name: 'Expected result' })
  const form = page.getByRole('form', { name: 'Repair assignment' })
  const noOverflow = async () =>
    assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth))

  const duplicate = snapshot()
  duplicate.tasks[0].checkRuns.push({ ...task.checkRuns[0] })
  await show(duplicate, source)
  assert.equal(await prepare.count(), 0)
  const timeout = snapshot()
  Object.assign(timeout.tasks[0].checkRuns[0], { status: 'timedOut', code: undefined, signal: 'SIGTERM' })
  await show(timeout)
  await prepare.press('Enter')
  assert.match(await form.textContent(), /Timed out/)
  await show(snapshot())
  assert.ok(await assign.isDisabled())
  await button('Close draft').press('Enter')
  await prepare.press('Enter')
  assert.ok(await goal.evaluate((el) => el === document.activeElement))
  await form.getByText('Check reference · Untrusted').press('Enter')
  await noOverflow()
  const initial = snapshot()
  const review = reviewCheckRepair(initial, initial.tasks[0])
  assert.equal(await form.locator('details code').textContent(), review.evidence.text)
  assert.doesNotMatch(review.evidence.text, /ONLY_LOCAL/)
  assert.match(await form.textContent(), /Nova.*Engineer/)
  assert.deepEqual(calls, [])
  await goal.fill('Keep old routes available')
  const renamed = snapshot()
  renamed.workers[0] = { ...renamed.workers[0], role: 'New role' }
  await show(renamed)
  await show(snapshot())
  assert.ok(await assign.isDisabled())
  assert.equal(await goal.inputValue(), 'Keep old routes available')
  await button('Close draft').click()
  await prepare.press('Enter')
  await expected.fill('   ')
  assert.ok(await assign.isDisabled())
  await expected.fill('Explain the fix')
  await assign.press('Enter')
  await button('Assigning…').waitFor()
  await form.evaluate((el) => el.requestSubmit())
  assert.equal(reads(), 1)
  project.workers[0].role = 'Maintainer'
  gate.resolve(true)
  await form.getByRole('alert').waitFor()
  assert.match(await form.textContent(), /changed/)
  assert.equal(calls.length, 1)
  assert.equal(project.tasks.length, 1)
  await show(snapshot())
  await button('Close draft').click()

  // The first creation succeeds but its response is lost. Retrying
  // the same edited fields must recover the exact original task.
  await prepare.click()
  await goal.fill('Keep old routes available')
  await expected.fill('Report the corrected redirect behavior.')
  await assign.click()
  await form.getByText('Response lost').waitFor()
  assert.equal(await goal.inputValue(), 'Keep old routes available')
  await button('Retry assignment').press('Enter')
  await button(/Open repair task/).waitFor()
  assert.deepEqual(calls[1], calls[2])
  assert.equal(reads(), 2)
  assert.equal(project.tasks.length, 2)
  const repair = project.tasks[1]
  assert.equal(repair.worker, task.worker)
  assert.equal(repair.review, true)
  assert.equal(repair.delegation.mode, 'off')
  assert.deepEqual(repair.evidence, review.evidence)
  assert.equal(repair.title, 'Keep old routes available')
  assert.equal(repair.expected, 'Report the corrected redirect behavior.')
  assert.equal(task.status, 'waiting')
  assert.equal(task.checkRuns.length, 1)
  await noOverflow()
  await button(/Open repair task/).press('Enter')
  assert.equal(await button('Reuse task').count(), 0)
  assert.equal(await button('Reassign').count(), 0)
  await button('Edit').click()
  assert.ok(await page.getByRole('combobox', { name: /Assign to/ }).isDisabled())
  assert.ok(await page.locator('[name=review]').isDisabled())
  assert.ok(await page.locator('[name=review]').isChecked())
  assert.ok(await page.locator('[name=evidence]').evaluate((el) => el.readOnly))
  assert.equal(await button('Remove reference').count(), 0)
  assert.equal(await page.locator('[name=delegate]').count(), 0)
  await page.locator('[name=title]').fill('Repair redirects')
  await button('Save changes').click()
  await page.waitForFunction(() => window.closedEditor)
  assert.equal(calls[3].type, 'editTask')
  assert.equal(calls[3].review, true)
  assert.equal(calls[3].delegation, undefined)
  assert.deepEqual(calls[3].evidence, review.evidence)
  assert.equal(repair.title, 'Repair redirects')

  await page.setViewportSize({ width: 1220, height: 820 })
  const cancelled = snapshot()
  cancelled.tasks[1].status = 'cancelled'
  await show(cancelled, source)
  assert.equal(await prepare.count(), 0)
  await button(/Open repair task/)
    .filter({ hasText: 'cancelled' })
    .waitFor()
  await show(snapshot(), source)
  assert.equal(await prepare.count(), 0)
  await button(/Open repair task/).click()
  task.checkRuns.push({ ...task.checkRuns[0], id: 'later-run', status: 'passed', code: 0, reason: undefined })
  await show(snapshot())
  await button('Open original check').press('Enter')
  assert.deepEqual(await page.evaluate(() => window.panel), {
    ...source,
    tab: 'checks',
    source: 'failed-run',
  })
  const selected = page.locator('.tc-run[open]')
  assert.match(await selected.textContent(), /failed-run/)
  assert.ok(await selected.locator('summary').evaluate((el) => el === document.activeElement))
  assert.equal(await prepare.count(), 0)
  const missing = snapshot()
  missing.tasks[0].checkRuns.shift()
  await show(missing, { kind: 'task', id: repair.id })
  assert.equal(await button('Open original check').count(), 0)
  await page.getByText(/Original check unavailable/).waitFor()
  assert.equal(calls.length, 4)
})
