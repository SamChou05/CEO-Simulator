import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { devNull, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { launchQueue } from '../src/missions/firstTurns.mjs'
import { workSignals } from '../src/overview/waits.mjs'
import { CodexPool } from '../server/accounts/pool.mjs'
import { team } from '../server/turn-context.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { observe } from '../server/handoffs.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

async function until(condition, description) {
  const deadline = performance.now() + 15000
  while (!condition()) {
    if (performance.now() >= deadline) assert.fail('Timed out waiting for ' + description)
    await delay(10)
  }
}

// Only synthetic inputs belong to the worktree. Keep the database, fake home and
// execution trace outside it so a normal check leaves the checkout clean.
function fixture(t, { isolated = false, textClient } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'relay-check-coordinator-')))
  const cwd = join(dir, 'repo')
  mkdirSync(cwd)
  const file = join(dir, 'workspace.sqlite')
  const trace = join(dir, 'commands')
  const release = join(dir, 'release')
  const previous = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME }
  process.env.HOME = process.env.XDG_CONFIG_HOME = dir
  let c, p, store
  t.after(async () => {
    await c?.checks.close()
    store?.close()
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(dir, { recursive: true, force: true })
  })

  const git = (args, input) =>
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
      cwd,
      input,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull },
    }).trim()
  git(['init', '--quiet', '--template=', '-b', 'main'])
  const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'"
  const node = (code) => quote(process.execPath) + ' -e ' + quote(code) + ' >> ' + quote(trace)
  const actions = {
    pass: node('console.log("pass")'),
    fail: node('console.log("fail"); process.exitCode=7'),
    // Let the test stop or dirty a running check without racing a short sleep.
    hold: node(`
      const { existsSync } = require('node:fs')
      console.log('hold')
      setInterval(() => {
        if (existsSync(${JSON.stringify(release)})) process.exit(0)
      }, 20)
      setTimeout(() => process.exit(1), 20_000)
    `),
  }
  let head
  function checkout(revision) {
    git(['update-ref', 'refs/heads/main', revision])
    git(['read-tree', '--reset', '-u', revision])
    assert.equal(git(['status', '--porcelain']), '')
    head = revision
    return head
  }
  // Literal objects let us change HEAD independently of the approved command.
  function version(message, commands = actions, source) {
    const entry = (file, text) =>
      '100644 blob ' + git(['hash-object', '-w', '--stdin'], text) + '\t' + file + '\n'
    const files = entry('relay.json', JSON.stringify({ actions: commands }))
    const tree = git(['mktree'], files + (source ? entry('feature.js', source) : ''))
    const author = 'Fixture <fixture@example.invalid> 1700000000 +0000'
    const parent = head ? 'parent ' + head + '\n' : ''
    const commit =
      'tree ' + tree + '\n' + parent + 'author ' + author + '\ncommitter ' + author + '\n\n' + message + '\n'
    return checkout(git(['hash-object', '-w', '-t', 'commit', '--stdin'], commit))
  }
  const revision = version('initial')
  const initial = makeProject('Checks', cwd, 'main')
  initial.workers = ['A', 'B'].map((name) => ({ id: name, name, role: 'Developer', chat: [] }))
  if (isolated) {
    const target = join(dir, 'receiving checkout')
    const branch = 'codex/receiver'
    git(['worktree', 'add', '-q', '-b', branch, target])
    Object.assign(initial.workers[1], { cwd: target, branch })
  }
  const starts = []
  function connect(seed) {
    store = new Store(file)
    if (seed) store.save(seed)
    const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, args) => {
      if (method === 'thread/start' || method === 'thread/resume')
        return { thread: { id: args.threadId || id() } }
      if (method === 'turn/start') {
        starts.push(args)
        return { turn: { id: id() } }
      }
      assert.equal(method, 'thread/name/set')
      return {}
    }
    const transport = textClient
      ? new CodexPool([
          { id: 'default', name: 'Default', client },
          { id: 'text', name: 'Text', client: textClient },
        ])
      : client
    c = new Coordinator(store, transport)
    p = c.projects[0]
    client.emit('ready')
  }
  connect(initial)
  const act = (type, data) => c.action({ type, project: p.id, key: id(), ...data })
  const task = (key) => p.tasks.find((t) => t.id === key)
  const preview = (key) => act('checkPreview', { task: key })
  const request = (key, review, name = 'pass') => ({
    task: key,
    review: review.review,
    fingerprint: review.actions.find((a) => a.name === name).fingerprint,
  })
  const run = async (key, name) => act('runCheck', request(key, await preview(key), name))
  const commands = () =>
    existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n').filter(Boolean) : []
  function held(key) {
    assert.equal(task(key).requireCheck, true)
    assert.equal(task(key).status, 'waiting')
    assert.equal(task(key).attempts?.length ?? 0, 0)
    assert.ok(!p.workers.some((w) => w.run))
    assert.deepEqual(starts, [])
    assert.deepEqual(c.snapshot().projects[0].usage.roots, [])
  }
  async function checkEnded(key, expected) {
    const last = () => task(key).checkRuns?.at(-1)
    await until(() => last() && last().status !== 'running', 'check result')
    assert.equal(last().status, expected)
  }
  async function released(key, runId) {
    await checkEnded(key, 'passed')
    await until(() => task(key).attempts?.[0]?.turn, 'confirmed task turn')
    assert.equal(starts.length, 1)
    assert.equal(task(key).status, 'working')
    assert.equal(task(key).attempts[0].before.revision, task(key).checkRuns.at(-1).revision)
    assert.deepEqual(
      task(key).attempts.map((a) => a.checkRunId),
      [runId],
    )
    const { usage } = c.snapshot().projects[0]
    assert.deepEqual(
      usage.roots.map((r) => [r.root, r.turns, r.total]),
      [['task:' + key, 1, 1]],
    )
    assert.equal(
      usage.workers.reduce((n, w) => n + w.turns, 0),
      1,
    )
  }
  return {
    act,
    task,
    preview,
    request,
    run,
    held,
    released,
    checkEnded,
    commands,
    git,
    checkout,
    starts,
    version,
    actions,
    cwd,
    revision,
    assign: (worker = 'A') => act('task', { worker, title: 'Check the layout', requireCheck: true }),
    dirty: () => writeFileSync(join(cwd, 'untracked'), 'changed'),
    release: () => writeFileSync(release, 'done'),
    snapshot: () => c.snapshot().projects[0],
    finish(worker, status = 'completed') {
      const w = p.workers.find((w) => w.id === worker)
      return c.finish(p, w, { id: w.run.turn, status })
    },
    get project() {
      return p
    },
    async restart({ crash = false } = {}) {
      // Preserve the durable pre-crash image while still reaping the child.
      // A graceful shutdown alone would persist a cancellation instead.
      const interrupted = crash ? store.load()[0] : undefined
      await c.checks.close()
      store.close()
      connect(interrupted)
    },
  }
}

