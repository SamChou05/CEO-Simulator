import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush, setTimeout as delay } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { actionReceipt } from '../server/request-digest.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'

const goal = { worker: 'lead', title: 'Review release', checkAfterDelegation: true }
const work = { to: 'Builder', goal: 'Verify API' }
async function until(ready) {
  const end = Date.now() + 10000
  while (!ready()) {
    assert.ok(Date.now() < end, 'Timed out waiting for the approved check to release a turn')
    await delay(10)
  }
}

// Keep the same HEAD throughout both check generations. A base approval
// must never satisfy the post-delegation check, even with identical code.
function checkout(t) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'relay-postgate-')))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const git = (args, input) =>
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
      cwd,
      input,
      encoding: 'utf8',
      env: { HOME: cwd, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' },
    }).trim()
  git(['init', '--quiet', '--template=', '-b', 'main'])
  const config = JSON.stringify({ actions: { verify: 'git rev-parse HEAD' } })
  const blob = git(['hash-object', '-w', '--stdin'], config)
  const tree = git(['mktree'], '100644 blob ' + blob + '\trelay.json\n')
  const author = 'Test <test@example.invalid> 1700000000 +0000'
  const revision = git(
    ['hash-object', '-w', '-t', 'commit', '--stdin'],
    'tree ' + tree + '\nauthor ' + author + '\ncommitter ' + author + '\n\nFixture\n',
  )
  git(['update-ref', 'refs/heads/main', revision])
  git(['read-tree', '--reset', '-u', revision])
  return { cwd, revision }
}

function fixture(t, { restored, repo, demo, paused } = {}) {
  const store = new Store(':memory:')
  const seed = makeProject('Trial', repo?.cwd ?? '/fixture', 'main')
  seed.demo = demo
  seed.paused = paused
  seed.workers = ['Lead', 'Builder'].map((name) => ({
    id: name.toLowerCase(),
    name,
    role: name,
    codex: name,
    lead: name === 'Lead',
    chat: [],
  }))
  store.save(restored ?? seed)
  const starts = []
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  client.rpc = async (method, data) => {
    if (method === 'turn/start') {
      starts.push(data)
      return { turn: { id: id() } }
    }
    return {}
  }
  const c = new Coordinator(store, client, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false, revision: repo?.revision }),
  })
  c.bind = async () => {}
  t.after(async () => {
    await c.checks.close()
    store.close()
  })
  const [p] = c.projects
  const [lead, builder] = p.workers
  async function act(type, data) {
    const result = await c.action({ project: p.id, key: id(), type, ...data })
    await flush()
    return result
  }
  async function finish(w, status = 'completed') {
    await c.finish(p, w, { id: w.run.turn, status })
    await flush()
  }
  async function delegate(fields = work) {
    const result = c.agent(p, lead, 'relay_delegate', fields)
    await flush()
    return result.task
  }
  async function approve() {
    const task = p.tasks[0].id
    const { review, actions } = await act('checkPreview', { task })
    const request = { task, review, key: id(), fingerprint: actions[0].fingerprint }
    const run = await act('runCheck', request)
    assert.equal(await act('runCheck', request), run)
    await until(() => lead.run?.turn)
    assert.equal(p.tasks[0].attempts.at(-1).checkRunId, run)
    return run
  }
  return { c, p, lead, builder, act, finish, delegate, starts, store, approve }
}

test('only an ordinary new local lead task accepts a boolean and confirms a bound receipt', async (t) => {
  const { act, p, starts } = fixture(t, { paused: true })
  for (const fields of [
    { worker: 'builder' },
    { worker: 'Lead' },
    { planOnly: true },
    ...[null, 1, {}, 'true'].map((checkAfterDelegation) => ({ checkAfterDelegation })),
  ])
    await assert.rejects(act('task', { ...goal, ...fields }), /lead/i)
  for (const type of ['chat', 'editTask', 'reassign', 'startFirstTask', 'launchMission'])
    await assert.rejects(act(type, goal), /check after delegation/)
  await assert.rejects(
    act('launchMission', { missionId: 'attempt', goal: 'Launch', steps: [{ ...goal, id: 'one', deps: [] }] }),
    /standalone lead/,
  )
  await assert.rejects(fixture(t, { demo: true }).act('task', goal), /lead/i)
  const legacy = { type: 'task', project: p.id, key: id(), ...goal }
  p.calls['action:' + legacy.key] = actionReceipt(legacy, legacy.key)
  await assert.rejects(act('task', legacy), /cannot confirm/)
  assert.deepEqual(p.tasks, [])
  assert.deepEqual(starts, [])
})

