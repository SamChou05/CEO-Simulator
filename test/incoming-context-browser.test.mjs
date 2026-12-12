import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { chromium } from 'playwright'
import { Coordinator } from '../server/coordinator.mjs'
import { checkDeferred, deferredFor, deferredQueue } from '../server/deferred-messages.mjs'
import { Store, makeProject } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

const text = '  Policy 💡\r\n<raw>  '
function fixture() {
  const project = makeProject('Web', '/fixture/web', 'main')
  const api = makeProject('Backend', '/fixture/api', 'main')
  api.notes.push({ id: 'policy', text, at: 20, revision: 4, decision: true })
  project.workers = ['Iris', 'Niko'].map((name, skin) => ({
    name,
    id: name,
    role: 'Engineer',
    chat: [],
    skin,
    lead: !skin,
  }))
  project.workers[1].cwd = '/fixture/branch'
  const row = (id, attrs) => ({
    id,
    text: id,
    kind: 'message',
    to: 'Iris',
    at: 20,
    state: 'sent',
    defer: true,
    ...attrs,
  })
  // Equal clocks and a later timestamp on the earliest entry exercise real dispatch order.
  project.messages = [
    row('gone', { dismissed: true }),
    row('reserved', { attempt: 'pending' }),
    row('problem', { failed: true }),
    row('elsewhere', { to: 'Niko', state: 'received' }),
    row('arrived', { state: 'received' }),
    row('update', { updateId: 'team', createdByUser: true }),
    row('selection', {
      createdByUser: true,
      text,
      noteSource: {
        project: api.id,
        note: 'policy',
        revision: 4,
        decision: true,
        at: 20,
        start: 0,
        end: text.length,
      },
    }),
    row('handoff', {
      at: 23,
      kind: 'handoff',
      from: 'Niko',
      text: 'Ready',
      files: 'á.ts',
      remaining: 'Run tests',
    }),
  ]
  return [project, api]
}
test('quota uses UTF-8 for all charged fields, including failed and reserved deliveries', () => {
  const [p] = fixture()
  const queue = deferredQueue(p, 'Iris')
  assert.deepEqual(queue.ready, deferredFor(p, 'Iris'))
  assert.deepEqual(
    queue.ready.map((m) => m.id),
    ['handoff', 'selection', 'update'],
  )
  const bytes = Buffer.byteLength('reservedproblemupdate' + text + 'Readyá.tsRun tests')
  assert.equal(queue.bytes, bytes)
  const exact = { defer: true, text: 'x'.repeat(16 * 1024 - bytes - 4) + '💡' }
  checkDeferred(p, 'Iris', exact)
  assert.throws(() => checkDeferred(p, 'Iris', { ...exact, files: 'x' }), /16 KiB/)
  for (let i = 0; i < 3; i++) {
    const extra = { defer: true, to: 'Iris', state: 'sent', text: 'a' }
    checkDeferred(p, 'Iris', extra)
    p.messages.unshift(extra)
  }
  assert.throws(() => checkDeferred(p, 'Iris', { defer: true, text: 'x' }), /8 deferred messages/)
})

async function mount(t, browser, output, width) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const [project, api] = fixture()
  const messages = project.messages.splice(0)
  db.save(project)
  db.save(api)
  const c = new Coordinator(db, Object.assign(new EventEmitter(), { online: false, signedIn: true }))
  const [p] = c.projects
  p.messages = messages
  const page = await browser.newPage({
    offline: true,
    locale: 'en-US',
    viewport: { width, height: width === 320 ? 568 : 740 },
  })
  page.setDefaultTimeout(5500)
  const errors = [],
    actions = []
  page.on('pageerror', (e) => errors.push(e.message))
  t.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })
  await page.route('**/*', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
    if (path === '/relay.svg') return route.fulfill({ status: 204 })
    if (path === '/api/state') return route.fulfill({ json: c.snapshot() })
    const command = path === '/api/action' && route.request().postDataJSON()
    if (command.type !== 'dismissDeferred') {
      errors.push(command.type || path)
      return route.abort()
    }
    actions.push(command)
    return route.fulfill({ json: { result: await c.action(command) } })
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate((s) => {
    window.EventSource = class {
      set onmessage(fn) {
        window.publish = (value) => fn({ data: JSON.stringify(value) })
        window.publish(s)
      }
      close() {}
    }
  }, c.snapshot())
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  await page.locator('header h1').waitFor()
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByRole('combobox', { name: 'Search workspace' }).fill('Iris')
  await page.getByRole('option', { name: /Iris/ }).first().click()
  const modal = page.getByRole('dialog')
  const button = (name) => modal.getByRole('button', { name, exact: true })
  const context = modal.getByTitle('Inspect incoming context')
  await context.waitFor()
  const inspect = modal.getByRole('button', { name: 'Inspect or dismiss' })
  const publish = () => page.evaluate((s) => window.publish(s), c.snapshot())
  return { p, c, page, modal, actions, button, context, inspect, publish }
}