test('text assignments and checkout checks can run together without releasing the lock for Codex', async (t) => {
  const selection = { model: 'claude-sonnet-4-6', effort: 'medium' }
  const binding = {
    ...selection,
    cwd: '/private/text',
    threadId: null,
    status: 'signed-in',
    version: '2.1.169',
    retired: false,
    busy: false,
  }
  const textClient = Object.assign(new EventEmitter(), {
    provider: 'claude',
    online: true,
    signedIn: true,
    models: [{ id: selection.model, efforts: [selection.effort] }],
    claudeBinding: () => binding,
    async rpc(method) {
      if (method === 'thread/start') {
        binding.threadId = id()
        return { thread: { id: binding.threadId } }
      }
      assert.equal(method, 'turn/start')
      binding.busy = true
      return { turn: { id: id() } }
    },
  })
  const f = fixture(t, { textClient })
  const worker = await f.act('worker', {
    ...selection,
    name: 'Analyst',
    role: 'Explain',
    receiveDelegation: false,
    accountId: 'text',
  })
  const task = await f.assign()
  const other = await f.assign('B')
  await f.run(task, 'hold')
  await until(() => f.commands().length, 'running check')
  const queue = launchQueue(f.snapshot())
  assert.equal(queue.find((row) => row.id === worker).wait, '')
  assert.equal(queue.find((row) => row.id === 'B').wait, 'Checkout check running')
  const editor = await f.act('task', { worker: 'B', title: 'Edit the page', files: 'index.html' })
  assert.equal(f.task(editor).status, 'queued')
  const text = await f.act('task', { worker, title: 'Summarize the plan' })
  assert.equal(f.task(text).status, 'working')
  await until(() => f.task(text).attempts?.[0]?.turn, 'text assignment during reviewed check')
  const later = await f.act('task', { worker, title: 'Summarize the risks' })
  assert.equal(f.task(later).status, 'queued')
  const waits = workSignals([f.snapshot()], Date.now())
  assert.equal(
    waits.some((row) => row.worker === worker),
    false,
  )
  assert.ok(waits.some((row) => row.label === 'Check running'))
  assert.ok(waits.some((row) => row.panel.id === editor && row.label === 'Waiting for check'))
  await f.act('cancel', { id: editor, worker: 'B', queuedOnly: true })
  await assert.rejects(f.preview(other), /active turns and checks/)
  f.release()
  await until(() => f.task(task).attempts?.[0]?.turn, 'checked Codex assignment')
  assert.equal(f.task(task).attempts[0].concurrent, undefined)
  assert.equal(f.task(text).attempts[0].cwd, '')
  assert.equal(team(f.project, true).find((row) => row.id === worker).checkout, 'text only (no checkout)')
  await assert.rejects(f.preview(other), /active turns and checks/)
  await f.finish('A')
  assert.equal(f.task(text).status, 'working')
  await f.run(other, 'pass')
  await f.checkEnded(other, 'passed')
  await until(() => f.task(other).attempts?.[0]?.turn, 'second Codex assignment')
  assert.deepEqual(f.commands(), ['hold', 'pass'])
  assert.equal(f.starts.length, 2)
})

