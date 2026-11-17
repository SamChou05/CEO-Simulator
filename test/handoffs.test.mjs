import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { verifyHandoff } from '../server/handoffs.mjs'
import { id, Store } from '../server/store.mjs'

const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  }).trim()
const commit = (cwd, file, content) => {
  writeFileSync(join(cwd, file), content)
  git(cwd, 'add', '--', file)
  git(cwd, 'commit', '-qm', file)
  return git(cwd, 'rev-parse', 'HEAD')
}
async function until(check) {
  for (let i = 0; i < 500; i++) {
    if (check()) return
    await wait(10)
  }
  assert.fail('Timed out waiting for ' + check)
}

// Real Git observations and a real SQLite restart. No external threads,
// providers, credentials or user repositories are used.
async function workspace(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-handoffs-')))
  const cwd = join(root, 'repo')
  git(root, 'init', '-q', '-b', 'main', cwd)
  git(cwd, 'config', 'user.name', 'Fixture')
  git(cwd, 'config', 'user.email', 'fixture@example.invalid')
  const base = commit(cwd, 'README', 'base')
  let db, c, client, p
  const calls = []
  const restart = () => {
    db?.close()
    db = new Store(join(root, 'workspace.sqlite'))
    client = new EventEmitter()
    client.online = client.signedIn = true
    client.rpc = async (method, params) => {
      calls.push({ method, params })
      if (method === 'thread/start' || method === 'thread/resume')
        return { thread: { id: params.threadId || id() } }
      if (method === 'turn/start') return { turn: { id: id() } }
      return {}
    }
    c = new Coordinator(db, client, undefined, { worktreeRoot: join(root, 'worktrees') })
    p = c.projects.find((x) => x.cwd === cwd)
    client.emit('ready')
  }
  restart()
  t.after(() => {
    db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const project = await c.action({ type: 'open', key: id(), cwd })
  p = c.projects.find((x) => x.id === project)
  const action = (type, args = {}) => c.action({ type, project, key: id(), ...args })
  const worker = (key) => p.workers.find((w) => w.id === key)
  const task = (key) => p.tasks.find((v) => v.id === key)
  const add = (name, isolated = false) => action('worker', { name, role: name, isolated })
  const assign = (worker, title, args = {}) => action('task', { worker, title, ...args })
  const finish = async (key, status = 'completed') => {
    const w = worker(key)
    assert.ok(w.run?.turn)
    await c.finish(p, w, { id: w.run.turn, status, error: { message: 'Fixture failure' } })
  }
  const started = (key) => until(() => worker(key).run?.turn)
  const deferred = (key) => until(() => task(key).status === 'waiting' && task(key).waitReason)
  const starts = () => calls.filter((x) => x.method === 'turn/start').map((x) => x.params)
  return {
    cwd,
    base,
    action,
    worker,
    task,
    add,
    assign,
    finish,
    started,
    deferred,
    starts,
    restart,
    get p() {
      return p
    },
    get client() {
      return client
    },
    get coordinator() {
      return c
    },
  }
}

test('review releases the result immediately, while QA needs the exact code across a restart', async (t) => {
  const f = await workspace(t)
  const { add, assign, worker, task, started, deferred, action, finish, cwd, base, starts } = f
  const backend = await add('Backend', true),
    frontend = await add('Frontend', true),
    qa = await add('QA')
  const api = await assign(backend, 'Ship the API', { review: true })
  const contract = await assign(frontend, 'Use the contract', { deps: [api] })
  const testId = await assign(qa, 'Test integrated API', { deps: [api], codeDeps: [api] })
  await started(backend)
  const turn = worker(backend).run.turn
  const revision = commit(worker(backend).cwd, 'api.js', 'export const answer=42')
  await finish(backend)
  assert.equal(task(api).status, 'blocked')
  assert.equal(task(contract).status, 'waiting')
  assert.equal(task(testId).status, 'waiting')
  assert.equal(starts().length, 1)
  await action('resolve', { id: f.p.issues[0].id, answer: 'Accept result' })
  await started(frontend)
  await deferred(testId)
  assert.match(task(testId).waitReason, new RegExp(revision.slice(0, 12)))
  assert.equal(starts().length, 2)
  assert.equal(git(cwd, 'rev-parse', 'HEAD'), base)
  await finish(frontend)
  f.restart()
  const evidence = task(api).attempts[0]
  assert.equal(evidence.turn, turn)
  assert.equal(evidence.id, starts()[0].clientUserMessageId)
  assert.equal(evidence.cwd, worker(backend).cwd)
  assert.equal(evidence.worker, backend)
  assert.equal(evidence.shared, false)
  assert.equal(evidence.before.revision, base)
  assert.equal(evidence.after.revision, revision)
  assert.equal(evidence.after.branch, worker(backend).branch)
  assert.equal(evidence.after.dirty, false)
  assert.equal(evidence.status, 'completed')
  assert.equal(task(testId).status, 'waiting')
  // Reuse one read key across both directions and changing checkout states.
  // The reader must neither satisfy the gate nor cache the first observation.
  const key = id()
  const inspect = () => action('reviewIntegration', { key, task: testId, view: 'requirements' })
  const before = JSON.stringify(f.p)
  const missing = await inspect()
  assert.equal(missing.targets[0].items[0].status, 'missing')
  assert.equal(missing.targets[0].items[0].revision, revision)
  const destinations = await action('reviewIntegration', { key, task: api, view: 'targets' })
  assert.deepEqual(destinations.targets[0].dependents, [testId])
  assert.deepEqual(destinations.targets[0].workers, [qa])
  assert.equal(destinations.targets[0].items[0].status, 'missing')
  assert.equal(JSON.stringify(f.p), before)
  // Only the fixture developer integrates the code.
  git(cwd, 'merge', '--ff-only', '--quiet', revision)
  writeFileSync(join(cwd, 'local-only'), 'untracked')
  assert.equal((await inspect()).targets[0].items[0].status, 'dirty')
  await action('recheck', { task: testId })
  await deferred(testId)
  assert.match(task(testId).waitReason, /uncommitted/)
  assert.equal(starts().length, 2)
  const target = commit(cwd, 'local-only', 'unrelated')
  assert.equal((await inspect()).targets[0].items[0].status, 'present')
  assert.equal(task(testId).status, 'waiting')
  assert.equal(starts().length, 2)
  const retry = { key: id(), task: testId }
  await Promise.all([action('recheck', retry), action('recheck', retry), action('recheck', { task: testId })])
  await started(qa)
  await action('recheck', retry)
  assert.equal(starts().length, 3)
  assert.match(JSON.stringify(starts()[2].additionalContext), new RegExp(revision))
  assert.equal(task(testId).attempts.length, 1)
  const tested = task(testId).attempts[0]
  assert.equal(tested.before.revision, target)
  assert.deepEqual(tested.verified, [{ task: api, revision }])
  assert.equal(tested.before.dirty, false)
  assert.ok(tested.shared)
  const packet = {
    method: 'turn/completed',
    params: { threadId: worker(qa).codex, turn: { id: tested.turn, status: 'completed' } },
  }
  f.client.emit('event', packet)
  f.client.emit('event', packet)
  await until(() => task(testId).status === 'completed')
  assert.equal(tested.after.revision, target)
  assert.equal(tested.status, 'completed')
  assert.ok(tested.endedAt >= tested.startedAt)
  f.restart()
  assert.equal(starts().length, 3)
  assert.equal(task(testId).attempts[0].after.revision, target)
})

test('concurrent turns mark shared evidence uncertain and result-only work still dispatches', async (t) => {
  const { add, assign, worker, task, started, deferred, action, finish, cwd, starts } = await workspace(t)
  const a = await add('A'),
    b = await add('B'),
    qa = await add('QA')
  const first = await assign(a, 'Implementation')
  const other = await assign(b, 'Other edits')
  await Promise.all([started(a), started(b)])
  commit(cwd, 'change', 'one')
  await finish(a)
  await finish(b)
  assert.equal(task(first).attempts[0].concurrent, true)
  assert.equal(task(other).attempts[0].concurrent, true)
  const args = { worker: qa, title: 'Inspect implementation', deps: [first] }
  const blocked = await action('task', { ...args, codeDeps: [first] })
  await deferred(blocked)
  assert.match(task(blocked).waitReason, /alongside/)
  assert.equal(starts().length, 2)
  await action('editTask', { ...args, id: blocked, codeDeps: [] })
  await started(qa)
  assert.equal(worker(qa).run.task, blocked)
  assert.equal(task(blocked).waitReason, undefined)
  await finish(qa)
})

test('dirty, empty, missing and reverted producer revisions cannot release a code dependency', async (t) => {
  const { add, assign, task, started, deferred, action, finish, cwd, starts } = await workspace(t)
  const a = await add('A'),
    qa = await add('QA')
  for (const [what, reason] of [
    ['unchanged', /new commit/],
    ['legacy', /no completed turn evidence/],
    ['empty', /no file changes/],
    ['reverted', /differs/],
    ['dirty', /uncommitted/],
  ]) {
    const first = await assign(a, what)
    await started(a)
    if (what === 'empty') git(cwd, 'commit', '--allow-empty', '-qm', 'empty')
    if (what === 'dirty') writeFileSync(join(cwd, 'dirty'), 'untracked')
    if (what === 'reverted') commit(cwd, 'implementation', 'feature')
    await finish(a)
    if (what === 'reverted') git(cwd, 'revert', '--no-edit', 'HEAD')
    if (what === 'legacy') delete task(first).attempts
    const work = await assign(qa, 'Verify ' + what, { deps: [first], codeDeps: [first] })
    await deferred(work)
    assert.match(task(work).waitReason, reason)
    await action('cancel', { id: work })
  }
  assert.equal(starts().length, 5)
  await assert.rejects(assign(qa, 'Unknown dependency', { codeDeps: ['missing'] }), /task dependency/)
})

test('a change during thread binding invalidates the checkout check before turn/start', async (t) => {
  const f = await workspace(t)
  const { add, assign, started, deferred, finish, cwd, task, starts } = f
  const a = await add('Implementation'),
    qa = await add('Test')
  const first = await assign(a, 'Change')
  await started(a)
  commit(cwd, 'code', 'new')
  await finish(a)
  const rpc = f.client.rpc
  f.client.rpc = async (method, params) => {
    if (method === 'thread/start') commit(cwd, 'extra', 'changed during bind')
    return rpc(method, params)
  }
  const work = await assign(qa, 'Verify', { deps: [first], codeDeps: [first] })
  await deferred(work)
  assert.match(task(work).waitReason, /changed during verification/)
  assert.equal(starts().length, 1)
})

test('failed and interrupted turns retain distinct IDs and trustworthy observations across restart', async (t) => {
  const { add, assign, task, worker, started, action, finish, cwd, starts, restart, base } =
    await workspace(t)
  const w = await add('Coder')
  const work = await assign(w, 'Build')
  await started(w)
  const turn = worker(w).run.turn
  writeFileSync(join(cwd, 'pending'), 'progress')
  await finish(w, 'failed')
  assert.equal(task(work).attempts[0].after.dirty, true)
  await action('resume', { id: work })
  await started(w)
  const active = worker(w).run.turn
  restart()
  const [failed, interrupted] = task(work).attempts
  assert.equal(failed.turn, turn)
  assert.equal(failed.before.revision, base)
  assert.equal(failed.status, 'failed')
  assert.match(failed.reason, /Fixture failure/)
  assert.equal(interrupted.turn, active)
  assert.notEqual(failed.id, interrupted.id)
  assert.equal(interrupted.status, 'interrupted')
  assert.equal(interrupted.before.dirty, true)
  assert.match(interrupted.after.error, /No final/)
  assert.equal(starts().length, 2)
})

test('queue-next and guarded steering do not affect a later turn from a stale control', async (t) => {
  const { add, assign, task, worker, started, action, finish, starts } = await workspace(t)
  const w = await add('Coder')
  await assign(w, 'First')
  await started(w)
  const expectedTurnId = worker(w).run.turn
  const later = await assign(w, 'Later')
  const next = await assign(w, 'Next', { next: true })
  await action('chat', { worker: w, text: 'Clarify', expectedTurnId })
  await finish(w)
  await started(w)
  assert.equal(worker(w).run.task, next)
  await assert.rejects(action('chat', { worker: w, text: 'Too late', expectedTurnId }), /turn changed/)
  await assert.rejects(action('cancel', { worker: w, id: next, queuedOnly: true }), /left the queue/)
  await action('cancel', { worker: w, id: later, queuedOnly: true })
  assert.equal(task(later).status, 'cancelled')
  await finish(w)
  assert.equal(starts().length, 2)
})

test('a lead can require the producer commit via a typed, idempotent Relay tool call', async (t) => {
  const f = await workspace(t)
  const { add, assign, task, worker, started, deferred, action, finish, cwd, starts } = f
  const api = await add('API', true)
  const qa = await add('QA')
  const lead = await action('worker', { name: 'Lead', role: 'Coordinator', lead: true })
  const parent = await assign(lead, 'Build and test')
  await started(lead)
  const leadWorker = worker(lead)
  assert.match(JSON.stringify(starts()[0].additionalContext), /requireCode/)
  const tool = (args, callId = id()) => {
    let reply
    f.client.answer = (_, out) => {
      reply = out
    }
    f.client.emit('request', {
      id: id(),
      method: 'item/tool/call',
      params: {
        threadId: leadWorker.codex,
        turnId: leadWorker.run.turn,
        tool: 'relay_delegate',
        callId,
        arguments: { context: 'Demo', expected: 'Report', ...args },
      },
    })
    return reply
  }
  const producer = JSON.parse(tool({ to: 'API', goal: 'Implement contract' }).contentItems[0].text).task
  const request = { to: 'QA', goal: 'Exercise endpoints', requireCode: true }
  assert.equal(tool(request).success, false)
  assert.equal(tool({ ...request, after: producer, requireCode: 'true' }).success, false)
  const key = id()
  const params = { ...request, after: producer }
  const result = tool(params, key)
  assert.equal(result.success, true)
  assert.deepEqual(result, tool(params, key))
  const child = JSON.parse(result.contentItems[0].text).task
  assert.deepEqual(task(child).codeDeps, [producer])
  assert.equal(f.p.tasks.length, 3)
  await finish(lead)
  await started(api)
  const revision = commit(worker(api).cwd, 'implementation', 'v1')
  await finish(api)
  await deferred(child)
  assert.equal(task(parent).status, 'waiting')
  assert.equal(starts().length, 2)
  git(cwd, 'merge', '--ff-only', '--quiet', revision)
  await action('recheck', { task: child })
  await started(qa)
  await finish(qa)
  await started(lead)
  await finish(lead)
  assert.equal(task(parent).status, 'completed')
  assert.equal(starts().length, 4)
})

test('skip-worktree and assume-unchanged cannot conceal absent or modified prerequisite files', async (t) => {
  const { add, assign, started, deferred, finish, cwd, task, action, starts } = await workspace(t)
  const a = await add('Implementation'),
    qa = await add('Test')
  const first = await assign(a, 'Add dependency')
  await started(a)
  commit(cwd, 'api.js', 'implementation')
  await finish(a)
  git(cwd, 'update-index', '--skip-worktree', 'api.js')
  rmSync(join(cwd, 'api.js'))
  assert.equal(git(cwd, 'status', '--porcelain'), '')
  const work = await assign(qa, 'Verify', { deps: [first], codeDeps: [first] })
  await deferred(work)
  assert.match(task(work).waitReason, /Git skips checking api.js/)
  git(cwd, 'update-index', '--no-skip-worktree', 'api.js')
  git(cwd, 'restore', 'api.js')
  git(cwd, 'update-index', '--assume-unchanged', 'api.js')
  writeFileSync(join(cwd, 'api.js'), 'modified locally')
  assert.equal(git(cwd, 'status', '--porcelain'), '')
  await action('recheck', { task: work })
  await deferred(work)
  assert.match(task(work).waitReason, /Git skips checking api.js/)
  assert.equal(starts().length, 1)
})

test('a review revision cannot hide the loss of a file added during the earlier attempt', async (t) => {
  const f = await workspace(t)
  const { add, assign, started, deferred, finish, cwd, task, action } = f
  const a = await add('Implementation'),
    qa = await add('Test')
  const first = await assign(a, 'Implement', { review: true })
  await started(a)
  const feature = commit(cwd, 'api.js', 'implementation')
  await finish(a)
  await action('resolve', { id: f.p.issues[0].id, revise: true, answer: 'Add tests' })
  await started(a)
  commit(cwd, 'check.js', 'checks')
  await finish(a)
  await action('resolve', { id: f.p.issues[0].id, answer: 'Accept result' })
  git(cwd, 'revert', '--no-edit', feature)
  const work = await assign(qa, 'Verify', { deps: [first], codeDeps: [first] })
  await deferred(work)
  assert.match(task(work).waitReason, /api.js differs/)
})

async function readyIntegration(t, { original, incoming = 'export const answer = 42\n' } = {}) {
  const f = await workspace(t)
  const { add, assign, worker, task, started, deferred, action, finish, cwd } = f
  if (original) commit(cwd, 'api.js', original)
  const base = commit(
    cwd,
    'relay.json',
    JSON.stringify({ actions: { verify: 'git ls-files --error-unmatch api.js' } }),
  )
  const builder = await add('Builder', true)
  const qa = await add('QA')
  const producer = await assign(builder, 'Write API')
  const receiver = await assign(qa, 'Use API', { deps: [producer], codeDeps: [producer] })
  await started(builder)
  const source = worker(builder).cwd
  const revision = commit(source, 'api.js', incoming)
  await finish(builder)
  await deferred(receiver)
  const request = {
    task: receiver,
    producer,
    attempt: task(producer).attempts.at(-1).id,
    sourceRevision: revision,
    branch: 'main',
    revision: base,
  }
  const preview = (change) => action('previewIntegration', { ...request, ...change })
  const apply = ({ review }, change) => action('integrateCommit', { task: receiver, review, ...change })
  return { ...f, source, revision, receiver, base, preview, apply, qa }
}

test('approve a recorded fast-forward once, then require a new check of that revision across restart', async (t) => {
  const {
    preview,
    apply,
    cwd,
    source,
    revision,
    base,
    task,
    receiver,
    restart,
    action,
    started,
    qa,
    starts,
  } = await readyIntegration(t)
  const data = await preview()
  assert.deepEqual(data.files, ['api.js'])
  assert.match(data.diff, /\+export const answer = 42/)
  assert.equal(data.target.revision, base)
  assert.equal(data.source.revision, revision)
  assert.ok(data.review)
  assert.equal(git(cwd, 'rev-parse', 'HEAD'), base)
  await assert.rejects(apply(data, { cwd: source }))
  const key = id()
  const result = await apply(data, { key })
  assert.deepEqual(result, { task: receiver, revision })
  assert.equal(git(cwd, 'rev-parse', 'HEAD'), revision)
  assert.equal(git(cwd, 'status', '--porcelain'), '')
  assert.equal(git(source, 'status', '--porcelain'), '')
  restart()
  assert.deepEqual(await apply(data, { key }), result)
  await assert.rejects(apply(data))
  assert.equal(task(receiver).status, 'waiting')
  assert.equal(task(receiver).requireCheck, true)
  assert.equal(starts().length, 1)
  const check = await action('checkPreview', { task: receiver })
  await action('runCheck', {
    task: receiver,
    review: check.review,
    fingerprint: check.actions[0].fingerprint,
  })
  await started(qa)
  assert.equal(task(receiver).checkRuns.at(-1).revision, revision)
  assert.equal(task(receiver).checkRuns.at(-1).status, 'passed')
  assert.equal(starts().length, 2)
})

test('integration cannot overwrite ignored or tracked edits, reuse approvals or accept moved revisions', async (t) => {
  const { preview, apply, cwd, base, source } = await readyIntegration(t)
  await assert.rejects(preview({ producer: 'not-a-dependency' }))
  await assert.rejects(preview({ cwd: source }))
  const first = await preview()
  writeFileSync(join(cwd, '.git', 'info', 'exclude'), 'api.js\n')
  writeFileSync(join(cwd, 'api.js'), 'untracked private work')
  await assert.rejects(apply(first))
  const collision = await preview()
  assert.match(collision.reason, /conflicts/)
  assert.equal(collision.review, undefined)
  assert.equal(readFileSync(join(cwd, 'api.js'), 'utf8'), 'untracked private work')
  rmSync(join(cwd, 'api.js'))
  await assert.rejects(apply(first))
  const next = await preview()
  writeFileSync(join(cwd, 'README'), 'my local changes')
  await assert.rejects(apply(next), /changes/)
  assert.equal(readFileSync(join(cwd, 'README'), 'utf8'), 'my local changes')
  writeFileSync(join(cwd, 'README'), 'base')
  const moved = await preview()
  commit(source, 'extra.js', 'another result')
  await assert.rejects(apply(moved), /changed/)
  assert.equal(git(cwd, 'rev-parse', 'HEAD'), base)
})

test('integration reports conflicting paths without offering approval until resolution', async (t) => {
  const { preview, apply, cwd } = await readyIntegration(t)
  const before = await preview()
  const revision = commit(cwd, 'api.js', 'destination')
  await assert.rejects(apply(before), /changed/)
  const data = await preview({ revision })
  assert.equal(data.review, undefined)
  assert.deepEqual(data.overlaps, ['api.js'])
  assert.match(data.reason, /manually/)
  assert.equal(git(cwd, 'rev-parse', 'HEAD'), revision)
})

test('an integration needs two idle checkouts and a durable check requirement before any Git write', async (t) => {
  const { coordinator: c, preview, apply, receiver, task, source, cwd, base } = await readyIntegration(t)
  for (const busy of [source, cwd]) {
    c.checks.terminalBusy = (path) => path === busy
    await assert.rejects(preview(), /terminals/)
  }
  c.checks.terminalBusy = () => false
  const first = await preview()
  c.integrations.reviews.get(first.review).expires = 0
  await assert.rejects(apply(first), /out of date/)
  const second = await preview()
  t.mock.method(c.store, 'save', () => {
    assert.ok(c.checks.busy(source) && c.checks.busy(cwd))
    throw new Error('Storage unavailable')
  })
  await assert.rejects(apply(second), /Storage unavailable/)
  assert.equal(c.checks.busy(source) || c.checks.busy(cwd), false)
  assert.equal(!!task(receiver).requireCheck, false)
  assert.equal(git(cwd, 'rev-parse', 'HEAD'), base)
})

async function checkMerged(f, merged) {
  const { action, started, task, receiver, qa, revision, starts } = f
  assert.equal(task(receiver).status, 'waiting')
  assert.equal(task(receiver).requireCheck, true)
  assert.equal(starts().length, 1)
  const state = await action('reviewIntegration', { task: receiver, view: 'requirements' })
  assert.equal(state.targets[0].items[0].status, 'present')
  assert.match(state.targets[0].items[0].reason, /reviewed merge/)
  const check = await action('checkPreview', { task: receiver })
  await action('runCheck', {
    task: receiver,
    review: check.review,
    fingerprint: check.actions[0].fingerprint,
  })
  await started(qa)
  assert.equal(task(receiver).checkRuns.at(-1).revision, merged)
  assert.equal(task(receiver).checkRuns.at(-1).status, 'passed')
  assert.deepEqual(task(receiver).attempts.at(-1).verified, [
    { task: task(receiver).deps[0], revision, integratedRevision: merged },
  ])
  assert.equal(starts().length, 2)
}

test('disjoint divergence previews without writing and merges the reviewed tree only under both branch locks', async (t) => {
  const f = await readyIntegration(t)
  const { preview, apply, cwd, source, revision, receiver, restart } = f
  const head = commit(cwd, 'local.js', 'local work\n')
  const before = git(cwd, 'count-objects', '-v')
  const data = await preview({ revision: head })
  assert.ok(data.review)
  assert.deepEqual(data.overlaps, [])
  assert.match(data.combinedDiff, /\+export const answer = 42/)
  assert.equal(git(cwd, 'count-objects', '-v'), before)
  assert.equal(git(cwd, 'rev-parse', 'HEAD'), head)
  const key = id()
  const result = await apply(data, { key })
  assert.equal(result.task, receiver)
  assert.equal(
    git(cwd, 'rev-list', '--parents', '-n', '1', 'HEAD'),
    [result.revision, head, revision].join(' '),
  )
  assert.equal(git(cwd, 'rev-parse', 'HEAD^{tree}'), data.tree)
  assert.equal(git(source, 'rev-parse', 'HEAD'), revision)
  assert.equal(git(cwd, 'status', '--porcelain'), '')
  assert.equal(git(source, 'status', '--porcelain'), '')
  assert.equal(readFileSync(join(cwd, 'local.js'), 'utf8'), 'local work\n')
  restart()
  assert.deepEqual(await apply(data, { key }), result)
  await assert.rejects(apply(data))
  await checkMerged(f, result.revision)
})

test('automatic three-way merge combines non-overlapping edits within one file and needs a fresh check', async (t) => {
  const original = 'old\nkeep\nthis\ncontext\nunchanged\n'
  const incoming = original.replace('old', 'new')
  const f = await readyIntegration(t, { original, incoming })
  const { preview, apply, cwd, restart } = f
  const revision = commit(cwd, 'api.js', original.replace('unchanged', 'local'))
  const data = await preview({ revision })
  assert.deepEqual(data.overlaps, ['api.js'])
  assert.match(data.combinedDiff, /\+new/)
  assert.match(data.overlapDiff, /\+new/)
  assert.match(data.overlapDiff, /\+local/)
  const result = await apply(data)
  assert.equal(readFileSync(join(cwd, 'api.js'), 'utf8'), incoming.replace('unchanged', 'local'))
  restart()
  await checkMerged(f, result.revision)
})

test('only a separately reviewed manual resolution can replace overlapping lines, with exact merge evidence across restart', async (t) => {
  const f = await readyIntegration(t)
  const { preview, apply, cwd, source, receiver, restart, task } = f
  const revision = commit(cwd, 'api.js', 'export const name = "local"\n')
  const before = git(cwd, 'count-objects', '-v')
  const { conflicts, conflictReview, review } = await preview({ revision })
  assert.equal(review, undefined)
  assert.ok(conflictReview)
  assert.equal(conflicts[0].path, 'api.js')
  assert.match(conflicts[0].text, /<<<<<<< Destination\nexport const name/)
  assert.match(conflicts[0].text, /=======\nexport const answer = 42\n>>>>>>> Incoming/)
  await assert.rejects(apply({ review: conflictReview }))
  const text = 'export const name = "local"\nexport const answer = 42\n'
  const resolve = (change) =>
    preview({ revision, conflictReview, resolutions: [{ path: 'api.js', text }], ...change })
  await assert.rejects(resolve({ conflictReview: undefined }))
  await assert.rejects(resolve({ resolutions: conflicts }))
  await assert.rejects(resolve({ resolutions: [{ path: 'README', text }] }))
  await assert.rejects(
    resolve({ resolutions: [{ path: 'api.js', text: 'token = "sensitive-value"' }] }),
    (error) => !error.message.includes('sensitive-value'),
  )
  await assert.rejects(resolve({ resolutions: [{ path: 'api.js', text: 'export const name = "local"\n' }] }))
  const final = await resolve()
  assert.ok(final.review)
  assert.equal(final.conflicts, undefined)
  assert.deepEqual(final.resolved, ['api.js'])
  assert.match(final.combinedDiff, /\+export const answer = 42/)
  assert.equal(git(cwd, 'count-objects', '-v'), before)
  await assert.rejects(apply(final, { resolutions: conflicts }))
  const result = await apply(final)
  assert.equal(git(cwd, 'rev-parse', 'HEAD^{tree}'), final.tree)
  assert.equal(readFileSync(join(cwd, 'api.js'), 'utf8'), text)
  assert.equal(readFileSync(join(source, 'api.js'), 'utf8'), 'export const answer = 42\n')
  restart()
  assert.ok(!JSON.stringify(task(receiver)).includes('export const'))
  await checkMerged(f, result.revision)
})

test('later edits, source changes, moved destinations and stale conflict reviews never authorize a divergent merge', async (t) => {
  const { preview, apply, cwd, source } = await readyIntegration(t)
  const head = commit(cwd, 'file', 'destination')
  const first = await preview({ revision: head })
  writeFileSync(join(cwd, 'file'), 'my edit')
  await assert.rejects(apply(first), /changes/)
  assert.equal(readFileSync(join(cwd, 'file'), 'utf8'), 'my edit')
  writeFileSync(join(cwd, 'file'), 'destination')
  const moved = await preview({ revision: head })
  const revision = commit(cwd, 'api.js', 'local\n')
  await assert.rejects(apply(moved), /changed/)
  const { conflictReview } = await preview({ revision })
  const request = { revision, conflictReview, resolutions: [{ path: 'api.js', text: 'local\nincoming\n' }] }
  const resolved = await preview(request)
  commit(source, 'extra.js', 'later')
  await assert.rejects(preview(request), /changed/)
  await assert.rejects(apply(resolved), /changed/)
  assert.equal(git(cwd, 'rev-parse', 'HEAD'), revision)
  assert.equal(readFileSync(join(cwd, 'api.js'), 'utf8'), 'local\n')
})

test('a reviewed resolution cannot authorize a different checkout state, check generation or receiver', async (t) => {
  const f = await readyIntegration(t)
  const { preview, apply, cwd, receiver, task } = f
  const revision = commit(cwd, 'api.js', 'local\n')
  const { conflictReview } = await preview({ revision })
  const approved = await preview({
    revision,
    conflictReview,
    resolutions: [{ path: 'api.js', text: 'local\nexport const answer = 42\n' }],
  })
  const result = await apply(approved)
  const verify = (changes) => verifyHandoff(f.p, { ...task(receiver), ...changes }, cwd)
  assert.equal((await verify()).verified[0].integratedRevision, result.revision)
  for (const changes of [{ id: 'other' }, { requireCheck: false }, { checkGeneration: id() }])
    assert.match((await verify(changes)).reason, /api.js differs/)
  commit(cwd, 'api.js', 'later\n')
  assert.match((await verify()).reason, /api.js differs/)
})

test('a divergent branch with a custom merge attribute or an ignored collision cannot be integrated', async (t) => {
  const { preview, cwd } = await readyIntegration(t)
  const revision = commit(cwd, 'other.js', 'other\n')
  writeFileSync(join(cwd, '.git', 'info', 'exclude'), 'api.js\n')
  writeFileSync(join(cwd, 'api.js'), 'private\n')
  const collision = await preview({ revision })
  assert.equal(collision.review, undefined)
  assert.match(collision.reason, /conflicts/)
  assert.equal(readFileSync(join(cwd, 'api.js'), 'utf8'), 'private\n')
  rmSync(join(cwd, 'api.js'))
  const attributed = commit(cwd, '.gitattributes', 'api.js merge=union\n')
  await assert.rejects(preview({ revision: attributed }), /integrate manually/)
  assert.equal(git(cwd, 'rev-parse', 'HEAD'), attributed)
})
