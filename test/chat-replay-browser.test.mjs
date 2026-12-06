import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { chromium } from 'playwright'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

// The browser and coordinator share real action payloads, storage and
// scheduling. Only Codex, the checkout and the HTTP transport are simulated.
async function workspace(t, browser, output, paused = false) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Catalog', '/fixture/catalog', 'main')
  seed.workers.push({ id: 'June', name: 'June', role: 'Engineer', skin: 0, chat: [] })
  seed.paused = paused
  db.save(seed)
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  const calls = []
  const network = {}
  client.rpc = async (method) => {
    if (method === 'thread/name/set') return {}
    calls.push(method)
    if (method === 'turn/start' && network.connecting) await network.connecting
    return method === 'turn/start' ? { turn: { id: id() } } : {}
  }
  const relay = new Coordinator(db, client, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  relay.bind = async (_, w) => {
    w.codex = 'fixture'
  }
  const [p] = relay.projects
  const [worker] = p.workers
  const act = (type, data) => relay.action({ type, key: id(), project: p.id, worker: worker.id, ...data })
  const finish = (status = 'completed') => relay.finish(p, worker, { id: worker.run.turn, status })
  const context = await browser.newContext({ offline: true, viewport: { width: 1366, height: 768 } })
  t.after(() => context.close())
  const actions = []
  const errors = []
  t.after(() => assert.deepEqual(errors, []))
  await context.route('**/*', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/')
      return route.fulfill({
        contentType: 'text/html',
        body:
          '<!doctype html><style>' +
          output('.css') +
          '</style><div id="root"></div><script src="/app.js"></script>',
      })
    if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: output('.js') })
    if (path === '/relay.svg') return route.fulfill({ status: 204 })
    if (path === '/api/state') return route.fulfill({ json: relay.snapshot() })
    const action = path === '/api/action' && request.postDataJSON()
    if (!['task', 'chat', 'cancel', 'interrupt', 'pauseWorker'].includes(action.type)) {
      errors.push(action || path)
      return route.abort()
    }
    actions.push(action)
    let result
    try {
      result = await relay.action(action)
    } catch (error) {
      return route.fulfill({ status: 400, json: { error: error.message } })
    }
    if (network.lose) {
      network.lose = false
      return route.abort()
    }
    if (network.delay) await network.delay
    return route.fulfill({ json: { result } })
  })
  await context.addInitScript(() => {
    window.EventSource = class {
      constructor() {
        window.publish = (snapshot) => this.onmessage({ data: JSON.stringify(snapshot) })
      }
      close() {}
    }
  })
  async function tab(viewport) {
    const page = await context.newPage()
    if (viewport) await page.setViewportSize(viewport)
    page.setDefaultTimeout(5000)
    page.on('pageerror', (e) => errors.push(e.message))
    const modal = page.getByRole('dialog')
    const button = (name) => modal.getByRole('button', { name, exact: true })
    const click = (name) => button(name).click()
    const field = modal.getByLabel('Message June')
    const text = (value) =>
      page.waitForFunction(
        (value) => document.querySelector('textarea[aria-label="Message June"]')?.value === value,
        value,
      )
    const publish = async (state = relay.snapshot()) => {
      await page.waitForFunction(() => !!window.publish)
      await page.evaluate((data) => window.publish(data), state)
    }
    const open = async () => {
      await publish()
      await page.locator('header h1').waitFor()
      await page.keyboard.press('ControlOrMeta+k')
      await page.getByRole('combobox', { name: 'Search workspace' }).fill('June')
      await page.getByRole('option', { name: /June/ }).first().click()
      await field.waitFor()
    }
    await page.goto('https://relay.invalid/')
    await open()
    return { page, modal, button, click, field, text, publish, open }
  }
  return {
    p,
    act,
    finish,
    tab,
    actions,
    calls,
    network,
    client,
    snapshot: () => structuredClone(relay.snapshot()),
  }
}

