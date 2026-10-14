import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'

function project() {
  const p = makeProject('Guide', '/fixture', 'main')
  p.workers = ['Ari', 'Bo'].map((name, skin) => ({
    id: name,
    name,
    codex: name,
    skin,
    role: 'Developer',
    chat: [],
  }))
  return p
}

async function receipt(t) {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  t.after(() => assert.deepEqual(errors, []))
  await page.setViewportSize({ width: 320, height: 640 })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const events = () => page.evaluate(() => window.events.splice(0))
  const show = (snapshot, id) =>
    page.evaluate(
      ([view, id]) => window.show([view.projects[0], { kind: 'message', id }, view]),
      [snapshot, id],
    )
  return { page, button, events, show, settings: button('Connection settings') }
}

test('a waiting peer question links to settings, then accepts only a linked answer after receipt', async (t) => {
  const ui = await receipt(t)
  if (!ui) return
  const { page, button, events, show, settings } = ui
  const db = new Store(':memory:')
  t.after(() => db.close())
  db.save(project())
  const starts = []
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    async rpc(method, params) {
      if (method === 'turn/start') starts.push(params.threadId)
      return { turn: { id: id() } }
    },
  })
  const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
  c.bind = async () => {}
  const [p] = c.projects
  const [a, b] = p.workers
  async function act(type, data) {
    const result = await c.action({ type, project: p.id, key: id(), ...data })
    await flush()
    return result
  }
  const task = await act('task', { worker: a.id, title: 'Prepare release' })
  client.online = false
  c.agent(p, a, 'relay_send', { kind: 'question', to: b.id, text: 'Which timezone?' })
  await c.finish(p, a, { id: a.run.turn, status: 'completed' })
  await flush()
  const [q] = p.messages
  assert.equal(q.task, task)
  assert.equal(q.state, 'sent')
  const refresh = () => show(c.snapshot(), q.id)
  await refresh()
  assert.equal(await button('Reply').count(), 0)
  assert.equal(await button('Answer question').count(), 0)
  await page.getByText(/Account offline/).waitFor()
  await settings.press('Enter')
  assert.deepEqual(await events(), [{ kind: 'settings', tab: 'account' }])
  await settings.focus()
  await page.keyboard.down('Space')
  client.online = true
  await refresh()
  await page.keyboard.up('Space')
  assert.equal(await settings.count(), 0)
  await page.getByText(/Waiting for delivery/).waitFor()
  await page.getByText(/Once delivery is confirmed.*Answer question/).waitFor()
  assert.equal(await button('Reply').count(), 0)
  assert.deepEqual(await events(), [])
  assert.deepEqual(starts, [a.id])
  c.pump(p)
  await flush()
  await refresh()
  assert.equal(q.state, 'received')
  assert.deepEqual(starts, [a.id, b.id])
  assert.equal(await page.getByText(/Waiting for delivery/).count(), 0)
  assert.equal(await button('Reply').count(), 0)
  await button('Answer question').press('Space')
  await page.getByRole('textbox', { name: 'Answer for Bo' }).fill('Use UTC')
  await button('Submit answer').press('Enter')
  const actions = await events()
  assert.deepEqual(actions, [{ type: 'ack', data: { id: q.id, result: 'Use UTC' } }])
  await act(actions[0].type, actions[0].data)
  const [reply] = p.messages
  assert.equal(reply.replyTo, q.id)
  assert.equal(reply.resume, task)
  assert.equal(reply.to, a.id)
  assert.equal(reply.from, b.id)
  await show(c.snapshot(), reply.id)
  await button('Reply').press('Enter')
  assert.deepEqual(await events(), [{ kind: 'message', worker: a.id, source: b.id }])
})

