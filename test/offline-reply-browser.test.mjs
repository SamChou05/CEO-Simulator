import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'

async function exchange(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Guide', '/fixture', 'main')
  seed.workers = ['author', 'editor'].map((id, skin) => ({
    id,
    skin,
    name: 'Sky',
    role: 'Developer',
    chat: [],
    accountId: skin ? 'default' : 'work',
  }))
  db.save(seed)
  const starts = []
  function client(account) {
    return Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      async rpc(method) {
        if (method === 'thread/start') return { thread: { id: 'same-native-thread' } }
        if (method === 'thread/name/set') return {}
        assert.equal(method, 'turn/start')
        starts.push(account)
        return { turn: { id: id() } }
      },
    })
  }
  const work = client('work')
  const pool = new CodexPool([
    { id: 'default', name: 'Personal', client: client('default') },
    { id: 'work', name: 'Studio', client: work },
  ])
  const c = new Coordinator(db, pool, undefined, { observeCheckout: () => ({ dirty: false }) })
  c.bind = async (_, w) => {
    w.codex ??= (await c.transport(w).rpc('thread/start', {})).thread.id
  }
  const [p] = c.projects
  const [author, editor] = p.workers
  async function act(type, fields) {
    const result = await c.action({ type, key: id(), project: p.id, ...fields })
    await flush()
    return result
  }
  const assignment = { worker: author.id, title: 'Publish guide' }
  const task = await act('task', assignment)
  const { message: question } = c.agent(p, author, 'relay_send', {
    to: editor.id,
    kind: 'question',
    text: 'Which timezone?',
  })
  await c.finish(p, author, { id: author.run.turn, status: 'completed' })
  await flush()
  work.online = false
  work.emit('offline', 'Disconnected')
  // A same-title assignment is already queued when the answer returns.
  const other = await act('task', assignment)
  const { message: answer } = c.agent(p, editor, 'relay_send', {
    kind: 'message',
    replyTo: question,
    to: author.id,
    text: 'Use UTC',
  })
  await c.finish(p, editor, { id: editor.run.turn, status: 'completed' })
  await flush()
  const [reply, ask] = p.messages
  assert.deepEqual(
    [ask.id, ask.task, ask.state, reply.id, reply.resume, reply.state],
    [question, task, 'acted', answer, task, 'sent'],
  )
  return { c, work, starts, author, task, other, question, answer, act }
}

test('both receipts point to the offline requester, then retire the route when the exact assignment resumes', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 640 })
  const { c, work, starts, author, task, other, question, answer, act } = await exchange(t)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const settings = button('Connection settings')
  const thread = button('Open thread')
  const resume = button('Resume agent queue')
  const body = page.locator('.rd-body')
  const events = () => page.evaluate(() => window.events.splice(0))
  const show = (id, s = c.snapshot()) =>
    page.evaluate(([id, s]) => window.show([s.projects[0], { kind: 'message', id }, s]), [id, s])
  const offline = c.snapshot()
  const mismatch = structuredClone(offline)
  mismatch.projects[0].workers[0].threadAccountMismatch = true
  for (const id of [question, answer]) {
    await show(id)
    assert.match(await body.innerText(), /Account offline.*Studio \(work\)/s)
    assert.equal(await settings.count(), 1)
    assert.equal(await button('Reply').count(), 0)
    assert.equal(await button('Answer question').count(), 0)
    assert.equal(await resume.count(), 0)
    assert.equal(await thread.count(), 0)
    assert.ok(await body.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await settings.press('Enter')
    await page.getByRole('button', { name: /Publish guide/ }).press('Enter')
    assert.deepEqual(await events(), [
      { kind: 'settings', tab: 'account' },
      { kind: 'task', id: task },
    ])
    await settings.focus()
    await page.keyboard.down('Space')
    await show(id, mismatch)
    await page.keyboard.up('Space')
    assert.deepEqual(await events(), [])
    assert.equal(await settings.count(), 0)
    assert.equal(await thread.count(), 1)
    assert.equal(await button('Reply').count(), 0)
    assert.match(await body.innerText(), /Thread account mismatch.*Studio \(work\)/s)
    await thread.press('Enter')
    assert.deepEqual(await events(), [{ kind: 'thread', id: author.id }])
  }
  for (const change of [
    (p) => (p.activityStale = true),
    (p) => (p.messages[0].resume = other),
    (p) => (p.messages[0].attempt = 'reserved'),
    (p) => (p.messages[0].receivedAt = p.messages[0].at),
    (p) =>
      p.messages.push({
        id: task, // An older delivery shares its ID with the assignment.
        to: author.id,
        kind: 'message',
        state: 'sent',
        at: 1,
        text: 'Older delivery',
      }),
    (p) => (p.messages[1].result = 'Changed answer'),
    (p) => p.messages.push({ ...p.messages[0], id: 'duplicate-reply' }),
    (p) => p.tasks.push({ ...p.tasks.find((row) => row.id === task) }),
    (p) => p.workers.push({ ...p.workers[0] }),
    (_, s) => s.accounts.push({ ...s.accounts.find((a) => a.id === 'work') }),
  ]) {
    const s = structuredClone(offline)
    change(s.projects[0], s)
    for (const id of [question, answer]) {
      await show(id, s)
      assert.equal(await settings.count(), 0, String(change))
      assert.equal(await thread.count(), 0, String(change))
      assert.doesNotMatch(await body.innerText(), /Account offline|Thread account mismatch/, String(change))
    }
  }
  await act('pauseWorker', { worker: author.id, paused: true, expectedRevision: 0 })
  for (const id of [question, answer]) {
    await show(id)
    assert.equal(await settings.count(), 0)
    assert.equal(await resume.count(), 1)
    assert.match(await body.innerText(), /Sky \(author\).*queue is paused/s)
  }
  await act('pauseWorker', { worker: author.id, paused: false, expectedRevision: 1 })
  assert.deepEqual(starts, ['work', 'default'])
  await show(answer)
  await settings.focus()
  await page.keyboard.down('Space')
  work.online = true
  work.emit('ready')
  await flush()
  assert.equal(author.run.task, task)
  const [reply] = c.projects[0].messages
  assert.deepEqual([reply.id, reply.state, reply.attempt], [answer, 'received', author.run.key])
  await show(answer)
  await page.keyboard.up('Space')
  for (const id of [answer, question]) {
    await show(id)
    assert.match(
      await body.innerText(),
      id === question ? /Reply to Sky \(author\).*received/i : /Sky \(author\) received this message/i,
    )
    assert.doesNotMatch(
      await body.innerText(),
      /Account offline|Thread account mismatch|queue is paused|Waiting for delivery confirmation|waiting on its account/,
    )
    assert.equal(await settings.count(), 0)
    assert.equal(await thread.count(), 0)
    assert.equal(await resume.count(), 0)
  }
  assert.deepEqual(await events(), [])
  assert.deepEqual(starts, ['work', 'default', 'work'])
  assert.deepEqual(errors, [])
})

