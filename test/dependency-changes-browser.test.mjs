import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const task = (id, title, fields = {}) => ({
  id,
  title,
  worker: 'June',
  status: 'queued',
  deps: [],
  context: '',
  expected: '',
  at: 100,
  ...fields,
})
const api = task('api', 'Settle API contract')
const docs = task('docs', 'Review migration guide', { worker: 'Vega' })
const types = task('types', 'Publish shared types')
const client = task('client', 'Generate client bindings', { worker: 'Iris', assignmentVersion: 'client-v1' })
const context = 'Keep the legacy import working.'
const workers = ['June', 'Vega', 'Iris'].map((name, skin) => ({
  id: name,
  name,
  role: 'Engineer',
  skin,
  chat: [],
}))

// Update the existing Details tree as live snapshots would. Nothing is sent
// outside the page, including direct submissions that bypass the footer.
async function harness() {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
        import { createRoot } from 'react-dom/client'
        import { flushSync } from 'react-dom'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import { Details } from './src/Details'
        const root = createRoot(document.querySelector('.modal'))
        window.calls = []
        const act = async (type, data) => window.calls.push({ type, data })
        const close = () => root.render(null)
        window.show = ({ p, panel }) => flushSync(() =>
          root.render(<Details p={p} panel={panel} act={act} close={close} />))
      `,
    },
    define: { 'process.env.NODE_ENV': '"production"' },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  return { script: output('.js'), style: output('.css') }
}

async function form(t, browser, bundle, tasks, { phone = false, edit = false } = {}) {
  const viewport = phone ? { width: 390, height: 844 } : { width: 1366, height: 768 }
  const page = await browser.newPage({ viewport, offline: true, isMobile: phone, hasTouch: phone })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  t.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })
  page.setDefaultTimeout(5000)
  await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
    <div class="app"><div class="shade panel-task"><div class="modal" role="dialog"></div></div></div>`)
  await page.addStyleTag({ content: bundle.style })
  await page.addScriptTag({ content: bundle.script })
  const panel = { kind: 'task', id: edit ? client.id : undefined }
  const publish = (tasks) =>
    page.evaluate((snapshot) => window.show(snapshot), {
      panel,
      p: {
        id: 'catalog',
        name: 'Catalog',
        cwd: '/fixture/catalog',
        paused: true,
        workers,
        tasks,
        messages: [],
        issues: [],
        events: [],
        notes: [],
      },
    })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const save = button(edit ? 'Save changes' : 'Assign task')
  const choice = (id) => page.locator('input[name=deps][value="' + id + '"]')
  const condition = (id, name) =>
    page.getByRole('radio', { name, exact: true }).and(page.locator('[name="condition-' + id + '"]'))
  const code = (id) => condition(id, 'Code present')
  const result = (id) => condition(id, 'Result available')
  const alert = page.getByRole('alert').filter({ hasText: 'Prerequisite unavailable' })
  const codeAlert = page.getByRole('alert').filter({ hasText: 'Choose Result available' })
  const calls = () => page.evaluate(() => window.calls)
  await publish(tasks)
  if (edit) await button('Edit').click()
  else {
    await page.locator('[name=title]').fill(client.title)
    await page.getByLabel(/^Assign to/).selectOption(client.worker)
  }
  await page.locator('[name=context]').fill(context)
  if (!(await choice(api.id).isVisible())) await page.getByText('Start after…', { exact: true }).click()

  async function cannotSubmit() {
    assert.ok(await save.isDisabled())
    await page.locator('form').evaluate((form) => form.requestSubmit())
    assert.deepEqual(await calls(), [])
  }
  async function blocked(title, condition) {
    assert.ok(await alert.isVisible(), 'A selected prerequisite disappeared without a warning')
    const text = await alert.innerText()
    assert.ok(text.includes(title), text)
    assert.ok(text.includes(condition), text)
    assert.ok(await alert.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), 'Warning overflows its box')
    await cannotSubmit()
  }
  async function submit(deps, codeDeps) {
    assert.equal(await alert.count(), 0)
    assert.deepEqual(await calls(), [], 'Removing a prerequisite must not submit the form')
    await save.click()
    await save.waitFor({ state: 'detached' })
    const sent = await calls()
    assert.equal(sent.length, 1)
    const [{ type, data }] = sent
    assert.equal(type, edit ? 'editTask' : 'task')
    assert.equal(data.id, panel.id)
    assert.equal(data.title, client.title)
    assert.equal(data.context, context)
    assert.equal(data.worker, client.worker)
    if (edit) assert.equal(data.expectedAssignmentVersion, client.assignmentVersion)
    assert.deepEqual(data.deps.toSorted(), deps.toSorted())
    assert.deepEqual(data.codeDeps.toSorted(), codeDeps.toSorted())
  }
  const action = alert.getByRole('button', { name: 'Remove prerequisite', exact: true })
  const remove = () => (phone ? action.tap() : action.click())
  return { publish, choice, code, result, blocked, cannotSubmit, remove, submit, save, alert, codeAlert }
}

