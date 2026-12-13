import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'

async function handoff(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Guide', '/fixture', 'main')
  seed.paused = true
  seed.workers = ['A', 'B'].map((name) => ({ id: name, name, codex: name, chat: [] }))
  seed.tasks = [
    { id: 'ahead', title: 'Earlier job', worker: 'B', status: 'queued', deps: [], at: 1 },
    {
      id: 'review',
      title: 'Review schema',
      worker: 'A',
      status: 'interrupted',
      deps: [],
      at: 1,
      attempts: [
        { id: 'source', turn: 'original', worker: 'A', status: 'interrupted', startedAt: 1, endedAt: 2 },
      ],
    },
  ]
  db.save(seed)
  let starts = 0
  function restart() {
    const client = Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      async rpc(method) {
        return method === 'turn/start' ? { turn: { id: 'turn-' + ++starts } } : {}
      },
    })
    const c = new Coordinator(db, client, undefined, {
      observeCheckout: () => ({ branch: 'main', dirty: false }),
    })
    c.bind = async () => {}
    client.emit('ready')
    return c
  }
  let c = restart()
  const snapshot = () => c.snapshot().projects[0]
  const act = async (type, fields) => {
    const result = await c.action({ type, project: seed.id, key: id(), ...fields })
    await flush()
    return result
  }
  const send = (text) => act('message', { to: 'B', kind: 'message', text, defer: true })
  const selected = await send('Private selection')
  await act('reassign', {
    id: 'review',
    worker: 'B',
    expectedOwner: snapshot().workers[1].missionVersion,
    expectedWorker: 'A',
    expectedStatus: 'interrupted',
    expectedTurnId: null,
    expectedAssignmentVersion: snapshot().tasks[1].assignmentVersion,
    moveNote: { attempt: 'source', onlyDeferred: [selected] },
  })
  c = restart()
  await act('pause', { paused: false })
  const p = c.projects[0]
  const recipient = p.workers[1]
  const late = await send('Private later arrival')
  await c.finish(p, recipient, { id: recipient.run.turn, status: 'completed' })
  await flush()
  const project = snapshot()
  const [earlier, moved] = project.tasks
  assert.equal(starts, 2)
  assert.equal(project.messages.find((m) => m.id === selected).attempt, earlier.attempts[0].id)
  assert.equal(project.messages.find((m) => m.id === late).state, 'sent')
  assert.deepEqual(moved.attempts[1].moveNote.onlyDeferred, [selected])
  assert.equal(moved.attempts[1].deferred, undefined)
  return { project, selected }
}

