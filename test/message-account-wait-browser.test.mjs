import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'

function project() {
  const p = makeProject('Release', '/fixture', 'main')
  p.workers = ['author', 'recipient'].map((id, skin) => ({
    id,
    name: 'Kai',
    codex: id,
    skin,
    role: 'Developer',
    chat: [],
  }))
  return p
}

async function receipts(t) {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  t.after(() => assert.deepEqual(errors, []))
  await page.setViewportSize({ width: 320, height: 640 })
  const show = (snapshot, id) =>
    page.evaluate(([s, id]) => window.show([s.projects[0], { kind: 'message', id }, s]), [snapshot, id])
  const button = (name) => page.getByRole('button', { name, exact: true })
  const events = () => page.evaluate(() => window.events.splice(0))
  return { page, show, events, button, settings: button('Connection settings') }
}

test('immediate peer and personal deliveries show one account wait until the exact receipt arrives', async (t) => {
  const ui = await receipts(t)
  if (!ui) return
  const { page, show, events, button, settings } = ui
  for (const kind of ['message', 'handoff'])
    for (const direct of [false, true]) {
      const db = new Store(':memory:')
      t.after(() => db.close())
      db.save(project())
      const starts = []
      const client = Object.assign(new EventEmitter(), {
        online: false,
        signedIn: false,
        async rpc(method, params) {
          if (method === 'turn/start') starts.push(params.threadId)
          return { turn: { id: id() } }
        },
      })
      const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
      c.bind = async () => {}
      const [p] = c.projects
      const [from, to] = p.workers
      const payload = { kind, to: to.id, text: 'Review the change' }
      const key = direct
        ? await c.action({ type: 'message', project: p.id, key: id(), exactAddress: true, ...payload })
        : c.agent(p, from, 'relay_send', payload).message
      await flush()
      const refresh = () => show(c.snapshot(), key)
      await refresh()
      const body = page.locator('.rd-body')
      assert.match(await body.innerText(), /Account offline/)
      assert.doesNotMatch(
        await body.innerText(),
        /Answer question|Your question|original task|already linked/i,
      )
      assert.equal(await button('Record action').count(), 0)
      if (direct) assert.ok(await button('Withdraw ' + kind).isVisible())
      assert.ok(await body.evaluate((el) => el.scrollWidth <= el.clientWidth))
      await settings.press('Enter')
      assert.deepEqual(await events(), [{ kind: 'settings', tab: 'account' }])
      assert.deepEqual(starts, [])
      Object.assign(client, { online: true, signedIn: true })
      c.pumpAll()
      await flush()
      await refresh()
      assert.deepEqual(starts, [to.codex])
      assert.equal(to.run.delivery, key)
      assert.equal(p.messages[0].state, 'received')
      assert.equal(await settings.count(), 0)
      assert.equal(await body.locator('.rd-track [data-reached=true]').count(), 2)
      await button('Record action').press('Space')
      await page.getByRole('textbox').fill('Checked')
      await button('Record action').press('Enter')
      const [ack] = await events()
      assert.deepEqual(ack, { type: 'ack', data: { id: key, result: 'Checked' } })
      await c.action({ ...ack.data, type: ack.type, project: p.id, key: id() })
      await refresh()
      assert.equal(await body.locator('.rd-track [data-reached=true]').count(), 3)
      assert.deepEqual(starts, [to.codex])
    }
})

test('only a fresh ordinary queue head gets the matching recovery route', async (t) => {
  const ui = await receipts(t)
  if (!ui) return
  const { page, show, events, button, settings } = ui
  const p = project()
  const [from, to] = p.workers
  to.accountId = 'work'
  const account = { id: 'work', name: 'Studio', provider: 'codex', online: false, signedIn: false }
  const message = {
    id: 'delivery',
    kind: 'handoff',
    from: from.id,
    to: to.id,
    text: 'Review the change',
    state: 'sent',
    at: 3,
  }
  const render = (change = {}, extra = {}) =>
    show(
      {
        online: true,
        accounts: [account],
        projects: [{ ...p, messages: [{ ...message, ...change }], ...extra }],
      },
      message.id,
    )
  await render()
  await settings.focus()
  await page.keyboard.down('Space')
  await render({}, { workers: [from, { ...to, threadAccountMismatch: true }] })
  await page.keyboard.up('Space')
  assert.deepEqual(await events(), [])
  const thread = button('Open thread')
  await thread.press('Enter')
  assert.deepEqual(await events(), [{ kind: 'thread', id: to.id }])
  for (const change of [
    { defer: true },
    { receivedAt: 5 },
    { attempts: [{ id: 'old', worker: to.id, status: 'failed', startedAt: 4 }] },
    { replyTo: 'unknown' },
    { resume: 'unknown' },
    { from: undefined },
    { from: undefined, createdByUser: false },
    { from: undefined, createdByUser: true, updateId: 'team' },
    { task: 'unknown' },
    { deliveryHold: 'ambiguous' },
    { reservedFor: 'other' },
  ]) {
    await render(change)
    assert.equal(await settings.count(), 0, JSON.stringify(change))
  }
  for (const extra of [
    { workers: [from, to, to] },
    { activityStale: true },
    { paused: true },
    { messages: [message, { ...message, id: 'older', at: 1 }] },
    { issues: [{ id: 'held', kind: 'effort', worker: to.id, message: message.id, title: 'Review effort' }] },
  ]) {
    await render({}, extra)
    assert.equal(await settings.count(), 0, JSON.stringify(extra))
  }
  assert.deepEqual(await events(), [])
})