test('task prerequisites across incoming project snapshots', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium to test task prerequisites')
  }
  t.after(() => browser.close())
  const bundle = await harness()
  for (const phone of [true, false]) {
    await t.test(
      (phone ? 'phone' : 'desktop') + ' retains the draft and other selections after cancellation',
      async (t) => {
        const history = Array.from({ length: 36 }, (_, i) =>
          task('batch-' + i, 'Validate import batch ' + i, { status: 'completed' }),
        )
        const f = await form(t, browser, bundle, [...history, api, docs, types], { phone })
        await f.choice(api.id).check()
        await f.code(api.id).check()
        await f.choice(docs.id).check()
        await f.choice(types.id).check()
        await f.code(types.id).check()
        await f.publish([types, docs, ...history, api, task('extra', 'Check stock counts')])
        assert.equal(await f.alert.count(), 0)
        assert.ok(await f.save.isEnabled())
        assert.ok(await f.code(api.id).isChecked())
        assert.ok(await f.choice(docs.id).isChecked())
        await f.publish([types, docs, ...history, { ...api, status: 'cancelled' }])
        await f.blocked(api.title, 'Code present')
        await f.remove()
        assert.ok(await f.code(types.id).isChecked())
        await f.submit([types.id, docs.id], [types.id])
      },
    )
  }

  await t.test('cancelling the only choice still requires explicit removal', async (t) => {
    const f = await form(t, browser, bundle, [api])
    await f.choice(api.id).check()
    await f.code(api.id).check()
    await f.publish([{ ...api, status: 'cancelled' }])
    await f.blocked(api.title, 'Code present')
    await f.remove()
    await f.submit([], [])
  })

  await t.test('an identically titled replacement must be selected explicitly', async (t) => {
    const f = await form(t, browser, bundle, [api])
    await f.choice(api.id).check()
    await f.code(api.id).check()
    const replacement = { ...api, id: 'new-api' }
    await f.publish([replacement])
    await f.blocked(api.id, 'Code present')
    assert.equal(await f.choice(replacement.id).isChecked(), false)
    await f.choice(replacement.id).check()
    await f.blocked(api.id, 'Code present')
    await f.remove()
    await f.submit([replacement.id], [])
  })

  const plan = { ...docs, planOnly: true, status: 'completed' }
  const child = { ...api, parent: client.id, status: 'working' }
  const cancelled = { ...child, status: 'cancelled' }
  await t.test('read-only plans provide a result while ordinary tasks can still require code', async (t) => {
    const f = await form(t, browser, bundle, [api, plan])
    await f.choice(plan.id).check()
    assert.ok(await f.result(plan.id).isChecked())
    assert.ok(await f.code(plan.id).isDisabled())
    await f.choice(api.id).check()
    await f.code(api.id).check()
    await f.submit([plan.id, api.id], [api.id])
  })

  await t.test('a lead retains its delegated child as a report across cancellation', async (t) => {
    const lead = { ...client, status: 'waiting', deps: [child.id, types.id], codeDeps: [types.id] }
    const f = await form(t, browser, bundle, [lead, child, types], { edit: true })
    assert.ok(await f.choice(child.id).isChecked())
    assert.ok(await f.choice(child.id).isDisabled())
    assert.ok(await f.code(child.id).isEnabled())
    await f.publish([lead, cancelled, types])
    assert.ok(await f.choice(child.id).isChecked())
    assert.ok(await f.choice(child.id).isDisabled())
    assert.ok(await f.result(child.id).isChecked())
    assert.ok(await f.code(child.id).isDisabled())
    assert.ok(await f.choice(types.id).isEnabled())
    await f.submit(lead.deps, lead.codeDeps)
  })

  await t.test('cancellation blocks a newly drafted code gate until the lead chooses results', async (t) => {
    const lead = { ...client, status: 'waiting', deps: [child.id], codeDeps: [] }
    const f = await form(t, browser, bundle, [lead, child], { edit: true })
    await f.code(child.id).check()
    assert.ok(await f.save.isEnabled())
    await f.publish([lead, cancelled])
    assert.ok(await f.code(child.id).isChecked())
    assert.ok(await f.code(child.id).isDisabled())
    assert.ok(await f.codeAlert.isVisible())
    await f.cannotSubmit()
    await f.result(child.id).check()
    assert.equal(await f.codeAlert.count(), 0)
    await f.submit(lead.deps, [])
  })

  await t.test('legacy code gates stay selected until explicitly changed to results', async (t) => {
    const deps = [cancelled.id, plan.id, types.id]
    const lead = { ...client, status: 'waiting', deps, codeDeps: deps }
    const tasks = [lead, cancelled, plan, types]
    // Disabled radios are absent from FormData. Editing only the context
    // must still send all saved requirements.
    const unchanged = await form(t, browser, bundle, tasks, { edit: true })
    assert.equal(await unchanged.codeAlert.count(), 0)
    await unchanged.submit(deps, deps)
    const f = await form(t, browser, bundle, tasks, { edit: true })
    for (const id of [cancelled.id, plan.id]) {
      assert.ok(await f.code(id).isChecked())
      assert.ok(await f.code(id).isDisabled())
      await f.result(id).check()
      assert.ok(await f.choice(id).isChecked())
      assert.ok(await f.code(id).isDisabled())
    }
    await f.submit(deps, [types.id])
  })

  await t.test('only the delegating lead can retain a cancelled result on a shared path', async (t) => {
    const lead = { ...client, status: 'waiting', deps: [child.id] }
    const other = { ...types, status: 'waiting', deps: [child.id] }
    const downstream = { ...docs, status: 'waiting', deps: [other.id] }
    const f = await form(t, browser, bundle, [lead, child, other, downstream])
    await f.choice(lead.id).check()
    await f.choice(downstream.id).check()
    await f.publish([lead, cancelled, other, downstream])
    await f.blocked(downstream.title, 'Result available')
    assert.equal(await f.choice(cancelled.id).count(), 0)
    assert.equal(await f.choice(other.id).count(), 0)
    assert.ok(await f.choice(lead.id).isChecked())
    await f.remove()
    await f.submit([lead.id], [])
  })

  const waiting = { ...api, status: 'waiting', deps: [types.id] }
  await t.test('a saved code prerequisite becomes invalid through an upstream cancellation', async (t) => {
    const saved = { ...client, status: 'waiting', deps: [api.id], codeDeps: [api.id] }
    const f = await form(t, browser, bundle, [saved, waiting, types], { edit: true })
    assert.ok(await f.code(api.id).isChecked())
    await f.publish([saved, waiting, { ...types, status: 'cancelled' }])
    await f.blocked(api.title, 'Code present')
    await f.remove()
    await f.submit([], [])
  })

  await t.test('a concurrent edit would turn an unsaved prerequisite into a cycle', async (t) => {
    const f = await form(t, browser, bundle, [client, waiting, types], { edit: true })
    await f.choice(api.id).check()
    // Only the draft depends on api. The persisted graph api → types → client is valid.
    await f.publish([client, waiting, { ...types, status: 'waiting', deps: [client.id] }])
    await f.blocked(api.title, 'Result available')
    await f.remove()
    await f.submit([], [])
  })
})
