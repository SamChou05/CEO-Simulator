import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, makeProject, id } from '../server/store.mjs'
import { previewDeferred } from '../server/deferred-context.mjs'
import { selectDeferred } from '../server/deferred-messages.mjs'
import { messageReceipt } from '../server/message-receipt.mjs'
import { groupText } from './helpers/context-groups.mjs'
import { detailsPage } from './helpers/details-page.mjs'

const A = 'source-11',
  B = 'target-22',
  C = 'other-33'

function setup(t, beforeStart) {
  const cwd = mkdtempSync(join(tmpdir(), 'relay-rename-'))
  const seed = makeProject('Guide', cwd, 'main')
  seed.workers = [A, B, C].map((id, skin) => ({
    id,
    skin,
    role: 'Engineer',
    name: ['Ada', 'Ben', 'Cy'][skin],
    codex: 'thread-' + id,
    chat: [],
  }))
  seed.workers[0].chat.push({ id: 'prior', role: 'user', text: 'PRIVATE_CHAT', at: 9 })
  const starts = []
  let db, c, p
  t.after(() => {
    db?.close()
    rmSync(cwd, { recursive: true, force: true })
  })
  function boot() {
    db?.close()
    db = new Store(join(cwd, 'probe.sqlite'))
    if (!c) db.save(seed)
    const client = Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      async rpc(method, params) {
        if (method === 'thread/name/set') return {}
        assert.equal(method, 'turn/start')
        starts.push(params)
        await beforeStart?.(starts.length)
        return { turn: { id: id() } }
      },
    })
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ branch: 'main', dirty: false }) })
    c.bind = async () => {}
    p = c.projects[0]
    client.emit('ready')
  }
  boot()
  const act = async (type, data) => {
    const result = await c.action({ type, project: p.id, key: id(), ...data })
    await flush()
    return result
  }
  const worker = (k) => p.workers.find((w) => w.id === k)
  const rename = (id, name) =>
    act('editWorker', { id, name, role: 'Engineer', instructions: 'PRIVATE_PROFILE' })
  return {
    act,
    worker,
    rename,
    starts,
    boot,
    view: () => c.snapshot().projects[0],
    get c() {
      return c
    },
    get p() {
      return p
    },
  }
}