test('Incoming context in the real workspace', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for incoming context')
  }
  t.after(() => browser.close())
  const output = await workspaceBundle()
  await t.test(
    'an active thread distinguishes steering and queueing, inspecting and dismissing keeps the prompt',
    async (t) => {
      const { p, page, button, modal, context, inspect, actions, publish } = await mount(
        t,
        browser,
        output,
        320,
      )
      p.workers[0].run = { task: 'work', turn: 'turn', key: 'run' }
      p.tasks.push({ id: 'work', worker: 'Iris', title: 'Check API', status: 'working', deps: [], at: 1 })
      await publish()
      const chat = page.getByLabel('Message Iris')
      await button('Steer now').first().waitFor()
      await chat.fill('Unsent steering draft')
      assert.match(await context.innerText(), /3 deferred.*Steering skips/)
      assert.ok(
        await context.evaluate(
          (el) => el.getBoundingClientRect().right <= innerWidth && el.getBoundingClientRect().height < 36,
        ),
      )
      await context.press('Enter')
      await modal.getByText(/Steering the active turn/).waitFor()
      assert.match(await modal.innerText(), /5 of 8 messages/)
      assert.match(await modal.innerText(), new RegExp(deferredQueue(p, 'Iris').bytes + ' of 16,384 bytes'))
      const order = modal.getByRole('region', { name: 'Delivery order' })
      const copy = await order.innerText()
      assert.match(
        copy,
        /1\. Handoff · Niko[\s\S]*Different checkout[\s\S]*á.ts[\s\S]*Run tests[\s\S]*2\. Decision v4 · Backend[\s\S]*3\. Team update/,
      )
      assert.doesNotMatch(copy, /problem|reserved|arrived|elsewhere|gone/)
      assert.equal(await order.getByText('Policy 💡 <raw>', { exact: true }).textContent(), text)
      const held = modal.getByRole('region', { name: 'Reserved or failed' })
      assert.match(await held.innerText(), /Reserved · Message[\s\S]*Failed · Message/)
      assert.equal(await modal.evaluate((el) => el.scrollWidth - el.clientWidth), 0)
      await inspect.first().press('Enter')
      await button('Dismiss delivery').click()
      await button('Confirm dismissal').click()
      await modal.getByText(/This delivery was dismissed/).waitFor()
      assert.deepEqual(
        actions.map((a) => [a.project, a.id]),
        [[p.id, 'handoff']],
      )
      await button('Close').click()
      await modal.getByText('4 of 8 messages').waitFor()
      await page.keyboard.press('Escape')
      await context.waitFor()
      assert.equal(await chat.inputValue(), 'Unsent steering draft')
      await button('Queue next').first().click()
      assert.match(await context.innerText(), /2 deferred.*Next task or resume/)
      assert.equal(await chat.inputValue(), 'Unsent steering draft')
    },
  )
  await t.test(
    'the task form follows the recipient, excludes planning and protects an unsent task',
    async (t) => {
      const { p, button, modal, context, inspect, actions, publish } = await mount(t, browser, output, 390)
      await button('New task').click()
      const title = modal.locator('textarea[name=title]')
      const notes = modal.locator('textarea[name=context]')
      await title.fill('Unsent task')
      await notes.fill('Keep this context')
      const owner = modal.getByRole('combobox', { name: /Assign to/ })
      await owner.selectOption('Niko')
      assert.equal(await context.count(), 0)
      await owner.selectOption('Iris')
      const plan = modal.getByRole('checkbox', { name: 'Draft a mission for my review' })
      await plan.check()
      assert.match(await context.innerText(), /Planning skips/)
      await context.click()
      await modal.getByText(/planning turn skips/).waitFor()
      await inspect.nth(1).click()
      await button('Open original decision').click()
      await button('Stay here').click()
      await button('Back').click()
      await inspect.first().waitFor()
      p.messages = []
      await publish()
      await modal.getByText(/No deferred messages remain/).waitFor()
      await button('Close').click()
      await title.waitFor()
      assert.equal(await context.count(), 0)
      assert.equal(await title.inputValue(), 'Unsent task')
      assert.equal(await notes.inputValue(), 'Keep this context')
      assert.ok(await plan.isChecked())
      assert.deepEqual(actions, [])
    },
  )

  await t.test(
    'reserved items never become candidates and leaving a draft for another project is explicit',
    async (t) => {
      const { page, p, c, modal, context, button, inspect, publish, actions } = await mount(
        t,
        browser,
        output,
        1280,
      )
      await button('New task').click()
      const title = modal.locator('textarea[name=title]')
      await title.fill('Draft for Web')
      const rows = p.messages
      p.messages = deferredQueue(p, 'Iris').held
      await publish()
      await button('Deferred delivery status · 2').click()
      await modal.getByText('2 of 8 messages').waitFor()
      assert.equal(await inspect.count(), 0)
      await page.mouse.click(2, 2)
      await title.waitFor()
      assert.equal(await title.inputValue(), 'Draft for Web')
      p.messages = rows
      c.projects[1].notes[0].revision = 5
      c.projects[1].notes[0].text = 'A later decision'
      await publish()
      await button('3 deferred messages · Next task or resume').waitFor()
      await context.click()
      await modal.getByText(/Historical excerpt/).waitFor()
      await inspect.nth(1).click()
      await button('Open current decision').click()
      await modal
        .getByText(
          /Copy any edits you need before switching. Only ordinary new tasks are recoverable in this tab/,
        )
        .waitFor()
      await button('Leave draft and open').click()
      await modal.getByText('A later decision').waitFor()
      assert.deepEqual(actions, [])
    },
  )
})