test('no child means no new check, including legacy and explicitly disabled requests', async (t) => {
  const { p, act, finish, lead, starts } = fixture(t)
  for (const checkAfterDelegation of [undefined, false, true]) {
    await act('task', { ...goal, checkAfterDelegation })
    const parent = p.tasks.at(-1)
    await finish(lead)
    assert.equal(parent.status, 'completed')
    assert.equal(parent.requireCheck, undefined)
    assert.equal(parent.checkGeneration, undefined)
  }
  assert.equal(starts.length, 3)
})

test('waiving this review needs the current check version and does not skip outstanding work', async (t) => {
  const { p, act, lead, builder, finish, delegate, starts } = fixture(t)
  const id = await act('task', goal)
  const child = await delegate()
  await finish(lead)
  const [task] = p.tasks
  const edit = { id, worker: lead.id, title: task.title, deps: [child], requireCheck: false }
  await assert.rejects(
    act('editTask', { ...edit, expectedCheckGeneration: null }),
    /Check requirements changed/,
  )
  assert.equal(task.requireCheck, true)
  await act('editTask', { ...edit, expectedCheckGeneration: task.checkGeneration })
  assert.equal(task.checkAfterDelegation, true)
  assert.equal(task.requireCheck, false)
  assert.equal(task.status, 'waiting')
  assert.equal(starts.length, 2)
  await finish(builder)
  assert.equal(starts.length, 3)
  assert.equal(lead.run.task, id)
  await finish(lead)
  assert.equal(task.status, 'completed')
})

test('multiple delegates arm one gate, preserved through restart and exact creation and edit retries', async (t) => {
  const { c, p, act, finish, lead, builder, delegate, starts, store } = fixture(t, { paused: true })
  const submit = { ...goal, key: id() }
  const parentId = await act('task', submit)
  const edit = { id: parentId, key: id(), worker: lead.id, title: 'Review both outputs', requireCheck: false }
  await act('editTask', edit)
  await act('pause', { paused: false, expectedRevision: 0 })
  const [parent] = p.tasks
  assert.equal(parent.requireCheck, undefined)
  await assert.rejects(act('task', { ...goal, worker: builder.id, parent: parentId }), /lead/i)
  assert.throws(
    () => c.agent(p, lead, 'relay_delegate', { ...work, checkAfterDelegation: true }),
    /developer/,
  )
  const first = await delegate()
  const second = await delegate({ ...work, goal: 'Verify docs' })
  await finish(lead)
  const generation = parent.checkGeneration
  assert.ok(parent.requireCheck && generation)
  assert.deepEqual(parent.deps, [first, second])
  await finish(builder)
  await finish(builder)
  assert.equal(parent.status, 'waiting')
  assert.equal(parent.checkGeneration, generation)
  assert.equal(starts.length, 3)
  const next = fixture(t, { restored: store.load()[0] })
  next.c.pumpAll()
  assert.equal(await next.act('task', submit), parentId)
  assert.equal(await next.act('editTask', edit), parentId)
  await assert.rejects(next.act('task', { ...submit, checkAfterDelegation: false }), /cannot confirm/)
  await assert.rejects(next.act('editTask', { ...edit, key: id() }), /Check requirements changed/)
  const [saved] = next.store.load()[0].tasks
  assert.equal(saved.status, 'waiting')
  assert.equal(saved.checkGeneration, generation)
  assert.equal(saved.requireCheck, true)
  assert.equal(saved.checkRuns, undefined)
  assert.equal(saved.attempts.length, 1)
  assert.equal(next.starts.length, 0)
})

