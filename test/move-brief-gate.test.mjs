import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { revisionContinuation } from '../server/revision-input.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'
import { detailsPage } from './helpers/details-page.mjs'

const rule = 'private-rule-id'
const receipt = (revision = 1, decision = 1) => ({ revision, decisions: [{ id: rule, revision: decision }] })
const guard = { holdForBrief: true }
const text = { remaining: 'Verify redirects' }

function fixture(t, status = 'interrupted', pinned = false, prepare) {
  const cwd = mkdtempSync(join(tmpdir(), 'move-gate-'))
  const file = join(cwd, 'project.sqlite')
  const seed = makeProject('Guide', cwd, 'main')
  seed.paused = true
  seed.workers = ['A', 'B'].map((id) => ({ id, name: id, codex: id, chat: [] }))
  seed.notes = [{ id: rule, decision: true, text: 'Initial rule', at: 1 }]
  seed.tasks = [
    {
      id: 'guide',
      worker: 'A',
      title: 'Publish guide',
      status,
      deps: [],
      ...(pinned && { decisionRefs: receipt().decisions }),
      attempts: [{ id: 'source', worker: 'A', cwd, status, startedAt: 1, endedAt: 2 }],
    },
  ]
  prepare?.(seed.tasks[0])
  let db = new Store(file)
  db.save(seed)
  t.after(() => {
    db.close()
    rmSync(cwd, { recursive: true, force: true })
  })
  const starts = []
  let c
  function connect() {
    const client = Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      async rpc(method, params) {
        assert.equal(method, 'turn/start')
        starts.push(params)
        return { turn: { id: id() } }
      },
    })
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ branch: 'main', dirty: false }) })
    // The simulated workers already have threads. No Git or native CLI needed.
    c.bind = async () => {}
    client.emit('ready')
  }
  connect()
  const view = () => c.snapshot().projects[0]
  const task = () => view().tasks.find((row) => row.id === 'guide')
  const owner = () => view().workers.find((w) => w.id === 'B').missionVersion
  const act = async (type, fields) => {
    const result = await c.action({ type, project: seed.id, key: id(), ...fields })
    await flush()
    return result
  }
  const target = () => ({
    worker: 'B',
    expectedOwner: owner(),
    expectedAssignmentVersion: task().assignmentVersion,
  })
  const move = (fields = guard) => ({
    ...target(),
    id: 'guide',
    expectedWorker: 'A',
    expectedStatus: status,
    expectedTurnId: null,
    expectedMoveBrief: receipt(),
    moveNote: { attempt: 'source', ...fields },
  })
  const issues = () => view().issues.filter((i) => !i.closed && i.id === 'move-brief:guide')
  function held() {
    assert.equal(task().status, 'waiting')
    assert.equal(task().attempts.length, 1)
    assert.deepEqual(
      issues().map((i) => [i.kind, i.worker, i.task]),
      [['decision change', 'B', 'guide']],
    )
    assert.ok(!c.projects[0].issues.some((i) => i.id === 'move-brief:guide'))
  }
  return {
    get db() {
      return db
    },
    task,
    view,
    starts,
    act,
    move,
    issues,
    held,
    confirm: (brief) => ({ ...target(), task: 'guide', brief, key: id() }),
    run: () => act('pause', { paused: false }),
    brief: () =>
      act('brief', { goals: 'Current goals', constraints: '', conventions: '', expectedRevision: 1 }),
    decision: () => act('note', { id: rule, text: 'Current rule', expectedRevision: 1 }),
    async restart() {
      db.close()
      db = new Store(file)
      connect()
      await flush()
    },
    async finish() {
      const p = c.projects[0],
        w = p.workers.find((w) => w.id === 'B')
      await c.finish(p, w, { id: w.run.turn, status: 'completed' })
      await flush()
    },
  }
}

function submitted(f, brief, withText = false) {
  assert.equal(f.issues().length, 0)
  assert.equal(f.task().moveNote, undefined)
  assert.equal(f.task().attempts.length, 2)
  const attempt = f.task().attempts[1]
  assert.equal(attempt.worker, 'B')
  assert.deepEqual(attempt.brief, brief)
  assert.deepEqual(attempt.moveNote.atMove, receipt())
  const turn = f.starts.at(-1)
  const suffix = withText
    ? '\n\nContinuation note from the developer\n\nRemaining work\nVerify redirects'
    : ''
  assert.equal(turn.input[0].text, 'Publish guide' + suffix)
  if (!withText) assert.doesNotMatch(JSON.stringify(turn), /Continuation note from the developer/)
  assert.doesNotMatch(
    JSON.stringify(turn),
    /private-rule-id|holdForBrief|atMove|confirmedBrief|previewMatched|move-brief:guide/,
  )
  return attempt.moveNote
}