test('preview is read-only and duplicate approval releases exactly one task and charges one turn', async (t) => {
  const f = fixture(t)
  const task = await f.assign()
  const other = await f.assign('B')
  f.held(task)
  const before = structuredClone(f.project)
  const preview = await f.preview(task)
  assert.deepEqual(f.project, before)
  assert.deepEqual(
    [preview.worker, preview.cwd, preview.branch, preview.revision],
    ['A', f.cwd, 'main', f.revision],
  )
  assert.deepEqual(preview.warnings, [])
  const action = preview.actions.find((a) => a.name === 'pass')
  assert.equal(action.source, 'relay.json')
  assert.equal(action.steps[0].command, f.actions.pass)
  const request = { ...f.request(task, preview), key: id() }
  await assert.rejects(f.act('runCheck', { task, fingerprint: action.fingerprint }))
  await assert.rejects(f.act('runCheck', { ...request, task: other, key: id() }))
  assert.deepEqual(f.commands(), [])
  const [run, duplicate] = await Promise.all([f.act('runCheck', request), f.act('runCheck', request)])
  assert.ok(run)
  assert.equal(duplicate, run)
  assert.equal(f.task(task).checkRuns[0].status, 'running')
  await f.released(task, run)
  assert.equal(await f.act('runCheck', request), run)
  assert.deepEqual(
    f.task(task).checkRuns.map((r) => r.id),
    [run],
  )
  assert.deepEqual(f.commands(), ['pass'])
  assert.equal(f.task(other).status, 'waiting')
})

test('a shared commit never carries check approval to a reassigned task in another worktree', async (t) => {
  const f = fixture(t, { isolated: true })
  const key = await f.assign()
  const approval = f.request(key, await f.preview(key))
  const original = await f.act('runCheck', approval)
  await f.released(key, original)
  await f.finish('A', 'interrupted')

  const {
    tasks: [task],
    workers: [from, to],
  } = f.snapshot()
  const attempt = task.attempts.at(-1).id
  const selection = {
    worker: to.id,
    expectedOwner: to.missionVersion,
    expectedWorker: from.id,
    expectedAssignmentVersion: task.assignmentVersion,
  }
  const checkout = await f.act('readMoveCheckout', { ...selection, task: key, attempt })
  assert.equal(checkout.recorded.revision, f.revision)
  assert.equal(checkout.recordedInTarget, 'included')
  assert.equal(checkout.target.revision, f.revision)
  const moveNote = { attempt, remaining: 'Confirm the mobile toolbar layout.' }
  await f.act('reassign', {
    ...selection,
    id: key,
    expectedStatus: 'interrupted',
    expectedTurnId: null,
    moveNote,
  })
  await assert.rejects(f.act('runCheck', approval))
  const preview = await f.preview(key)
  assert.notEqual(preview.cwd, f.cwd)
  assert.equal(preview.cwd, to.cwd)
  assert.equal(f.task(key).status, 'waiting')
  assert.equal(f.task(key).moveNote.remaining, moveNote.remaining)
  assert.equal(f.starts.length, 1)
  assert.deepEqual(f.commands(), ['pass'])

  const next = await f.act('runCheck', f.request(key, preview))
  assert.notEqual(next, original)
  await f.checkEnded(key, 'passed')
  await until(() => f.task(key).attempts?.[1]?.turn, 'receiver turn')
  assert.deepEqual(f.commands(), ['pass', 'pass'])
  assert.equal(f.starts.length, 2)
  assert.equal(f.starts[1].cwd, to.cwd)
  assert.equal(f.starts[1].threadId, f.project.workers[1].codex)
  assert.equal(f.starts[1].input[0].text.split(moveNote.remaining).length, 2)
  assert.deepEqual(
    f.task(key).attempts.map((a) => [a.worker, a.checkRunId]),
    [
      ['A', original],
      ['B', next],
    ],
  )
  assert.deepEqual(f.task(key).attempts[1].moveNote, {
    ...moveNote,
    worker: to.id,
    atMove: { revision: 1, decisions: [] },
  })
  assert.equal(f.task(key).moveNote, undefined)
})