test('only the exact fresh account wait offers its recovery route on a pending question', async (t) => {
  const ui = await receipt(t)
  if (!ui) return
  const { button, settings, show, events, page } = ui
  const p = project()
  const [a, b] = p.workers
  b.accountId = 'work'
  const q = {
    id: 'ask',
    kind: 'question',
    text: 'Which timezone?',
    from: a.id,
    to: b.id,
    at: 2,
    state: 'sent',
    task: 'release',
  }
  p.tasks = [{ id: q.task, worker: a.id, title: 'Release', at: 1, status: 'waiting', deps: [] }]
  p.messages = [q]
  const home = { id: 'default', name: 'Personal', online: true, signedIn: true }
  const work = { ...home, id: 'work', name: 'Studio', signedIn: false }
  const render = (changes = {}, accounts = [home, work]) =>
    show({ online: true, signedIn: true, accounts, projects: [{ ...p, ...changes }] }, q.id)
  await render()
  await page.getByText(/Check sign-in/).waitFor()
  assert.equal(await settings.count(), 1)
  await render({}, [home])
  await page.getByText(/Account unavailable/).waitFor()
  assert.equal(await settings.count(), 1)
  // A mismatch replaces settings. Releasing Space must not open a different route.
  const thread = button('Open thread')
  const mismatch = { ...b, threadAccountMismatch: true }
  await settings.focus()
  await page.keyboard.down('Space')
  await render({ workers: [a, mismatch] }, [home, { ...work, signedIn: true }])
  await page.keyboard.up('Space')
  assert.deepEqual(await events(), [])
  assert.equal(await settings.count(), 0)
  assert.equal(await button('Reply').count(), 0)
  assert.equal(await button('Answer question').count(), 0)
  assert.match(await page.locator('.rd-body').innerText(), /Thread account mismatch.*Studio \(work\)/s)
  await thread.press('Enter')
  assert.deepEqual(await events(), [{ kind: 'thread', id: b.id }])
  await render({ workers: [a, mismatch] }, [home, work, work])
  assert.equal(await thread.count(), 0)
  await render({}, [home, work, work])
  assert.equal(await settings.count(), 0)
  for (const changes of [
    { activityStale: true },
    { workers: [a, b, b] },
    { tasks: [...p.tasks, ...p.tasks] },
    { workers: [a, mismatch], activityStale: true },
    { workers: [a, mismatch, b] },
    { workers: [a] },
    { workers: [a, mismatch], messages: [q, { ...q, id: 'older', at: 1, kind: 'message' }] },
    { workers: [a, { ...b, queuePaused: true }] },
    { messages: [q, { ...q, id: 'first', at: 1, kind: 'message' }] },
    { messages: [q, q] },
    { messages: [{ ...q, failed: true }] },
    { messages: [{ ...q, receivedAt: 3 }] },
    { messages: [{ ...q, attempt: 'reserved' }] },
    { issues: [{ id: 'effort', worker: b.id, message: q.id, kind: 'effort', title: 'Review settings' }] },
  ]) {
    await render(changes)
    assert.equal(await settings.count(), 0, JSON.stringify(changes))
    assert.equal(await thread.count(), 0, JSON.stringify(changes))
    assert.equal(await button('Reply').count(), 0)
  }
  assert.deepEqual(await events(), [])
})

test('personal questions and taskless answers retain their receipts during a login hold and replay', async (t) => {
  const ui = await receipt(t)
  if (!ui) return
  const { page, show, button, settings, events } = ui
  const body = page.locator('.rd-body')
  for (const reply of [false, true]) {
    const db = new Store(':memory:')
    t.after(() => db.close())
    const p = project()
    const [a, b] = p.workers
    if (reply)
      p.messages.push({
        id: 'ask',
        kind: 'question',
        text: 'Which timezone?',
        at: 1,
        from: a.id,
        to: b.id,
        state: 'received',
        receivedAt: 2,
      })
    db.save(p)
    const starts = []
    const client = Object.assign(new EventEmitter(), {
      online: false,
      signedIn: false,
      accountChanged: true,
      async rpc(method, params) {
        if (method === 'turn/start') starts.push(params.threadId)
        return { turn: { id: id() } }
      },
    })
    const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
    c.bind = async () => {}
    const action = {
      key: id(),
      project: p.id,
      ...(reply
        ? { type: 'ack', id: 'ask', result: 'UTC' }
        : { type: 'message', kind: 'question', to: a.id, exactAddress: true, text: 'Which timezone?' }),
    }
    assert.equal(await c.action(action), action.key)
    assert.equal(await c.action(action), action.key)
    await flush()
    const view = c.snapshot()
    const [m] = view.projects[0].messages
    assert.equal(m.state, 'sent')
    assert.equal(m.receivedAt, undefined)
    assert.equal(m.resume, undefined)
    const ids = reply ? ['ask', m.id] : [m.id]
    for (const message of ids) {
      await show(view, message)
      const text = await body.innerText()
      assert.match(text, /Sign-in changed/)
      assert.match(text, reply ? /answer is already linked/i : /Your question is queued/)
      assert.doesNotMatch(text, /original task|Answer question|Waiting for delivery confirmation/)
      if (message === 'ask') assert.match(text, /Reply to Ari · Sent/)
      else assert.equal(await body.locator('.rd-track [data-reached=true]').count(), 1)
      assert.equal(await button('Reply').count(), 0)
      await settings.press('Enter')
      assert.deepEqual(await events(), [{ kind: 'settings', tab: 'account' }])
    }
    assert.deepEqual(starts, [])
    Object.assign(client, { online: true, signedIn: true, accountChanged: false })
    c.pumpAll()
    await flush()
    assert.equal(await c.action(action), action.key)
    await flush()
    assert.deepEqual(starts, [a.id])
    const restored = c.snapshot()
    assert.equal(restored.projects[0].messages.length, ids.length)
    assert.equal(restored.projects[0].messages[0].state, 'received')
    for (const message of ids) {
      await show(restored, message)
      assert.equal(await settings.count(), 0)
      assert.doesNotMatch(await body.innerText(), /Sign-in changed/)
    }
  }
})