test('review alone keeps automatic latest guidance, including a normal continuation note', async (t) => {
  const f = fixture(t)
  await f.act('reassign', f.move(text))
  await f.brief()
  await f.decision()
  await f.restart()
  await f.run()
  assert.equal(f.starts.length, 1)
  const wire = JSON.stringify(f.starts[0])
  assert.match(wire, /Current goals/)
  assert.match(wire, /Current rule/)
  assert.doesNotMatch(wire, /Initial rule/)
  const note = submitted(f, receipt(2, 2), true)
  assert.equal(note.holdForBrief, undefined)
  assert.equal(note.confirmedBrief, undefined)
})

test('only a reviewed reassign accepts the opt-in, and unchanged guidance needs no confirmation', async (t) => {
  const f = fixture(t)
  const { expectedMoveBrief, ...unreviewed } = f.move()
  await assert.rejects(f.act('reassign', unreviewed))
  await assert.rejects(f.act('editTask', { ...f.move(), title: 'Edited' }))
  await assert.rejects(f.act('reassign', f.move({ ...guard, confirmedBrief: receipt() })))
  assert.equal(f.task().worker, 'A')
  await f.act('reassign', f.move())
  await f.act('note', { text: 'The blue redirect is unused' })
  await f.run()
  assert.equal(f.starts.length, 1)
  assert.doesNotMatch(JSON.stringify(f.starts[0]), /The blue redirect is unused/)
  const note = submitted(f, receipt())
  assert.equal(note.holdForBrief, true)
  assert.equal(note.confirmedBrief, undefined)
})

test('a brief-only change survives restart and holds just the moved assignment until exact confirmation', async (t) => {
  const f = fixture(t)
  await f.act('reassign', f.move())
  await f.brief()
  await f.restart()
  await f.run()
  f.held()
  assert.equal(f.starts.length, 0)
  await f.act('task', { worker: 'B', title: 'Unrelated work' })
  assert.deepEqual(
    f.starts.map((r) => r.input[0].text),
    ['Unrelated work'],
  )
  await f.finish()
  f.held()
  const stale = f.confirm(receipt(2))
  await f.act('workerGoal', { worker: 'B', expectedRevision: 0, text: 'Updated recipient goal' })
  assert.notEqual(stale.expectedOwner, f.confirm(receipt(2)).expectedOwner)
  await assert.rejects(f.act('confirmMoveBrief', stale))
  await assert.rejects(f.act('confirmMoveBrief', f.confirm(receipt())))
  for (const invalid of [
    { worker: 'A' },
    { worker: '' },
    { worker: undefined },
    { task: undefined },
    { text: 'override' },
  ]) {
    await assert.rejects(f.act('confirmMoveBrief', { ...f.confirm(receipt(2)), ...invalid }))
  }
  await assert.rejects(
    f.act('confirmMoveBrief', { ...f.confirm(receipt(2)), expectedAssignmentVersion: 'stale' }),
  )
  f.held()
  const current = f.confirm(receipt(2))
  await Promise.all([f.act('confirmMoveBrief', current), f.act('confirmMoveBrief', current)])
  await f.act('confirmMoveBrief', current)
  assert.equal(f.starts.length, 2)
  assert.match(JSON.stringify(f.starts[1]), /Current goals/)
  const note = submitted(f, receipt(2))
  assert.equal(note.holdForBrief, true)
  assert.deepEqual(note.confirmedBrief, receipt(2))
  await f.restart()
  await f.act('confirmMoveBrief', current)
  assert.deepEqual(f.task().attempts[1].moveNote, note)
  assert.equal(f.starts.length, 2)
  await f.act('resume', { id: 'guide' })
  assert.equal(f.starts.length, 3)
  assert.equal(f.task().attempts[2].moveNote, undefined)
})

test('recent decision drift alone holds a failed transfer and replay cannot approve later guidance', async (t) => {
  const f = fixture(t, 'failed')
  await f.act('reassign', f.move({ ...guard, ...text }))
  await f.decision()
  await f.restart()
  f.held()
  await assert.rejects(f.act('confirmMoveBrief', f.confirm(receipt())))
  const first = f.confirm(receipt(1, 2))
  await f.act('confirmMoveBrief', first)
  assert.deepEqual(f.task().moveNote.confirmedBrief, receipt(1, 2))
  await f.brief()
  await f.restart()
  await f.act('confirmMoveBrief', first)
  await f.run()
  f.held()
  assert.equal(f.starts.length, 0)
  await f.act('confirmMoveBrief', f.confirm(receipt(2, 2)))
  assert.equal(f.starts.length, 1)
  const note = submitted(f, receipt(2, 2), true)
  assert.deepEqual(note.confirmedBrief, receipt(2, 2))
  assert.equal(note.remaining, text.remaining)
  assert.match(JSON.stringify(f.starts[0]), /Current rule/)
  assert.doesNotMatch(JSON.stringify(f.starts[0]), /Initial rule/)
})