for (const base of [false, true]) {
  test(
    'last report during peer reply bind holds delivery until review' + (base ? ' despite prior check' : ''),
    async (t) => {
      const repo = checkout(t)
      const { c, p, act, finish, lead, builder, delegate, starts, approve, store } = fixture(t, { repo })
      const parentId = await act('task', { ...goal, requireCheck: base })
      const [parent] = p.tasks
      const initial = parent.checkGeneration
      if (base) {
        assert.equal(starts.length, 0)
        assert.equal(parent.status, 'waiting')
        await approve()
      }
      const child = await delegate()
      const ask = c.agent(p, lead, 'relay_send', { to: builder.name, kind: 'question', text: 'Which field?' })
      await flush()
      const reply = c.agent(p, builder, 'relay_send', {
        to: lead.name,
        kind: 'message',
        text: 'Use displayName.',
        replyTo: ask.message,
      })
      const answer = p.messages.find((m) => m.id === reply.message)
      const barrier = Promise.withResolvers()
      c.bind = () => barrier.promise
      await finish(lead)
      assert.equal(lead.run.delivery, answer.id)
      assert.equal(lead.run.turn, undefined)
      assert.deepEqual(parent.deps, [])
      builder.run.output = 'API report'
      await finish(builder)
      barrier.resolve()
      await until(() => !lead.run || lead.run.turn)
      assert.ok(!lead.run)
      assert.equal(parent.status, 'waiting')
      assert.deepEqual(parent.deps, [child])
      assert.ok(parent.requireCheck && parent.checkGeneration !== initial)
      assert.equal(parent.checkRuns?.length ?? 0, Number(base))
      assert.equal(parent.attempts.length, 1)
      assert.equal(starts.length, 2)
      assert.equal(p.usage.roots['task:' + parentId].total, 2)
      assert.equal(answer.state, 'sent')
      assert.equal(answer.attempt, undefined)
      const next = fixture(t, { restored: store.load()[0], repo })
      next.c.pumpAll()
      assert.equal(next.starts.length, 0)
      const run = await next.approve()
      const [resumed] = next.p.tasks
      const delivered = next.p.messages.find((m) => m.id === answer.id)
      assert.equal(delivered.state, 'received')
      assert.equal(delivered.attempt, resumed.attempts[1].id)
      assert.equal(resumed.checkRuns.length, Number(base) + 1)
      assert.ok(resumed.checkRuns.every((r) => r.revision === repo.revision))
      assert.equal(resumed.checkRuns.at(-1).id, run)
      const [input] = next.starts
      assert.match(input.input[0].text, /Use displayName/)
      assert.match(groupText(input.additionalContext, 'relayResults'), /API report/)
      await next.finish(next.lead)
      assert.equal(resumed.status, 'completed')
      assert.equal(next.starts.length, 1)
      assert.equal(next.p.usage.roots['task:' + parentId].total, 3)
    },
  )
}

test('editing a failed lead to link its child cannot bypass the first review gate on Resume', async (t) => {
  const { act, lead, builder, delegate, finish, p, starts } = fixture(t)
  const key = await act('task', goal)
  const child = await delegate()
  await finish(lead, 'failed')
  await finish(builder)
  const [parent] = p.tasks
  assert.deepEqual(parent.deps, [])
  await act('editTask', { id: key, title: goal.title, worker: lead.id, deps: [child], requireCheck: false })
  assert.ok(parent.requireCheck)
  await act('resume', { id: key })
  assert.equal(parent.status, 'waiting')
  assert.equal(starts.length, 2)
})

test('an idle checkout cannot approve a pending report, and manual follow-up renews the gate at the same HEAD', async (t) => {
  const repo = checkout(t)
  const { p, c, lead, builder, act, finish, delegate, starts, approve } = fixture(t, { repo })
  const task = await act('task', goal)
  const [parent] = p.tasks
  const first = await delegate()
  await finish(lead)
  await finish(builder)
  const initial = parent.checkGeneration
  const oldPreview = await act('checkPreview', { task })
  await approve()
  assert.deepEqual(parent.deps, [first])
  assert.equal(starts.length, 3)
  await act('pauseWorker', { worker: builder.id, paused: true, expectedRevision: 0 })
  const more = await act('task', { worker: builder.id, parent: task, title: 'Manual follow-up' })
  await finish(lead)
  assert.deepEqual(parent.deps, [first, more])
  assert.ok(parent.checkGeneration && parent.checkGeneration !== initial)
  assert.equal(parent.status, 'waiting')
  assert.ok(p.workers.every((w) => !w.run))
  const view = () => c.snapshot().projects[0]
  const alerts = () => view().issues.filter((i) => i.kind === 'check' && i.task === task)
  assert.ok(view().tasks[0].checkWaitingForReports)
  assert.equal(alerts().length, 0)
  await assert.rejects(act('checkPreview', { task }), /delegated results/)
  await assert.rejects(
    act('runCheck', { task, review: oldPreview.review, fingerprint: oldPreview.actions[0].fingerprint }),
    /out of date/,
  )
  assert.equal(parent.checkRuns.length, 1)
  await act('pauseWorker', { worker: builder.id, paused: false, expectedRevision: 1 })
  await finish(builder)
  assert.equal(parent.status, 'waiting')
  assert.equal(starts.length, 4)
  assert.equal(view().tasks[0].checkWaitingForReports, undefined)
  assert.equal(alerts().length, 1)
  await approve()
  assert.equal(parent.checkRuns.length, 2)
  assert.ok(parent.checkRuns.every((r) => r.revision === repo.revision))
  await finish(lead)
  assert.equal(parent.status, 'completed')
  assert.equal(starts.length, 5)
})

