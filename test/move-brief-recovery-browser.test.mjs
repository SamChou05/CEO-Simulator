import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { briefReceipt } from '../server/project-brief.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'

function fixture(t, status) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Guide', '/fixture', 'main')
  seed.workers = ['A', 'B'].map((name, skin) => ({
    id: name,
    name,
    skin,
    role: 'Editor',
    codex: name,
    chat: [],
  }))
  db.save(seed)
  const starts = []
  const interrupts = []
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    async rpc(method, params) {
      if (method === 'turn/start') {
        starts.push(params.threadId)
        return { turn: { id: 'turn-' + starts.length } }
      }
      if (method === 'turn/interrupt') {
        interrupts.push(params.turnId)
        return
      }
      if (method === 'thread/read') return { thread: { id: 'A', cwd: seed.cwd, status: { type: 'idle' } } }
      if (method === 'thread/turns/list') return { data: [{ id: 'turn-1', status }] }
      throw new Error('Unexpected RPC ' + method)
    },
  })
  const checkout = { branch: 'main', dirty: false }
  const c = new Coordinator(db, client, undefined, { observeCheckout: () => checkout })
  c.bind = async () => {}
  const act = async (type, data) => {
    const result = await c.action({ project: seed.id, type, key: id(), ...data })
    await flush()
    return result
  }
  async function changeDuringStop() {
    const final = Promise.withResolvers()
    c.observeCheckout = () => final.promise
    client.emit('event', {
      method: 'turn/completed',
      params: { threadId: 'A', turn: { id: 'turn-1', status } },
    })
    await flush()
    await act('note', { text: 'Keep the legacy route.', decision: true })
    final.resolve(checkout)
    await flush()
  }
  return { c, act, changeDuringStop, starts, interrupts }
}

for (const status of ['interrupted', 'failed']) {
  test(
    'a move paused by changed guidance leads from Inbox to one fresh reassignment after the turn ' + status,
    async (t) => {
      const ui = await detailsPage(t)
      if (!ui) return
      const { page, errors } = ui
      const { c, act, changeDuringStop, starts, interrupts } = fixture(t, status)
      await page.setViewportSize({ width: 320, height: 568 })
      const task = { kind: 'task', id: await act('task', { worker: 'A', title: 'Build API' }) }
      const show = async (panel, change) => {
        const snapshot = structuredClone(c.snapshot())
        const [p] = snapshot.projects
        change?.(p)
        await page.evaluate(
          (args) => {
            document.querySelector('.shade').className = 'shade panel-' + args[1].kind
            window.show(args)
          },
          [p, panel, snapshot],
        )
      }
      const events = () => page.evaluate(() => window.events.splice(0))
      const button = (name) => page.getByRole('button', { name, exact: true })
      const notice = page.getByRole('status').filter({ hasText: 'Shared guidance changed' })
      async function checkNotice() {
        assert.equal(await notice.count(), 1)
        assert.match(await notice.innerText(), /Resume keeps the original agent/)
        assert.ok(
          await notice.evaluate(
            (el) =>
              el.scrollWidth <= el.clientWidth + 1 &&
              el.getBoundingClientRect().top >= 0 &&
              el.getBoundingClientRect().bottom <= innerHeight,
          ),
        )
        assert.ok(await button('Resume with original agent').isVisible())
      }
      async function move(retry) {
        await button('Reassign').press('Enter')
        const recipient = page.getByRole('combobox', { name: 'Reassign to' })
        assert.equal(await recipient.inputValue(), 'A')
        const submit = button('Reassign task')
        assert.ok(await submit.isDisabled())
        await recipient.selectOption('B')
        if (retry) assert.ok(await submit.isDisabled())
        await page.getByText('Preview shared brief and decisions', { exact: true }).press('Enter')
        if (retry)
          await page
            .getByRole('region', { name: 'Shared project context' })
            .getByText('Keep the legacy route.')
            .waitFor()
        assert.deepEqual(await events(), [])
        await submit.click()
        const actions = await events()
        assert.equal(actions.length, 1)
        const [{ type, data }] = actions
        assert.equal(type, 'reassign')
        assert.equal(data.worker, 'B')
        assert.equal(data.expectedTurnId, retry ? null : 'turn-1')
        assert.deepEqual(data.expectedMoveBrief, briefReceipt(c.projects[0]))
        await act(type, data)
      }
      await show(task)
      await move(false)
      await changeDuringStop()
      const [p] = c.projects
      const [issue] = p.issues
      assert.equal(issue.kind, status)
      assert.equal(issue.stop.reviewBrief, true)
      assert.equal(issue.stop.move, 'B')
      assert.equal(p.tasks[0].worker, 'A')
      assert.deepEqual(starts, ['A'])
      const inbox = { kind: 'issue', id: issue.id }
      // Preserve the reason text to catch a notice inferred from prose or an obsolete attempt.
      for (const change of [
        (view) => delete view.issues[0].stop.reviewBrief,
        (view) => (view.issues[0].stop.attempt = 'older'),
        (view) => (view.tasks[0].worker = 'B'),
      ]) {
        for (const panel of [inbox, task]) {
          await show(panel, change)
          assert.equal(await notice.count(), 0)
        }
      }
      await show(task, (view) => (view.workers[1].archived = true))
      assert.match(await notice.innerText(), /currently unavailable/)
      assert.equal(await button('Reassign').count(), 0)
      await show(inbox)
      await checkNotice()
      const link = page.getByRole('button', { name: /Build API/ })
      assert.equal(await link.count(), 1)
      await link.press('Enter')
      assert.deepEqual(await events(), [task])
      await show(task)
      await checkNotice()
      await move(true)
      assert.equal(p.tasks[0].worker, 'B')
      assert.equal(issue.closed, 'Reassigned')
      assert.deepEqual(starts, ['A', 'B'])
      assert.deepEqual(interrupts, ['turn-1'])
      for (const panel of [inbox, task]) {
        await show(panel)
        assert.equal(await notice.count(), 0)
      }
      assert.deepEqual(errors, [])
    },
  )
}