test('dismissed exchanges keep the recorded reason and original delivery progress without a live wait', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 640 })
  const { c, starts, question, answer } = await exchange(t)
  const snapshot = structuredClone(c.snapshot())
  const [p] = snapshot.projects
  const [reply, ask] = p.messages
  const body = page.locator('.rd-body')
  const button = (name) => page.getByRole('button', { name, exact: true })
  const events = () => page.evaluate(() => window.events.splice(0))
  const show = async (id) => {
    await page.evaluate(([id, s]) => window.show([s.projects[0], { kind: 'message', id }, s]), [id, snapshot])
    const text = await body.innerText()
    assert.doesNotMatch(text, /Account offline|Waiting for delivery|Waiting for a response|queue is paused/i)
    assert.equal(
      await body
        .getByRole('button', { name: /Connection settings|Resume agent queue|Answer question|Record action/ })
        .count(),
      0,
    )
    return text
  }
  const progress = () => body.locator('.rd-track > div[data-reached=true]').count()
  const reason = 'The original assignment moved to another worker.'
  Object.assign(reply, { dismissed: true, dismissReason: reason })
  for (const received of [false, true]) {
    if (received) Object.assign(reply, { state: 'received', receivedAt: reply.at + 1 })
    const linked = await show(question)
    assert.ok(linked.includes(reason), linked)
    assert.match(linked, /Reply to Sky \(author\) · Dismissed/)
    assert.equal(await progress(), 3)
    await button('View reply').press('Enter')
    assert.deepEqual(await events(), [{ kind: 'message', id: answer }])
    const text = await show(answer)
    assert.ok(text.includes(reason), text)
    assert.equal(await progress(), received ? 2 : 1)
    await button('View original question').press('Enter')
    assert.deepEqual(await events(), [{ kind: 'message', id: question }])
  }

  // A later assignment change cannot explain an older unlabelled dismissal.
  delete reply.dismissReason
  p.tasks.find((row) => row.id === reply.resume).worker = 'editor'
  for (const id of [question, answer]) {
    const legacy = await show(id)
    assert.match(legacy, /dismissed/i)
    assert.doesNotMatch(legacy, /moved|reassigned|cancelled|interrupted/i)
  }

  p.messages = [ask]
  delete ask.result
  delete ask.actedAt
  Object.assign(ask, {
    state: 'received',
    dismissed: true,
    dismissReason: 'The original assignment was cancelled.',
  })
  const closed = await show(question)
  assert.ok(closed.includes(ask.dismissReason), closed)
  assert.equal(await progress(), 2)
  assert.equal(await button('View reply').count(), 0)
  assert.deepEqual(await events(), [])
  assert.deepEqual(starts, ['work', 'default'])
  assert.deepEqual(errors, [])
})