test('changed commands, old fingerprints and a clean new HEAD cannot authorize a check', async (t) => {
  const f = fixture(t)
  const key = await f.assign()
  const old = f.request(key, await f.preview(key))
  const changed = { ...f.actions, pass: f.actions.fail }
  f.version('changed action', changed)
  await assert.rejects(f.act('runCheck', old))
  const updated = f.request(key, await f.preview(key))
  assert.notEqual(updated.fingerprint, old.fingerprint)
  await assert.rejects(f.act('runCheck', { ...updated, fingerprint: old.fingerprint }))
  const current = await f.preview(key)
  assert.notEqual(f.version('same tree', changed), current.revision)
  await assert.rejects(f.act('runCheck', f.request(key, current)))
  const pending = f.request(key, await f.preview(key))
  await f.restart()
  await assert.rejects(f.act('runCheck', pending))
  f.held(key)
  assert.equal(f.task(key).checkRuns?.length ?? 0, 0)
  assert.deepEqual(f.commands(), [])
})

test('independent reviews competing for one checkout admit one command and cancellation releases no task', async (t) => {
  const f = fixture(t)
  const keys = [await f.assign(), await f.assign('B')]
  const requests = await Promise.all(keys.map(async (key) => f.request(key, await f.preview(key), 'hold')))
  const results = await Promise.allSettled(requests.map((r) => f.act('runCheck', r)))
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  const winner = results.findIndex((r) => r.status === 'fulfilled')
  const task = keys[winner],
    run = results[winner].value
  await until(() => f.commands().length, 'running command')
  await assert.rejects(f.act('stopCheck', { task, run: id() }))
  await f.act('stopCheck', { task, run })
  await f.checkEnded(task, 'cancelled')
  assert.deepEqual(f.commands(), ['hold'])
  assert.equal(f.task(keys[1 - winner]).checkRuns?.length ?? 0, 0)
  for (const key of keys) f.held(key)
})

test('failure holds the task until a fresh approved run succeeds', async (t) => {
  const f = fixture(t)
  const key = await f.assign()
  const failed = await f.run(key, 'fail')
  await f.checkEnded(key, 'failed')
  f.held(key)
  const passed = await f.run(key, 'pass')
  assert.notEqual(passed, failed)
  await f.released(key, passed)
  assert.deepEqual(
    f.task(key).checkRuns.map((r) => r.status),
    ['failed', 'passed'],
  )
  assert.deepEqual(f.commands(), ['fail', 'pass'])
})

test('restart interrupts a pending check and replaying its request does not run it again', async (t) => {
  const f = fixture(t)
  const key = await f.assign()
  const request = { ...f.request(key, await f.preview(key), 'hold'), key: id() }
  const run = await f.act('runCheck', request)
  await until(() => f.commands().length, 'running command')
  await f.restart({ crash: true })
  assert.equal(f.task(key).checkRuns.at(-1).status, 'interrupted')
  assert.equal(await f.act('runCheck', request), run)
  assert.equal(f.task(key).checkRuns.length, 1)
  f.held(key)
  assert.deepEqual(f.commands(), ['hold'])
})