test('Run history binds a selected deferred sender across restart, renames and name reuse', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 650 })
  const f = setup(t)
  const { act, worker, rename, starts, boot, view } = f
  const task = await act('task', { worker: A, title: 'Check guide' })
  const send = (text) =>
    f.c.agent(f.p, worker(A), 'relay_send', { to: 'Ben', kind: 'message', text, defer: true }).message
  const chosen = send('Reviewed finding')
  const other = send('PRIVATE_UNSELECTED')
  await f.c.finish(f.p, worker(A), { id: worker(A).run.turn, status: 'failed' })
  await act('pause', { paused: true })
  const row = view().tasks[0]
  const move = {
    key: id(),
    id: task,
    worker: B,
    expectedWorker: A,
    expectedStatus: 'failed',
    expectedTurnId: null,
    expectedOwner: view().workers[1].missionVersion,
    expectedAssignmentVersion: row.assignmentVersion,
    moveNote: { attempt: row.attempts[0].id, onlyDeferred: [chosen] },
  }
  const preview = () => {
    const s = view(),
      task = s.tasks[0]
    return selectDeferred(previewDeferred(s, B, task), task.moveNote || move.moveNote).deferred
  }
  assert.equal(preview()[0].from, 'Ada')
  await act('reassign', move)
  await rename(A, 'Nova')
  await rename(C, 'Ada')
  boot()
  await act('reassign', move)
  assert.equal(starts.length, 1)
  const expected = preview()
  assert.deepEqual(expected, [
    { id: chosen, kind: 'message', from: 'Nova', text: 'Reviewed finding', files: '', remaining: '' },
  ])
  const show = async (edit) => {
    const snapshot = structuredClone(f.c.snapshot())
    edit?.(snapshot.projects[0].tasks[0].attempts.at(-1))
    await page.evaluate(
      (data) => window.show(data),
      [snapshot.projects[0], { kind: 'task', id: task }, snapshot],
    )
  }
  await show()
  await page.getByText('Preview task inputs', { exact: true }).press('Enter')
  await page.locator('summary').filter({ hasText: 'Queued messages for Ben' }).press('Enter')
  const queue = page.getByRole('region', { name: 'Queued messages for Ben' })
  await queue.getByLabel('Inspect receipt for message 1').press('Enter')
  const shown = await queue.innerText()
  assert.match(shown, /from Nova/)
  assert.match(shown, /Sender · source-11/)
  assert.match(shown, /Recipient · target-22/)
  assert.ok(shown.includes(chosen))
  assert.doesNotMatch(shown, /PRIVATE_/)
  assert.deepEqual(await page.evaluate(() => window.events), [])
  await act('pause', { paused: false })
  const wire = starts[1]
  assert.equal(wire.threadId, 'thread-' + B)
  assert.deepEqual(JSON.parse(groupText(wire.additionalContext, 'relayDeferred')), expected)
  assert.doesNotMatch(JSON.stringify(wire), /PRIVATE_|deferredAuthors|source-11/)
  assert.equal(JSON.stringify(wire).split('Reviewed finding').length, 2)
  assert.equal(messageReceipt(f.p, worker(A), { id: chosen }).state, 'received')
  assert.throws(() => messageReceipt(f.p, worker(C), { id: chosen }))
  assert.equal(messageReceipt(f.p, worker(A), { id: other }).state, 'sent')
  const attempt = view().tasks[0].attempts.at(-1)
  assert.equal(attempt.worker, B)
  assert.deepEqual(attempt.deferred, [chosen])
  assert.equal(attempt.skippedDeferred, 1)
  const receipt = { message: chosen, from: A, name: 'Nova' }
  assert.deepEqual(attempt.deferredAuthors, [receipt])
  assert.equal(view().messages.find((m) => m.id === chosen).from, A)
  await f.c.finish(f.p, worker(B), { id: worker(B).run.turn, status: 'completed' })
  await show()
  await page.locator('summary').filter({ hasText: 'Run history (2)' }).press('Enter')
  const link = page.getByRole('button', { name: /Attached message from/ })
  assert.equal(await link.innerText(), 'Attached message from Nova · Reviewed finding')
  await rename(A, 'Vera')
  await rename(C, 'Nova')
  boot()
  await show()
  assert.match(await link.innerText(), /from Nova at dispatch · now Vera \(source-11\)/)
  assert.ok(await link.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  const chat = worker(B).chat.find((m) => m.id === chosen)
  assert.match(chat.text, /from Nova/)
  assert.equal(worker(C).name, 'Nova')
  assert.throws(() => messageReceipt(f.p, worker(C), { id: chosen }))
  await link.click()
  assert.deepEqual(await page.evaluate(() => window.events), [{ kind: 'message', id: chosen }])
  // A stored chat line still says Nova, but legacy runs cannot use prose as proof.
  await show((a) => delete a.deferredAuthors)
  assert.match(await link.innerText(), /from Vera .*Current sender name only/)
  assert.doesNotMatch(await link.innerText(), /Nova/)
  for (const rows of [
    [receipt, receipt],
    [{ ...receipt, from: C }],
    [{ ...receipt, message: other }],
    null,
  ]) {
    await show((a) => (a.deferredAuthors = rows))
    assert.match(await link.innerText(), /Unavailable sender/)
    assert.doesNotMatch(await link.innerText(), /Nova|Vera/)
  }
  assert.equal(starts.length, 2)
  assert.deepEqual(errors, [])
})

test('lost start provides no historical sender and retry binds the name before the acknowledgement', async (t) => {
  const accepted = Promise.withResolvers()
  const { act, rename, starts, boot, view } = setup(t, (n) => {
    if (n === 1) throw new Error('Start not confirmed')
    return accepted.promise
  })
  const message = await act('message', { from: A, to: B, kind: 'message', defer: true, text: 'Review this' })
  const task = await act('task', { worker: B, title: 'Check guide' })
  boot()
  const review = view().issues.find((i) => i.kind === 'delivery' && i.message === message)
  await rename(A, 'Nova')
  await act('resume', { id: task })
  await act('resolve', { id: review.id, answer: 'Resume' })
  assert.equal(starts.length, 2)
  assert.equal(view().tasks[0].attempts.at(-1).deferredAuthors, undefined)
  await rename(A, 'Vera')
  accepted.resolve()
  await flush()
  const [lost, retry] = view().tasks[0].attempts
  assert.deepEqual(lost.deferred, [message])
  assert.equal(lost.deferredAuthors, undefined)
  assert.deepEqual(retry.deferredAuthors, [{ message, from: A, name: 'Nova' }])
  assert.equal(view().messages[0].attempt, retry.id)
  assert.deepEqual(
    starts.map((s) => JSON.parse(groupText(s.additionalContext, 'relayDeferred'))[0].from),
    ['Ada', 'Nova'],
  )
})