test('a failed confirmation save leaves the hold and the same request safe to retry after restart', async (t) => {
  const f = fixture(t)
  await f.act('reassign', f.move())
  await f.brief()
  await f.run()
  f.held()
  const request = f.confirm(receipt(2))
  const save = f.db.save.bind(f.db)
  t.mock.method(f.db, 'save', (p, events) => {
    if (p.tasks.some((task) => task.moveNote?.confirmedBrief)) throw new Error('Disk full')
    return save(p, events)
  })
  await assert.rejects(f.act('confirmMoveBrief', request), /Disk full/)
  f.held()
  assert.equal(f.task().moveNote.confirmedBrief, undefined)
  assert.equal(f.starts.length, 0)
  await f.restart()
  f.held()
  assert.equal(f.starts.length, 0)
  await f.act('confirmMoveBrief', request)
  await f.act('confirmMoveBrief', request)
  assert.equal(f.starts.length, 1)
  assert.deepEqual(submitted(f, receipt(2)).confirmedBrief, receipt(2))
})

test('confirming the shared guidance never advances a pinned decision', async (t) => {
  const f = fixture(t, 'interrupted', true)
  await f.act('reassign', f.move())
  await f.decision()
  await f.run()
  await f.act('confirmMoveBrief', f.confirm(receipt(1, 2)))
  assert.equal(f.issues().length, 0)
  assert.deepEqual(f.task().decisionRefs, receipt().decisions)
  assert.equal(f.task().status, 'waiting')
  assert.equal(f.starts.length, 0)
  await f.act('confirmDecision', {
    task: 'guide',
    id: rule,
    previousRevision: 1,
    revision: 2,
    expectedAssignmentVersion: f.task().assignmentVersion,
  })
  assert.equal(f.starts.length, 1)
  assert.deepEqual(f.task().attempts[1].decisionRefs, receipt(1, 2).decisions)
})

test('removing a withdrawn pin after restart preserves the reviewed shared-checkout move at dispatch', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.locator('.shade').evaluate((el) => (el.className = 'shade panel-task'))
  const feedback = 'Retest the UTC switch.'
  const f = fixture(t, 'interrupted', true, (task) => {
    task.review = true
    task.continuation = revisionContinuation(feedback)
    task.context = 'Keep  spacing\n<literal>'
    task.expected = 'Show offset'
    task.files = 'src/docs'
    task.evidence = { kind: 'files', text: 'Literal <offset>', edited: false }
    task.attempts[0].after = { branch: 'main', revision: 'a'.repeat(40), dirty: true }
  })
  const show = () =>
    page.evaluate(
      (p) => window.show([p, { kind: 'task', id: 'guide' }, { online: true, signedIn: true, projects: [p] }]),
      f.view(),
    )
  const button = (name) => page.getByRole('button', { name, exact: true })
  async function submit(name, type) {
    await button(name).click()
    const events = await page.evaluate(() => window.events.splice(0))
    assert.deepEqual(
      events.map((e) => e.type),
      [type],
    )
    await f.act(type, events[0].data)
  }

  await show()
  await button('Reassign').click()
  await page.getByRole('combobox', { name: 'Reassign to' }).selectOption('B')
  await page.getByText('Preview assignment text', { exact: true }).click()
  const preview = page.getByRole('region', { name: 'Assignment text' })
  const { title, context, expected, files, evidence } = f.task()
  assert.deepEqual(await preview.locator('p').allTextContents(), [
    title,
    feedback,
    context,
    expected,
    files,
    'Initial rule',
  ])
  await page.getByText('Preview shared brief and decisions', { exact: true }).click()
  await page.getByRole('checkbox', { name: 'Pause if shared guidance changes' }).check()
  await page.locator('summary').filter({ hasText: 'Attach prior checks or revisions' }).click()
  await page.getByRole('checkbox', { name: /Attempt 1 finish/ }).check()
  const note = await page
    .getByRole('region', { name: 'Continuation note preview' })
    .locator('.rd-copy')
    .textContent()
  assert.match(note, /a{40}/)
  await submit('Reassign task', 'reassign')
  await f.brief()
  await f.act('deleteNote', { id: rule, expectedRevision: 1 })
  await f.restart()
  await f.run()
  f.held()
  const current = { revision: 2, decisions: [] }
  await f.act('confirmMoveBrief', f.confirm(current))
  assert.equal(f.starts.length, 0)
  await show()
  await button('Edit').click()
  await page.getByRole('checkbox', { name: /Withdrawn/ }).press('Space')
  await submit('Save changes', 'editTask')
  assert.equal(f.starts.length, 1)
  const [turn] = f.starts
  assert.equal(turn.threadId, 'B')
  assert.ok(turn.input[0].text.includes(title))
  assert.ok(turn.input[0].text.endsWith(feedback + '\n\n' + note))
  const body = groupText(turn.additionalContext)
  for (const value of [context, expected, files, 'Current goals']) assert.ok(body.includes(value), value)
  assert.doesNotMatch(body, /Initial rule/)
  assert.deepEqual(JSON.parse(groupText(turn.additionalContext, 'relayEvidence')), [
    { id: 'E1', ...evidence },
  ])
  assert.deepEqual(f.task().attempts[1].moveNote.confirmedBrief, current)
  assert.equal(f.task().moveNote, undefined)
  assert.deepEqual(errors, [])
})