for (const change of ['dirty checkout', 'new HEAD']) {
  test('a ' + change + ' after paused success prevents dispatch and survives restart', async (t) => {
    const f = fixture(t)
    await f.act('pause', { paused: true })
    const key = await f.assign()
    await f.run(key, 'pass')
    await f.checkEnded(key, 'passed')
    assert.ok(!f.task(key).checkReason)
    assert.equal(f.task(key).attempts?.length ?? 0, 0)
    if (change === 'dirty checkout') f.dirty()
    else assert.notEqual(f.version('new HEAD'), f.revision)
    await f.act('pause', { paused: false })
    await until(() => f.task(key).checkReason && !f.project.workers[0].run, 'checkout revalidation')
    f.held(key)
    await f.restart()
    assert.ok(!f.project.paused)
    f.held(key)
    assert.deepEqual(f.commands(), ['pass'])
  })
}

test('a checkout dirtied during the command leaves durable stale evidence', async (t) => {
  const f = fixture(t)
  const key = await f.assign()
  await f.run(key, 'hold')
  await until(() => f.commands().length, 'running command')
  f.dirty()
  f.release()
  await f.checkEnded(key, 'stale')
  f.held(key)
  await f.restart()
  f.held(key)
  assert.equal(f.task(key).checkRuns.at(-1).status, 'stale')
  assert.deepEqual(f.commands(), ['hold'])
})

test('code and check evidence must match the receiving checkout together across restart', async (t) => {
  const f = fixture(t)
  const producer = await f.act('task', { worker: 'A', title: 'Implement feature' })
  await until(() => f.task(producer).attempts?.[0]?.turn, 'producer turn')
  const task = await f.act('task', {
    worker: 'B',
    title: 'Verify feature',
    deps: [producer],
    codeDeps: [producer],
    requireCheck: true,
  })
  function noConsumerTurn() {
    assert.equal(f.task(task).status, 'waiting')
    assert.equal(f.task(task).attempts?.length ?? 0, 0)
    assert.equal(f.starts.length, 1)
    assert.equal(f.project.usage.roots['task:' + task], undefined)
  }

  // The producer really changes a tracked tree, with Relay observing both ends.
  const revision = f.version('implementation', f.actions, 'export const ready = true')
  await f.finish('A')
  assert.equal(f.task(producer).status, 'completed')
  assert.equal(f.task(producer).attempts[0].after.revision, revision)
  await f.act('recheck', { task })
  noConsumerTurn()

  // Even a passing check cannot substitute for the missing producer commit.
  f.checkout(f.revision)
  const old = await f.run(task, 'pass')
  await f.checkEnded(task, 'passed')
  await until(() => f.task(task).waitReason, 'missing code hold')
  noConsumerTurn()
  await f.restart()
  noConsumerTurn()

  // Bringing in the commit invalidates the check of the old tree.
  f.checkout(revision)
  await f.act('recheck', { task })
  await until(() => f.task(task).checkReason && !f.project.workers[1].run, 'stale check hold')
  assert.ok(!f.task(task).waitReason)
  noConsumerTurn()

  await f.act('pause', { paused: true })
  const run = await f.run(task, 'pass')
  assert.notEqual(run, old)
  await f.checkEnded(task, 'passed')
  await f.restart()
  assert.equal(f.starts.length, 1)
  const resume = { key: id(), paused: false }
  await Promise.all([f.act('pause', resume), f.act('pause', resume)])
  await until(() => f.task(task).attempts?.[0]?.turn, 'verified consumer turn')
  const [attempt] = f.task(task).attempts
  assert.equal(attempt.before.revision, revision)
  assert.deepEqual(attempt.verified, [{ task: producer, revision }])
  assert.equal(attempt.checkRunId, run)
  assert.equal(f.starts[1].clientUserMessageId, attempt.id)
  await f.finish('B')
  await f.restart()
  assert.equal(f.task(task).status, 'completed')
  assert.equal(f.task(task).attempts.length, 1)
  assert.equal(f.starts.length, 2)
  assert.equal(f.project.usage.roots['task:' + task].total, 1)
  assert.deepEqual(f.commands(), ['pass', 'pass'])
})