for (const type of ['editTask', 'reassign']) {
  test(
    type + ' preserves outstanding child reports when a successful question loses its original owner',
    async (t) => {
      const { c, p, lead, builder, act, finish, delegate, starts } = fixture(t)
      const parent = await act('task', goal)
      const child = await delegate()
      const ask = c.agent(p, lead, 'relay_send', { to: builder.name, kind: 'question', text: 'Which field?' })
      await flush()
      await finish(lead)
      const [task] = p.tasks
      assert.ok(task.peer)
      assert.deepEqual(task.deps, [])
      if (type === 'editTask') {
        // Park a reply in the original queue to test both retirement paths.
        await act('pauseWorker', { worker: lead.id, paused: true, expectedRevision: 0 })
        c.agent(p, builder, 'relay_send', {
          to: lead.name,
          kind: 'message',
          text: 'Use displayName.',
          replyTo: ask.message,
        })
        await finish(builder)
      }
      const move = { worker: builder.id, id: parent }
      if (type === 'editTask') {
        const edit = { ...move, title: goal.title, requireCheck: false }
        await assert.rejects(act(type, edit), /pending replies/)
        assert.equal(task.worker, lead.id)
        assert.ok(!p.messages[0].dismissed)
        const view = c.snapshot().projects[0]
        const reviewed = view.tasks.find((t) => t.id === parent)
        await act(type, {
          ...edit,
          expectedOwner: view.workers.find((w) => w.id === builder.id).missionVersion,
          expectedAssignmentVersion: reviewed.assignmentVersion,
          expectedReplyDismissal: reviewed.pendingReplyVersion,
        })
      } else await act(type, move)
      assert.deepEqual(task.deps, [child])
      assert.equal(task.worker, builder.id)
      assert.equal(task.peer, undefined)
      assert.ok(task.requireCheck && task.checkGeneration)
      assert.ok(p.messages[0].dismissed)
      if (type === 'reassign') await finish(builder)
      assert.equal(task.status, 'waiting')
      assert.equal(starts.length, 2)
      assert.equal(task.attempts.length, 1)
    },
  )
}

test('a failed asking turn retains planning authority until it successfully links reports', async (t) => {
  const { c, p, lead, builder, act, finish, delegate, starts } = fixture(t)
  const parent = await act('task', goal)
  const child = await delegate()
  const ask = c.agent(p, lead, 'relay_send', { to: builder.name, kind: 'question', text: 'Which field?' })
  await flush()
  await finish(lead, 'failed')
  c.agent(p, builder, 'relay_send', {
    to: lead.name,
    kind: 'message',
    text: 'Use displayName.',
    replyTo: ask.message,
  })
  await finish(builder)
  await act('resume', { id: parent })
  const [task] = p.tasks
  assert.deepEqual(task.deps, [])
  assert.equal(task.requireCheck, undefined)
  assert.ok(JSON.parse(starts.at(-1).additionalContext.relayActive.value).delegate)
  await finish(lead)
  assert.deepEqual(task.deps, [child])
  assert.equal(task.requireCheck, true)
  assert.equal(task.status, 'waiting')
  assert.equal(starts.length, 3)
})

test('a cancelled child releases the check for review, never the lead turn', async (t) => {
  const { p, c, lead, builder, act, delegate, finish, starts } = fixture(t)
  const parent = await act('task', goal)
  const child = await delegate()
  await finish(lead)
  const generation = p.tasks[0].checkGeneration
  await act('cancel', { id: child })
  await finish(builder, 'interrupted')
  const snapshot = c.snapshot().projects[0]
  assert.equal(snapshot.tasks[1].status, 'cancelled')
  assert.equal(snapshot.tasks[0].status, 'waiting')
  assert.equal(snapshot.tasks[0].checkGeneration, generation)
  assert.equal(snapshot.tasks[0].checkWaitingForReports, undefined)
  assert.equal(snapshot.issues.filter((i) => i.kind === 'check' && i.task === parent).length, 1)
  assert.equal(starts.length, 2)
})