test('chat retries, shared drafts and queue confirmations', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for chat replay tests')
  }
  t.after(() => browser.close())
  const output = await workspaceBundle()

  for (const viewport of [
    { width: 320, height: 568 },
    { width: 1366, height: 900 },
  ]) {
    await t.test(
      'an agent queue holds work and keeps a draft through pause and resume at ' + viewport.width,
      async (t) => {
        const { tab, actions, calls, p } = await workspace(t, browser, output)
        const { modal, field, text, click, button, publish } = await tab(viewport)
        const draft = 'Check the session expiry behavior'
        await field.fill(draft)
        await click('Thread options')
        await click('Pause agent queue')
        await button('Resume agent queue').waitFor()
        await text(draft)
        assert.equal(actions[0].expectedRevision, 0)
        assert.equal(actions[0].paused, true)
        assert.match(await button('Send').getAttribute('title'), /Queue assignment/)
        await click('Send')
        await text('')
        assert.equal(p.tasks[0].status, 'queued')
        assert.deepEqual(calls, [])
        await field.fill('Next idea')
        await publish()
        await click('Resume agent queue')
        await button('Resume agent queue').waitFor({ state: 'detached' })
        await text('Next idea')
        assert.equal(actions.at(-1).expectedRevision, 1)
        assert.equal(actions.at(-1).paused, false)
        assert.equal(p.tasks[0].status, 'working')
        assert.deepEqual(calls, ['turn/start'])
        await publish()
        await click('Thread options')
        await click('Pause agent queue')
        await modal.getByText(/Active work continues/).waitFor()
        assert.ok(await modal.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
        assert.equal(p.tasks[0].status, 'working')
        assert.deepEqual(calls, ['turn/start'])
      },
    )

    await t.test('offline assignment and changing queue holds at ' + viewport.width, async (t) => {
      const { tab, client, snapshot, actions, calls, p } = await workspace(t, browser, output)
      client.online = false
      client.signedIn = false
      const { modal, field, click, text, publish, button } = await tab(viewport)
      const invite = modal.getByText('Queue an assignment')
      const reason = modal.getByText('Waiting for Codex to connect.')
      const connection = button('Connection settings')
      const assignment = modal.getByRole('button', { name: /Assignment queued.*Review the login form/ })
      await invite.waitFor()
      await field.fill('Review the login form and list accessibility issues')
      await field.press('Enter')
      await text('')
      await reason.waitFor()
      assert.equal(await invite.count(), 0)
      assert.equal(await field.getAttribute('placeholder'), 'Add another assignment…')
      assert.equal(p.tasks.length, 1)
      assert.equal(p.tasks[0].status, 'queued')
      for (const el of [assignment, reason, connection, field]) {
        const rect = await el.boundingBox()
        assert.ok(
          rect &&
            rect.x >= 0 &&
            rect.x + rect.width <= viewport.width &&
            rect.y >= 0 &&
            rect.y + rect.height <= viewport.height,
        )
      }
      await assignment.press('Enter')
      await modal.getByText('Queue position 1 of 1').waitFor()
      await click('Back')
      await connection.press('Enter')
      await modal.getByRole('heading', { name: 'Connection' }).waitFor()
      await click('Back')

      // Project and assignment-specific waits take precedence. Navigation
      // must not retry, reconnect, resume or dispatch another assignment.
      const state = snapshot()
      const project = state.projects[0]
      project.paused = true
      await publish(state)
      await modal.getByText('The project queue is paused.').waitFor()
      assert.equal(await connection.count(), 0)
      project.paused = false
      state.online = true
      await publish(state)
      await modal.getByText('Sign in to Codex to run queued work.').waitFor()
      assert.equal(await reason.count(), 0)
      project.usage.waits = [
        { worker: 'June', task: p.tasks[0].id, kind: 'capacity', reason: 'Waiting for a free slot.' },
      ]
      await publish(state)
      await modal.getByText('Waiting for a free slot.').waitFor()
      assert.equal(await connection.count(), 0)
      project.usage.waits = []
      project.issues = [{ worker: 'June', kind: 'permission', id: 'decision', title: 'Review access' }]
      await publish(state)
      await modal.getByText('Review access').waitFor()
      assert.equal(await connection.count(), 0)
      project.issues = []
      project.tasks[0].waitReason = 'Review the checkout first.'
      await publish(state)
      await modal.getByText('Review the checkout first.').waitFor()
      assert.equal(await connection.count(), 0)
      delete project.tasks[0].waitReason
      project.demo = true
      await publish(state)
      await modal.getByText('Review the checkout first.').waitFor({ state: 'hidden' })
      assert.equal(await connection.count(), 0)
      assert.equal(await invite.count(), 0)

      // Existing chat remains available. A healthy queue needs no extra card.
      project.demo = false
      state.online = false
      project.workers[0].chat = [{ id: 'prior', role: 'agent', text: 'Saved previous findings', at: 1 }]
      await publish(state)
      await reason.waitFor()
      await modal.getByText('Saved previous findings').waitFor()
      assert.equal(await assignment.count(), 1)
      state.online = true
      state.signedIn = true
      await publish(state)
      await reason.waitFor({ state: 'hidden' })
      assert.equal(await assignment.count(), 0)
      await button('1 queued').waitFor()
      await modal.getByText('Saved previous findings').waitFor()
      assert.deepEqual(
        actions.map((a) => a.type),
        ['task'],
      )
      assert.deepEqual(calls, [])
    })
  }

  await t.test(
    'a retried assignment sends only the active draft and leaves its sibling intact',
    async (t) => {
      const { tab, network, actions, p } = await workspace(t, browser, output, true)
      const a = await tab()
      await a.field.fill('Private second task')
      await a.click('New draft')
      await a.field.fill('First reviewed task')
      network.lose = true
      await a.click('Send')
      await a.page.getByText(/Delivery unconfirmed/).waitFor()
      assert.ok(await a.button('New draft').isDisabled())
      await a.click('Send')
      await a.text('')
      assert.equal(actions.length, 2)
      assert.equal(actions[0].key, actions[1].key)
      assert.doesNotMatch(JSON.stringify(actions), /Private second task/)
      assert.deepEqual(
        p.tasks.map((t) => t.title),
        ['First reviewed task'],
      )
      await a.click('Drafts · 1')
      await a.page.getByRole('button', { name: /Private second task/ }).click()
      await a.text('Private second task')
    },
  )

  const prefix = '\u001frelay-chat-v1:'
  const storageKey = (p) => 'relay:draft:' + p.id + ':June'
  async function savedDraft(a, p) {
    const raw = await a.page.evaluate((key) => localStorage.getItem(key), storageKey(p))
    return JSON.parse(raw.slice(prefix.length))
  }

  await t.test('a connecting draft keeps its request key when its own turn arrives', async (t) => {
    const { tab, act, p, network, actions, calls } = await workspace(t, browser, output)
    const started = Promise.withResolvers()
    network.connecting = started.promise
    await act('task', { title: 'Prepare migration' })
    await flush()
    const a = await tab()
    await a.field.fill('Check compatibility')
    assert.ok(await a.button('Send').isDisabled())
    const draft = await savedDraft(a, p)
    assert.ok(draft.key && !draft.turn)
    assert.equal(draft.runKey, p.workers[0].run.key)
    started.resolve()
    await flush()
    await a.publish()
    await a.button('June is working…').waitFor()
    assert.deepEqual(await savedDraft(a, p), { ...draft, turn: p.workers[0].run.turn })
    await a.field.press('Enter')
    await a.text('')
    assert.equal(actions.length, 1)
    assert.equal(actions[0].key, draft.key)
    assert.ok(p.workers[0].run.turn)
    assert.equal(actions[0].expectedTurnId, p.workers[0].run.turn)
    assert.deepEqual(calls, ['turn/start', 'turn/steer'])
  })

  for (const observeFirst of [true, false]) {
    const timing = observeFirst
      ? 'after the first turn connects'
      : 'when the first turn ends between snapshots'
    await t.test('a connecting draft needs a new target ' + timing, async (t) => {
      const { tab, act, p, network, finish, actions, calls } = await workspace(t, browser, output)
      const [worker] = p.workers
      const first = Promise.withResolvers()
      network.connecting = first.promise
      await act('task', { title: 'Prepare migration' })
      await flush()
      const a = await tab(observeFirst ? undefined : { width: 320, height: 568 })
      const initial = worker.run.key
      assert.ok(initial && !worker.run.turn)
      const draft = 'Restart the migration'
      const send = a.button('Send')
      const steer = a.button('Steer now')
      const warning = a.modal.getByText(/Choose how to send this draft/)
      await a.field.fill(draft)
      assert.ok(await send.isDisabled())
      first.resolve()
      await flush()
      assert.equal(worker.run.key, initial)
      assert.ok(worker.run.turn)
      if (observeFirst) {
        await a.publish()
        await a.button('June is working…').waitFor()
        assert.ok(await send.isEnabled())
        assert.equal(await steer.getAttribute('aria-pressed'), 'true')
      }

      const second = Promise.withResolvers()
      network.connecting = second.promise
      await act('task', { title: 'Inspect an outage' })
      await finish()
      await flush()
      assert.notEqual(worker.run.key, initial)
      assert.equal(worker.run.turn, undefined)
      await a.publish()
      await warning.waitFor()
      assert.match(await warning.innerText(), /Inspect an outage/)
      assert.ok(await send.isDisabled())
      second.resolve()
      await flush()
      await a.publish()
      await a.button('June is working…').waitFor()
      assert.ok(await send.isDisabled(), 'a different active turn cannot inherit this draft')
      await a.text(draft)
      assert.equal(await steer.getAttribute('aria-pressed'), 'false')
      assert.equal(await a.button('Queue next').getAttribute('aria-pressed'), 'false')
      await a.field.press('End')
      await a.field.press('!')
      await a.field.press('Enter')
      await a.text(draft + '!')
      assert.ok(await send.isDisabled())
      await a.page.reload()
      await a.open()
      await warning.waitFor()
      await a.text(draft + '!')
      assert.ok(await send.isDisabled())
      if (observeFirst) await steer.click()
      else {
        // Holding Enter during selection must not submit from the refocused textarea.
        await steer.focus()
        await a.page.keyboard.down('Enter')
        assert.ok(await a.field.evaluate((el) => el === document.activeElement))
        await a.page.keyboard.down('Enter')
        await a.page.keyboard.up('Enter')
        assert.ok(!(await savedDraft(a, p)).submitted)
      }
      assert.equal(await steer.getAttribute('aria-pressed'), 'true')
      assert.deepEqual(actions, [])
      await a.field.press('Enter')
      await a.text('')
      assert.equal(actions.length, 1)
      assert.equal(actions[0].type, 'chat')
      assert.equal(actions[0].text, draft + '!')
      assert.equal(actions[0].expectedTurnId, worker.run.turn)
      assert.deepEqual(calls, ['turn/start', 'turn/start', 'turn/steer'])
    })
  }

  await t.test('neither a matching turn nor a matching run alone authorizes steering', async (t) => {
    const { tab, act, p, snapshot, actions } = await workspace(t, browser, output)
    await act('task', { title: 'Review compatibility' })
    await flush()
    const a = await tab()
    await a.field.fill('Check migrations')
    const draft = await savedDraft(a, p)
    const steer = a.button('Steer now')
    async function replace(scope, title) {
      const state = snapshot()
      const [project] = state.projects
      Object.assign(project.workers[0].run, scope)
      project.tasks[0].title = title
      await a.publish(state)
      await a.modal.getByText('Current turn · ' + title).waitFor()
      assert.ok(await a.button('Send').isDisabled())
    }
    await replace({ turn: id() }, 'New turn')
    await steer.focus()
    await a.page.keyboard.down('Space')
    await replace({ key: id() }, 'New run')
    await a.page.keyboard.up('Space')
    assert.equal(await steer.getAttribute('aria-pressed'), 'false')
    await a.field.press('Enter')
    assert.deepEqual(await savedDraft(a, p), draft)
    assert.deepEqual(actions, [])
  })

  await t.test('older unbound drafts never inherit the current turn on restore', async (t) => {
    const { p, tab, act, actions, calls } = await workspace(t, browser, output)
    await act('task', { title: 'Inspect an outage' })
    await flush()
    const a = await tab()
    const text = 'Finish the earlier assignment'
    const saved = (scope) => prefix + JSON.stringify({ text, key: id(), mode: 'steer', ...scope })
    const { turn } = p.workers[0].run
    for (const value of [text, saved({}), saved({ turn }), saved({ submitted: true })]) {
      await a.page.evaluate(([key, raw]) => localStorage.setItem(key, raw), [storageKey(p), value])
      await a.page.reload()
      await a.open()
      await a.text(text)
      assert.ok(await a.button('Send').isDisabled())
      await a.modal.getByText(/Choose how to send this draft/).waitFor()
      await a.field.press('Enter')
    }
    assert.deepEqual(actions, [])
    assert.deepEqual(calls, ['turn/start'])
  })

  await t.test(
    'a connecting steer can become a queued task without targeting the arriving turn',
    async (t) => {
      const { tab, act, p, network, actions, calls, finish } = await workspace(t, browser, output)
      const start = Promise.withResolvers()
      network.connecting = start.promise
      await act('task', { title: 'Connect' })
      await flush()
      const a = await tab()
      try {
        await a.field.fill('Inspect the next release')
        const steer = await savedDraft(a, p)
        assert.ok(steer.runKey && !steer.turn)
        assert.ok(await a.button('Send').isDisabled())
        await a.click('Queue last')
        const task = await savedDraft(a, p)
        assert.notEqual(task.key, steer.key)
        assert.ok(!task.runKey && !task.turn)
        await a.field.press('Enter')
        await a.text('')
        assert.equal(actions.length, 1)
        assert.equal(actions[0].type, 'task')
        assert.equal(actions[0].key, task.key)
      } finally {
        start.resolve()
      }
      await flush()
      await finish()
      await flush()
      await finish()
      await a.publish()
      await a.button('Interrupt').waitFor({ state: 'detached' })
      await act('task', { title: 'A later turn' })
      await flush()
      await a.publish()
      await a.button('Steer now').waitFor()
      assert.equal(await a.button('Steer now').getAttribute('aria-pressed'), 'true')
      assert.deepEqual(calls, ['turn/start', 'turn/start', 'turn/start'])
    },
  )

  await t.test('an independent task can go before a budget hold without renewing it', async (t) => {
    const { p, tab, act, calls, finish, snapshot } = await workspace(t, browser, output)
    await act('usageLimits', { concurrent: 0, turns: 1, peer: 0 })
    const held = await act('task', { title: 'Review API', review: true })
    await flush()
    await finish()
    await act('resolve', {
      id: p.issues.find((i) => i.task === held).id,
      revise: true,
      answer: 'Add examples',
    })
    const a = await tab({ width: 320, height: 568 })
    const warning = a.modal.getByText(/Queue next may start immediately/)
    await warning.waitFor()
    await act('pause', { worker: undefined, paused: true, expectedRevision: 0 })
    await a.publish()
    await a.modal.getByText('Project queue paused. New tasks wait.').waitFor()
    await a.click('Queue last')
    await a.field.fill('Later')
    await a.field.press('Enter')
    await a.text('')
    assert.deepEqual(calls, ['turn/start'])
    await act('pause', { worker: undefined, paused: false, expectedRevision: 1 })
    await a.publish()
    await warning.waitFor()
    await a.click('Queue next')
    await a.field.fill('Urgent')
    await a.field.press('Enter')
    await a.text('')
    assert.deepEqual(
      p.tasks.map((t) => [t.title, t.status]),
      [
        ['Urgent', 'working'],
        ['Review API', 'queued'],
        ['Later', 'queued'],
      ],
    )
    await finish()
    assert.equal(snapshot().projects[0].issues.find((i) => i.kind === 'budget').task, held)
    assert.deepEqual(calls, ['turn/start', 'turn/start'])
  })

  await t.test('Queue last preserves order and Queue next can still prioritize while paused', async (t) => {
    const { p, tab, act, calls, actions } = await workspace(t, browser, output)
    await act('task', { title: 'Current task' })
    await flush()
    await act('task', { title: 'Already queued' })
    await act('pauseWorker', { paused: true, expectedRevision: 0 })
    const a = await tab({ width: 320, height: 568 })
    const choose = (label) => a.button(label).press('Enter')
    const send = async (text) => {
      await a.field.fill(text)
      await a.field.press('Enter')
      await a.text('')
    }
    assert.equal(await a.button('Steer now').getAttribute('aria-pressed'), 'true')
    await choose('Queue last')
    assert.ok(await a.field.evaluate((el) => el === document.activeElement))
    assert.match(await a.button('Send').getAttribute('aria-description'), /Queue last.*Agent queue paused/)
    for (const width of [320, 390, 1366]) {
      await a.page.setViewportSize({ width, height: width === 320 ? 568 : 800 })
      const modes = a.modal.getByRole('group', { name: 'Send as' })
      assert.ok(
        await modes.evaluate((el) => {
          const box = el.getBoundingClientRect()
          const count = el.nextElementSibling.getBoundingClientRect()
          return (
            box.left >= 0 &&
            box.right <= count.left &&
            count.right <= innerWidth &&
            count.top >= box.top &&
            count.bottom <= box.bottom &&
            box.bottom < innerHeight
          )
        }),
      )
    }
    await send('Prepare migration')
    await send('Document migration')
    await choose('Queue next')
    await send('Urgent fix')
    assert.deepEqual(
      actions.map((a) => [a.type, a.next]),
      [
        ['task', undefined],
        ['task', undefined],
        ['task', true],
      ],
    )
    assert.deepEqual(
      p.tasks.map((t) => t.title),
      ['Current task', 'Urgent fix', 'Already queued', 'Prepare migration', 'Document migration'],
    )
    assert.deepEqual(calls, ['turn/start'])
    assert.equal(p.workers[0].queuePaused, true)
  })

  await t.test(
    'a pending review allows a deliberate separate task without answering the issue',
    async (t) => {
      const { p, tab, act, calls, actions, finish } = await workspace(t, browser, output)
      await act('task', { title: 'Design API', review: true })
      await flush()
      await finish()
      const issue = p.issues.find((i) => i.kind === 'review')
      const a = await tab({ width: 320, height: 568 })
      await a.field.fill('Update client')
      await a.field.press('Enter')
      assert.ok(await a.button('Send').isDisabled())
      await a.modal.getByText('Choose where to queue a separate task.').waitFor()
      await a.click('Queue last')
      await a.field.press('Enter')
      await a.text('')
      assert.equal(actions.length, 1)
      assert.equal(actions[0].type, 'task')
      assert.equal(actions[0].next, undefined)
      assert.equal(issue.closed, undefined)
      assert.deepEqual(
        p.tasks.map((t) => t.status),
        ['blocked', 'queued'],
      )
      assert.deepEqual(calls, ['turn/start'])
    },
  )

  await t.test('an append choice survives idle gaps, turn changes, reload and a lost response', async (t) => {
    const { p, tab, act, calls, actions, finish, network } = await workspace(t, browser, output)
    await act('task', { title: 'First' })
    await flush()
    const a = await tab()
    await a.click('Queue last')
    await finish()
    await a.publish()
    await a.button('Interrupt').waitFor({ state: 'detached' })
    await a.modal.getByText(/may start immediately/).waitFor()
    await act('task', { title: 'Second' })
    await flush()
    await a.publish()
    await a.button('Interrupt').waitFor()
    await a.field.fill('Append this follow-up')
    const original = await savedDraft(a, p)
    assert.equal(original.append, true)
    await act('task', { title: 'Third' })
    await act('task', { title: 'Fourth' })
    await finish()
    await flush()
    await a.page.reload()
    await a.open()
    await a.text(original.text)
    assert.equal(await a.button('Queue last').getAttribute('aria-pressed'), 'true')
    network.lose = true
    await a.field.press('Enter')
    await a.modal.getByText(/Retry the original queued task/).waitFor()
    await finish()
    await flush()
    await a.publish()
    await a.click('Send')
    await a.text('')
    assert.equal(actions.length, 2)
    assert.deepEqual(actions[0], actions[1])
    assert.equal(actions[0].key, original.key)
    assert.equal(actions[0].type, 'task')
    assert.equal(actions[0].next, undefined)
    assert.deepEqual(
      p.tasks.map((t) => t.title),
      ['First', 'Second', 'Third', 'Fourth', original.text],
    )
    assert.deepEqual(calls, Array(4).fill('turn/start'))
  })

  await t.test('Queue next remains a separate assignment when the active run changes', async (t) => {
    const { tab, act, finish, actions, calls } = await workspace(t, browser, output)
    await act('task', { title: 'First task' })
    await flush()
    const a = await tab({ width: 320, height: 568 })
    await a.click('Queue next')
    await a.field.fill('Audit billing')
    await act('task', { title: 'Second task' })
    await finish()
    await flush()
    await a.publish()
    await a.modal.getByText('Second task', { exact: true }).last().waitFor()
    assert.equal(await a.button('Queue next').getAttribute('aria-pressed'), 'true')
    await a.field.press('Enter')
    await a.text('')
    assert.equal(actions.length, 1)
    assert.equal(actions[0].type, 'task')
    assert.equal(actions[0].title, 'Audit billing')
    assert.equal(actions[0].next, true)
    assert.deepEqual(calls, ['turn/start', 'turn/start'])
  })

  await t.test('lost responses retry the original action across reload and turn boundaries', async (t) => {
    const { p, tab, network, actions, calls, finish } = await workspace(t, browser, output)
    const a = await tab()
    await a.field.fill('Check migration')
    network.lose = true
    await a.click('Send')
    await a.modal.getByText(/Retry the original assignment/).waitFor()
    await a.page.reload()
    await a.open()
    await a.text('Check migration')
    await a.click('Send')
    await a.text('')
    assert.deepEqual(actions[1], actions[0])
    assert.equal(p.tasks.length, 1)

    // The initial task is now running. A lost steer that reaches the
    // coordinator must not become a new assignment if its turn finishes.
    const direction = 'Check the v2 endpoints'
    await a.field.fill(direction)
    network.lose = true
    await a.click('Send')
    await a.modal.getByText(/Retry the original steering message/).waitFor()
    await finish()
    await a.publish()
    await a.button('Interrupt').waitFor({ state: 'hidden' })
    await a.click('Send')
    await a.text('')
    assert.deepEqual(actions[3], actions[2])
    assert.ok(actions[2].expectedTurnId)
    assert.deepEqual(calls, ['turn/start', 'turn/steer'])
    await a.field.fill(direction)
    await a.click('Send')
    await a.text('')
    assert.notEqual(actions[4].key, actions[3].key)
    assert.deepEqual(calls, ['turn/start', 'turn/steer', 'turn/start'])
  })

  await t.test('a held submit cannot follow a different draft from another tab', async (t) => {
    const { tab, act, calls, actions } = await workspace(t, browser, output)
    const a = await tab()
    const b = await tab()
    // Observe the synchronous browser submission as well as delivered actions.
    // A missing network request alone could just be a delayed response.
    await a.page.evaluate(() => {
      window.submits = []
      document.addEventListener('submit', (event) => window.submits.push(event.submitter?.ariaLabel), true)
    })
    async function replace(original, next, control = 'Send') {
      await a.field.fill(original)
      await b.text(original)
      await a.button(control).focus()
      await a.page.keyboard.down('Space')
      try {
        await b.field.fill(next)
        await a.text(next)
      } finally {
        await a.page.keyboard.up('Space')
      }
      assert.deepEqual(await a.page.evaluate(() => window.submits), [])
      assert.equal(await a.field.inputValue(), next)
    }

    await replace('Review migration', 'Another assignment')
    await replace('/goal', 'A plain assignment', 'Open command')
    await replace('A plain assignment', '/queue')
    await replace('/goal First', '/goal Second', 'Open command')
    assert.deepEqual(actions, [])
    assert.deepEqual(calls, [])

    await a.field.fill('')
    await b.text('')
    await act('task', { title: 'Build a release' })
    await flush()
    await a.publish()
    await b.publish()
    // Publishing a snapshot does not wait for React to render it. Starting
    // a draft before this turn appears would pin the draft to the idle queue.
    await Promise.all([a.button('Interrupt').waitFor(), b.button('Interrupt').waitFor()])
    await replace('First direction', 'Check compatibility')
    assert.deepEqual(actions, [])
    assert.deepEqual(calls, ['turn/start'])
    assert.ok(await a.button('Send').isEnabled(), 'The replacement draft must target the active turn')
    await a.button('Send').press('Space')
    await a.text('')
    assert.deepEqual(
      actions.map((a) => [a.type, a.text]),
      [['chat', 'Check compatibility']],
    )
    assert.deepEqual(calls, ['turn/start', 'turn/steer'])
  })

  await t.test('Escape authorizes literal text for one draft only across tabs', async (t) => {
    const { tab, act, actions, calls } = await workspace(t, browser, output)
    await act('task', { title: 'Active assignment' })
    await flush()
    const a = await tab()
    const b = await tab()
    const next = '/goal Review accessibility'
    await a.field.fill('/goal A literal example')
    await b.text('/goal A literal example')
    await a.field.press('Escape')
    await a.button('Send').waitFor()
    await b.field.fill(next)
    await a.text(next)
    await a.button('Open command').waitFor()

    // A fresh draft with identical text must not inherit the dismissal either.
    await a.field.press('Escape')
    await a.button('Send').waitFor()
    await b.field.fill('')
    await a.text('')
    await b.field.fill(next)
    await a.text(next)
    await a.field.press('Enter')
    assert.equal(await a.modal.getByLabel('Agent goal', { exact: true }).inputValue(), 'Review accessibility')
    assert.deepEqual(actions, [])
    assert.deepEqual(calls, ['turn/start'])
  })

  await t.test('two tabs share one request and a late success preserves a new same-text draft', async (t) => {
    const { tab, p, network, actions } = await workspace(t, browser, output, true)
    const a = await tab()
    const b = await tab()
    const goal = 'Review API contract'
    await a.field.fill(goal)
    await b.text(goal)
    const gate = Promise.withResolvers()
    network.delay = gate.promise
    try {
      const first = a.page.waitForRequest('**/api/action')
      await a.click('Send')
      await first
      await b.modal.getByText(/Retry the original assignment/).waitFor()
      const second = b.page.waitForRequest('**/api/action')
      await b.click('Send')
      await second
      await b.field.fill('')
      await b.field.fill(goal)
      await a.text(goal)
    } finally {
      gate.resolve()
    }
    await a.button('1 queued').waitFor()
    await b.button('1 queued').waitFor()
    assert.deepEqual(actions[1], actions[0])
    assert.equal(p.tasks.length, 1)
    assert.equal(await a.field.inputValue(), goal)
    assert.equal(await b.field.inputValue(), goal)
    await b.click('Send')
    await a.text('')
    assert.notEqual(actions[2].key, actions[1].key)
    assert.equal(p.tasks.length, 2)
  })

  await t.test(
    'an interrupted steer requires a deliberate send mode and queue retry keeps its position',
    async (t) => {
      const { tab, act, network, p, actions, finish, calls } = await workspace(t, browser, output)
      await act('task', { title: 'Current assignment' })
      await flush()
      const a = await tab()
      await a.field.fill('Check the export')
      await a.click('Interrupt')
      await a.button('Interrupt').waitFor()
      await finish('interrupted')
      await a.publish()
      await a.modal.getByText(/Choose how to send this draft/).waitFor()
      assert.ok(await a.button('Send').isDisabled())
      assert.equal(p.tasks[0].status, 'interrupted')
      await a.click('Queue next')
      network.lose = true
      await a.click('Send')
      await a.modal.getByText(/Retry the original queued task/).waitFor()
      await a.publish()
      await a.click('Send')
      await a.text('')
      assert.equal(actions[1].next, true)
      assert.deepEqual(actions[1], actions[2])
      assert.deepEqual(calls, ['turn/start', 'turn/interrupt', 'turn/start'])
      assert.equal(p.tasks.length, 2)
    },
  )

  await t.test('a queue cancellation cannot apply after a concurrent edit', async (t) => {
    const { tab, act, p, actions } = await workspace(t, browser, output, true)
    const task = await act('task', { title: 'Old goal' })
    const a = await tab()
    await a.click('Tasks')
    await a.click('Cancel')
    await act('editTask', { id: task, title: 'New goal' })
    // A stale browser races the snapshot. The server must reject this version.
    await a.click('Confirm cancellation')
    await a.page.getByText(/This assignment changed/).waitFor()
    assert.ok(actions[0].expectedAssignmentVersion)
    assert.equal(p.tasks[0].status, 'queued')
    await a.publish()
    await a.modal.locator('.rd-queued-row').getByText('New goal', { exact: true }).waitFor()
    assert.equal(await a.button('Confirm cancellation').count(), 0)
    await a.click('Cancel')
    await a.click('Confirm cancellation')
    await a.modal.locator('.rd-queued-row').waitFor({ state: 'detached' })
    assert.equal(p.tasks[0].status, 'cancelled')
  })
})