async function reviewedCommit(f, requireCheck = true) {
  const key = await f.act('task', { worker: 'A', title: 'Verify checkout', requireCheck })
  if (requireCheck) await f.released(key, await f.run(key, 'pass'))
  else await until(() => f.task(key).attempts?.[0]?.turn, 'first turn')
  const revision = f.version('interrupted changes', f.actions, 'new code')
  await f.finish('A', 'interrupted')
  const {
    tasks: [task],
    workers: [from, to],
  } = f.snapshot()
  const attempt = task.attempts.at(-1).id
  const selection = {
    worker: to.id,
    expectedOwner: to.missionVersion,
    expectedWorker: from.id,
    expectedAssignmentVersion: task.assignmentVersion,
  }
  const read = () => f.act('readMoveCheckout', { ...selection, task: key, attempt })
  const review = await read()
  assert.equal(review.recordedInTarget, 'missing')
  assert.equal(review.requirements.length, 1)
  const [choice] = review.requirements
  assert.equal(choice.revision, revision)
  assert.equal(choice.base, f.revision)
  assert.deepEqual(choice.files, ['feature.js'])
  const moveCommit = { attempt, revision, binding: choice.binding }
  const move = {
    ...selection,
    key: id(),
    id: key,
    expectedStatus: task.status,
    expectedTurnId: null,
    moveCommit,
  }
  const recheck = () =>
    f.act('recheck', {
      task: key,
      expectedAssignmentVersion: f.snapshot().tasks[0].assignmentVersion,
      expectedOwner: f.snapshot().workers[1].missionVersion,
    })
  const target = (...args) => f.git(['-C', to.cwd, ...args])
  return { key, revision, move, recheck, target, read }
}

test('an opted-in reassignment needs the reviewed commit and a fresh receiver check across restart', async (t) => {
  const f = fixture(t, { isolated: true })
  const { key, revision, move, recheck, target } = await reviewedCommit(f)
  await f.act('reassign', move)
  assert.equal(f.task(key).status, 'waiting')
  assert.equal(f.task(key).moveCommit.revision, revision)
  assert.equal(target('rev-parse', 'HEAD'), f.revision)
  await f.run(key, 'pass')
  await f.checkEnded(key, 'passed')
  await until(() => f.task(key).waitReason && !f.project.workers[1].run, 'missing revision')
  assert.match(f.task(key).waitReason, /needs commit/)
  assert.equal(f.starts.length, 1)
  await f.restart()
  assert.equal(await f.act('reassign', move), key)
  assert.equal(f.task(key).moveCommit.revision, revision)
  await assert.rejects(
    f.act('recheck', { task: key, expectedAssignmentVersion: move.expectedAssignmentVersion }),
    /changed/,
  )
  assert.equal(target('rev-parse', 'HEAD'), f.revision)
  target('merge', '--ff-only', revision)
  await recheck()
  await until(() => f.task(key).checkReason && !f.project.workers[1].run, 'stale passing check')
  assert.equal(f.starts.length, 1)
  const checked = await f.run(key, 'pass')
  await until(() => f.task(key).attempts?.[1]?.turn, 'verified continuation')
  const attempt = f.task(key).attempts[1]
  assert.equal(attempt.worker, 'B')
  assert.equal(attempt.checkRunId, checked)
  assert.equal(attempt.moveCommit.revision, revision)
  assert.equal(attempt.before.revision, revision)
  assert.equal(f.task(key).moveCommit, undefined)
  assert.equal(f.starts.length, 2)
  assert.equal(f.starts[1].cwd, f.project.workers[1].cwd)
  assert.deepEqual(f.commands(), ['pass', 'pass', 'pass'])
  await f.act('reassign', move)
  assert.equal(f.starts.length, 2)
  assert.equal(target('status', '--porcelain'), '')
  await f.finish('B')
  await f.restart()
  assert.equal(f.task(key).status, 'completed')
  assert.equal(f.task(key).attempts[1].moveCommit.revision, revision)
  assert.equal(f.starts.length, 2)
})