test('Run history follows a selection consumed by earlier work, never the later queued message', async (t) => {
  const { project, selected } = await handoff(t)
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 568 })
  const show = (p, panel = { kind: 'task', id: 'review' }) =>
    page.evaluate((args) => window.show(args), [p, panel])
  const events = () => page.evaluate(() => window.events.splice(0))
  await show(project)
  await page.locator('summary').filter({ hasText: 'Run history' }).press('Enter')
  const history = page.locator('.rd-evidence')
  const receipt = history.getByRole('button', { name: /Open receipt 1 · Received on another task/ })
  assert.match(await history.innerText(), /1 selected · 0 included at dispatch · 1 left for later/)
  assert.match(await history.innerText(), /Selected but not included.*other messages queued at dispatch/s)
  assert.doesNotMatch(await history.textContent(), /Private/)
  assert.ok(
    await history.evaluate(
      (el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth,
    ),
  )
  await receipt.press('Enter')
  const route = { kind: 'message', id: selected }
  assert.deepEqual(await events(), [route])
  await show(project, route)
  await page.getByRole('button', { name: 'Delivered with Earlier job' }).click()
  assert.deepEqual(await events(), [{ kind: 'task', id: 'ahead' }])
  await show(project)
  await page.locator('summary').filter({ hasText: 'Run history' }).press('Enter')
  // Current names can collide after the run, even across archived threads.
  const archived = structuredClone(project)
  for (const w of archived.workers) Object.assign(w, { name: 'Quinn', archived: true })
  archived.workers.reverse()
  await show(archived)
  assert.match(await history.innerText(), /Quinn · B · Archived.*Quinn · A · Archived/s)
  await receipt.press('Enter')
  assert.deepEqual(await events(), [route])
  archived.workers.push({ ...archived.workers[0] })
  await show(archived)
  assert.doesNotMatch(await history.innerText(), /Quinn · B/)
  assert.match(await history.innerText(), /Agent unavailable/)
  for (const change of [
    ({ p, m }) => p.messages.splice(p.messages.indexOf(m), 1),
    ({ p, m }) => p.messages.push({ ...m, to: 'A' }),
    ({ p }) => p.workers.push({ ...p.workers[1] }),
    ({ p }) => (p.activityStale = true),
    ({ p }) => (p.storageHold = { id: 'stale', since: 1 }),
    ({ p }) => (p.workers[1].threadAccountMismatch = true),
    ({ p }) => (p.workers[1].provider = 'claude'),
    ({ m }) => (m.dismissed = true),
    ({ m }) => Object.assign(m, { state: 'acted', actedAt: 1 }),
    ({ m }) => (m.failed = true),
    ({ m }) => (m.to = 'A'),
    ({ m, run }) => (m.attempt = run.id),
    ({ m }) => delete m.attempt,
    ({ other }) => (other.accountId = 'elsewhere'),
    ({ other }) => (other.deferred = []),
    ({ other, run }) => (other.endedAt = run.startedAt + 10),
    ({ other, run }) => (other.turn = run.turn),
    ({ other }) => (other.deferredAuthors = [{ message: selected, from: 'A', name: 'Agent' }]),
    ({ p, other }) =>
      p.tasks.push({ ...p.tasks[0], id: 'conflict', attempts: [{ ...other, id: 'another', turn: 'other' }] }),
    ({ run }) => delete run.turn,
    ({ p, other }) => p.messages.push({ id: 'collision', attempts: [other] }),
    ({ run }) => (run.accountId = 'elsewhere'),
    ({ run }) => (run.moveNote.attempt = 'original'),
    ({ run }) => (run.moveNote.onlyDeferred = [selected, selected]),
  ]) {
    const p = structuredClone(project)
    change({
      p,
      m: p.messages.find((m) => m.id === selected),
      run: p.tasks[1].attempts[1],
      other: p.tasks[0].attempts[0],
    })
    await show(p)
    assert.deepEqual(errors, [], String(change))
    assert.equal(await history.getByRole('button', { name: /Open receipt/ }).count(), 0, String(change))
    assert.match(
      await history.innerText(),
      /Receipt unavailable|Deferred message count unavailable/,
      String(change),
    )
    assert.doesNotMatch(await history.textContent(), /Private/)
  }

  // A held Space key must not open a replacement receipt on refresh.
  await show(project)
  await receipt.focus()
  await page.keyboard.down('Space')
  const replaced = structuredClone(project)
  replaced.tasks[0].attempts[0].id = 'new-run'
  replaced.messages.find((m) => m.id === selected).attempt = 'new-run'
  await show(replaced)
  await page.keyboard.up('Space')
  assert.deepEqual(await events(), [])
  assert.equal(await receipt.count(), 1)

  // The selection's ordinal is its only visible identity here. A key
  // pressed on position one must not open a row renumbered mid-gesture.
  await show(project)
  await receipt.focus()
  await page.keyboard.down('Space')
  const shifted = structuredClone(project)
  shifted.tasks[1].attempts[1].moveNote.onlyDeferred.unshift('missing')
  await show(shifted)
  await page.keyboard.up('Space')
  assert.equal(await history.getByRole('button', { name: /Open receipt 2/ }).count(), 1)
  assert.deepEqual(await events(), [])

  // An earlier unconfirmed reservation doesn't dispute a later receipt.
  const retry = structuredClone(project)
  retry.tasks[0].attempts.unshift({
    ...retry.tasks[0].attempts[0],
    id: 'lost',
    turn: undefined,
    status: 'failed',
  })
  await show(retry)
  assert.equal(await receipt.count(), 1)
  const m = retry.messages.find((m) => m.id === selected)
  Object.assign(m, { state: 'acted', actedAt: m.receivedAt })
  await show(retry)
  await history.getByRole('button', { name: /Open receipt 1 · Acted on/ }).click()
  assert.deepEqual(await events(), [route])

  // Native turn IDs may overlap across verified accounts.
  const source = retry.tasks[1].attempts[0]
  source.turn = retry.tasks[0].attempts[1].turn
  source.accountId = 'studio'
  retry.workers[0].accountId = 'studio'
  await show(retry)
  assert.equal(await history.getByRole('button', { name: /Open receipt/ }).count(), 1)
  delete retry.workers[0].accountId
  await show(retry)
  assert.equal(await history.getByRole('button', { name: /Open receipt/ }).count(), 0)

  // A result handoff uses its recorded recipient even after another move.
  const result = structuredClone(project)
  const task = result.tasks[1]
  task.worker = 'A'
  task.handoff = {
    source: { project: 'elsewhere', task: 'source-task', attempt: 'from' },
    to: 'B',
    intent: 'sent',
    at: task.attempts[1].startedAt,
  }
  task.evidence = { kind: 'result', edited: false, text: 'Done' }
  task.attempts.shift()
  const [run] = task.attempts
  delete run.moveNote
  run.resultFilter = { worker: 'B', intent: 'sent', onlyDeferred: [selected] }
  await show(result)
  await receipt.press('Space')
  assert.deepEqual(await events(), [route])
  const at = task.handoff.at
  task.handoff.at = 1
  await show(result)
  assert.equal(await receipt.count(), 0)
  task.handoff.at = at
  run.resultFilter.intent = 'wrong'
  await show(result)
  assert.equal(await receipt.count(), 0)
  assert.deepEqual(await events(), [])
  assert.deepEqual(errors, [])
})