test('only the exact queued question or verified taskless reply gets its recipient’s recovery link', async (t) => {
  const ui = await receipt(t)
  if (!ui) return
  const { page, show, button, settings, events } = ui
  const thread = button('Open thread')
  const p = project()
  const [a, b] = p.workers
  a.accountId = 'work'
  b.name = a.name
  const home = { id: 'default', name: 'Home', provider: 'codex', online: true, signedIn: true }
  const work = { ...home, id: 'work', name: 'Studio', online: false }
  const pending = { id: 'new', to: a.id, state: 'sent', at: 3, createdByUser: true }
  const question = { kind: 'question', text: 'Which timezone?' }
  const mission = {
    ...pending,
    ...question,
    missionQuestion: 'ship',
    canWithdraw: true,
    withdrawalVersion: 'a'.repeat(64),
  }
  const answer = { ...pending, kind: 'message', from: b.id, replyTo: 'ask', text: 'UTC' }
  const source = { ...question, id: 'ask', from: a.id, to: b.id, at: 1, state: 'acted', result: 'UTC' }
  for (const messages of [[mission], [answer, source]]) {
    const render = (id, changes = {}, accounts = [home, work]) =>
      show({ online: true, signedIn: true, projects: [{ ...p, messages, ...changes }], accounts }, id)
    for (const { id } of messages) {
      await render(id)
      await page.getByText('Account offline', { exact: true }).waitFor()
      if (messages[0] === mission) assert.equal(await button('Withdraw question').count(), 1)
      await render(id, {}, [home])
      await page.getByText('Account unavailable', { exact: true }).waitFor()
      await settings.focus()
      await page.keyboard.down('Space')
      await render(id, {}, [home, { ...work, provider: 'claude', online: true }])
      await page.keyboard.up('Space')
      assert.deepEqual(await events(), [])
      assert.equal(await settings.count(), 0)
      await page.getByText('Thread account mismatch', { exact: true }).waitFor()
      await thread.press('Enter')
      assert.deepEqual(await events(), [{ kind: 'thread', id: a.id }])
      await render(id, {}, [home, work, work])
      assert.equal(await settings.count(), 0)
      assert.equal(await thread.count(), 0)
      const [delivery, ...rest] = messages
      for (const changes of [
        { activityStale: true },
        { workers: [a, b, a] },
        { messages: [...messages, { ...delivery }] },
        { messages: [...messages, { ...pending, id: 'older', kind: 'message', text: 'Older', at: 0 }] },
        ...[
          { state: 'acted' },
          { attempt: 'reserved' },
          { receivedAt: 2 },
          { failed: true },
          { dismissed: true },
        ].map((change) => ({ messages: [{ ...delivery, ...change }, ...rest] })),
        ...(delivery === answer
          ? [
              { messages: [answer, { ...source, task: 'unverified' }] },
              { messages: [answer, { ...source, result: 'Changed' }] },
              { messages: [answer, source, { ...answer, id: 'another' }] },
            ]
          : [{ messages: [{ ...mission, createdByUser: false }] }]),
      ]) {
        await render(id, changes)
        assert.equal(await settings.count(), 0, JSON.stringify(changes))
        assert.equal(await thread.count(), 0, JSON.stringify(changes))
      }
    }
  }
  assert.deepEqual(await events(), [])
})