test('only an unchanged comparison can pin a missing commit and superseded files keep the task waiting', async (t) => {
  const f = fixture(t, { isolated: true })
  const { key, revision, move, recheck, target, read } = await reviewedCommit(f, false)
  const choice = move.moveCommit
  for (const patch of [
    { attempt: 'other' },
    { revision: f.revision },
    { binding: 'stale' },
    { cwd: '/elsewhere' },
  ]) {
    await assert.rejects(f.act('reassign', { ...move, moveCommit: { ...choice, ...patch } }))
  }
  const later = f.version('more changes', f.actions, 'changed again')
  await assert.rejects(f.act('reassign', move), /changed/)
  assert.equal(f.task(key).worker, 'A')
  const updated = await read()
  assert.deepEqual(
    updated.requirements.map((x) => x.revision),
    [revision, later],
  )
  move.moveCommit = { ...choice, binding: updated.requirements[0].binding }
  target('switch', '-q', '-c', 'codex/other')
  await assert.rejects(f.act('reassign', move), /changed/)
  target('switch', '-q', 'codex/receiver')
  await f.act('reassign', move)
  await assert.rejects(f.act('reassign', { id: key, worker: 'A' }), /commit/)
  assert.equal(f.task(key).status, 'waiting')
  target('merge', '--ff-only', later)
  await recheck()
  await until(() => f.task(key).waitReason && !f.project.workers[1].run, 'superseded file')
  assert.match(f.task(key).waitReason, /feature.js differs/)
  assert.equal(f.starts.length, 1)
  assert.equal(target('rev-parse', 'HEAD'), later)
  await assert.rejects(
    f.act('editTask', { id: key, title: 'change', worker: 'B', removeMoveCommit: true }),
    /review/i,
  )
  await f.act('editTask', {
    id: key,
    title: 'change',
    worker: 'B',
    expectedAssignmentVersion: f.snapshot().tasks[0].assignmentVersion,
    removeMoveCommit: true,
  })
  await until(() => f.task(key).attempts?.[1]?.turn, 'explicit waiver')
  assert.equal(f.task(key).moveCommit, undefined)
})

test('a replacement worktree with the same path, branch and commit cannot satisfy a reviewed move', async (t) => {
  const f = fixture(t, { isolated: true })
  const { key, revision, move, recheck, target } = await reviewedCommit(f, false)
  await f.act('reassign', move)
  const cwd = f.project.workers[1].cwd
  target('merge', '--ff-only', revision)
  target('switch', '-q', '-c', 'codex/saved')
  f.git(['worktree', 'move', cwd, cwd + '-saved'])
  f.git(['worktree', 'add', '-q', cwd, 'codex/receiver'])
  assert.equal(target('rev-parse', 'HEAD'), revision)
  await recheck()
  await until(() => f.task(key).waitReason && !f.project.workers[1].run, 'replacement checkout rejected')
  assert.match(f.task(key).waitReason, /reviewed destination/)
  assert.equal(f.starts.length, 1)
  assert.equal(f.task(key).status, 'waiting')
})

test('a reviewed move distinguishes a literal (detached) branch from detached HEAD at the same commit', async (t) => {
  const f = fixture(t, { isolated: true })
  const receiver = f.project.workers[1]
  const branch = '(detached)'
  f.git(['-C', receiver.cwd, 'branch', '-m', branch])
  receiver.branch = branch
  const { key, revision, move, recheck, target } = await reviewedCommit(f, false)
  await f.act('reassign', move)
  target('merge', '--ff-only', revision)
  const inspect = async () => {
    const review = await f.act('reviewIntegration', { view: 'requirements', task: key })
    return review.targets[0].items[0].status
  }

  target('switch', '-q', '--detach', revision)
  assert.equal((await observe(receiver.cwd)).branch, revision.slice(0, 8))
  assert.equal(await inspect(), 'unverifiable')
  await recheck()
  await until(() => f.task(key).waitReason && !receiver.run, 'detached HEAD hold')
  assert.equal(f.starts.length, 1)
  assert.equal(f.task(key).moveCommit.branch, branch)

  target('switch', '-q', branch)
  assert.equal(target('symbolic-ref', 'HEAD'), 'refs/heads/(detached)')
  const local = join(receiver.cwd, 'unsaved.txt')
  writeFileSync(local, 'draft')
  await recheck()
  await until(() => f.task(key).waitReason && !receiver.run, 'dirty worktree hold')
  assert.match(f.task(key).waitReason, /uncommitted changes/)
  assert.equal(f.starts.length, 1)
  rmSync(local)
  assert.equal(await inspect(), 'present')
  await recheck()
  await until(() => receiver.run?.turn || f.task(key).waitReason, 'verified branch recheck')
  assert.equal(f.starts.length, 2, f.task(key).waitReason)
  await f.finish('B')
  const attempt = f.task(key).attempts[1]
  assert.equal(attempt.moveCommit.branch, branch)
  assert.deepEqual(attempt.before, { branch, revision, dirty: false })
  assert.deepEqual(attempt.after, attempt.before)
})
