import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { devNull, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { TaskChecks } from '../server/checks/service.mjs'
import {
  checkPending,
  passingCheck,
  recoverChecks,
  setCheckRequirement,
} from '../server/checks/requirements.mjs'

const actions = {
  probe: 'printf private-stdout; printf private-stderr >&2; printf %s "$PWD" >> ../trace',
  fail: 'printf private-failure >&2; exit 7',
  hold: 'printf ready > ../ready; while [ ! -f ../release ]; do sleep 0.05; done',
}
const receipt = (text) => ({
  bytes: Buffer.byteLength(text),
  digest: createHash('sha256').update(text).digest('hex'),
})

async function until(predicate) {
  const deadline = performance.now() + 15000
  while (!predicate()) {
    if (performance.now() > deadline) assert.fail('Check did not reach the expected state')
    await delay(10)
  }
}

// Model a waiting task without a provider, database or user configuration.
// Git objects come from literal fixture data. All command traces stay in dir.
function fixture(t, { ignored = false } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'relay-service-')))
  const cwd = join(dir, 'checkout')
  const trace = join(dir, 'trace')
  const home = process.env.HOME
  const xdg = process.env.XDG_CONFIG_HOME
  process.env.HOME = process.env.XDG_CONFIG_HOME = dir
  const owner = { id: 'one' }
  const task = { id: 'job', title: 'Fixture', worker: owner.id, status: 'waiting' }
  const p = { id: 'project', cwd, tasks: [task], workers: [owner, { id: 'two' }] }
  setCheckRequirement(p, task, true)
  const events = []
  const coordinator = {
    projects: [p],
    log(_project, ...event) {
      events.push(event)
    },
    pumpAll() {},
  }
  let terminal = false
  const checks = new TaskChecks(coordinator, { terminalBusy: () => terminal })
  t.after(async () => {
    await checks.close()
    for (const [key, value] of [
      ['HOME', home],
      ['XDG_CONFIG_HOME', xdg],
    ]) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(dir, { recursive: true, force: true })
  })
  mkdirSync(cwd)
  const git = (args, input) =>
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
      cwd,
      input,
      encoding: 'utf8',
      env: { HOME: dir, PATH: process.env.PATH, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1' },
    }).trim()
  git(['init', '-q', '-b', 'main', '--template='])
  const manifest = JSON.stringify({ actions })
  const blob = git(['hash-object', '-w', '--stdin'], ignored ? 'relay.json\n' : manifest)
  const tree = git(['mktree'], '100644 blob ' + blob + '\t' + (ignored ? '.gitignore' : 'relay.json') + '\n')
  const actor = 'Fixture <relay@example.invalid> 1700000000 +0000'
  const revision = git(
    ['hash-object', '-w', '-t', 'commit', '--stdin'],
    'tree ' + tree + '\nauthor ' + actor + '\ncommitter ' + actor + '\n\nTest\n',
  )
  git(['update-ref', 'refs/heads/main', revision])
  git(['read-tree', '--reset', '-u', revision])
  if (ignored) writeFileSync(join(cwd, 'relay.json'), manifest)
  async function review(name = 'probe') {
    const data = await checks.preview(p, { task: task.id })
    return {
      review: data.review,
      task: task.id,
      fingerprint: data.actions.find((a) => a.name === name).fingerprint,
    }
  }
  const start = (request) => checks.start(p, request)
  const run = async (request, afterStart) => {
    const id = await start(request)
    const row = task.checkRuns.at(-1)
    assert.equal(row.id, id)
    afterStart?.()
    await until(() => !checks.busy(row.cwd))
    return row
  }
  async function hold() {
    await start(await review('hold'))
    await until(() => existsSync(join(dir, 'ready')) || !checks.busy(cwd))
    const row = task.checkRuns.at(-1)
    assert.equal(row.status, 'running', row.reason)
    return row
  }
  const verify = () => checks.verify(p, task, owner.cwd || cwd)
  const replace = () => {
    const old = join(dir, 'old')
    renameSync(cwd, old)
    cpSync(old, cwd, { recursive: true, verbatimSymlinks: true })
  }
  return {
    dir,
    cwd,
    trace,
    p,
    owner,
    task,
    coordinator,
    checks,
    events,
    git,
    revision,
    review,
    start,
    run,
    hold,
    verify,
    replace,
    setTerminal(value) {
      terminal = value
    },
  }
}

test('persisted evidence contains byte receipts and no review, command or output text', async (t) => {
  const f = fixture(t)
  const request = await f.review()
  const row = await f.run(request)
  assert.equal(row.status, 'passed')
  assert.equal(row.code, 0)
  assert.deepEqual(row.stdout, receipt('private-stdout'))
  assert.deepEqual(row.stderr, receipt('private-stderr'))
  assert.equal(readFileSync(f.trace, 'utf8'), f.cwd)
  assert.equal(passingCheck(f.p, f.task), row)
  assert.equal((await f.verify()).id, row.id)
  await assert.rejects(f.start(request))

  const later = await f.run(await f.review('fail'))
  assert.equal(later.status, 'failed')
  assert.equal(later.code, 7)
  assert.deepEqual(later.stderr, receipt('private-failure'))
  assert.ok(!passingCheck(f.p, f.task))
  assert.ok((await f.verify()).reason)
  const saved = JSON.stringify([f.p, f.events])
  assert.doesNotMatch(saved, /private-|printf/)
  assert.ok(!saved.includes(request.review))
})

test('preview and approval do not return Git diagnostics or start a command', async (t) => {
  const f = fixture(t)
  const request = await f.review()
  writeFileSync(join(f.cwd, '.git/config'), '[core]\n filemode = private-test-diagnostic\n')
  for (const read of [() => f.review(), () => f.start(request)]) {
    await assert.rejects(read(), (error) => {
      assert.doesNotMatch(error.message, /private-test-diagnostic|fatal:|core\.filemode/)
      assert.match(error.message, /checkout/i)
      return true
    })
  }
  assert.ok(!existsSync(f.trace))
})

test('checkout failures do not persist raw configuration values', async (t) => {
  const f = fixture(t)
  const first = await f.run(await f.review())
  const held = await f.hold()
  writeFileSync(join(f.cwd, '.git/config'), '[core]\n filemode = private-test-diagnostic\n')
  writeFileSync(join(f.dir, 'release'), '')
  await until(() => !f.checks.busy(f.cwd))
  assert.equal(held.status, 'stale')
  assert.doesNotMatch(JSON.stringify([f.p, f.events]), /private-test-diagnostic/)
  f.task.checkRuns = [first]
  delete f.task.checkReason
  const result = await f.verify()
  assert.ok(result.reason)
  assert.doesNotMatch(result.reason, /private-test-diagnostic/)
})

test('approval checks project and expiry and invalidates other reviews after a newer run', async (t) => {
  const f = fixture(t)
  const first = await f.review()
  await assert.rejects(f.checks.start({ ...f.p, id: 'other' }, first))
  const expired = await f.review()
  const now = Date.now()
  const clock = t.mock.method(Date, 'now', () => now + 60 * 60 * 1000)
  await assert.rejects(f.start(expired))
  clock.mock.restore()
  const other = await f.review()
  await f.run(await f.review('fail'))
  await assert.rejects(f.start(other))
  assert.equal(f.task.checkRuns.length, 1)
  assert.ok(!existsSync(f.trace))
})

test('approval rechecks ownership, decision selection and checkout reservations after yielding', async (t) => {
  const f = fixture(t)
  const start = async (change) => {
    const request = await f.review()
    const pending = f.start(request)
    change()
    await assert.rejects(pending)
  }
  await start(() => {
    // Both workers share the same checkout. Isolate the service's owner
    // comparison from the coordinator's separate generation change.
    f.task.worker = 'two'
  })
  await start(() => setCheckRequirement(f.p, f.task, true))
  await start(() => {
    f.task.decisionRefs = [{ id: 'choice', revision: 2 }]
  })
  await start(() => f.setTerminal(true))
  f.setTerminal(false)
  await start(() => f.coordinator.projects.push({ cwd: f.cwd, workers: [{ run: {} }] }))
  assert.ok(!f.checks.busy(f.cwd))
  assert.ok(!f.task.checkRuns?.length)
  assert.ok(!existsSync(f.trace))
})

for (const change of ['checkout replacement', 'owner archival', 'invalid Git configuration']) {
  test(change + ' during runner setup prevents even the first command', async (t) => {
    const f = fixture(t)
    const row = await f.run(await f.review(), () => {
      if (change === 'checkout replacement') f.replace()
      else if (change === 'owner archival') f.owner.archived = true
      else writeFileSync(join(f.cwd, '.git/config'), '[core]\n filemode = private-test-diagnostic\n')
    })
    assert.equal(row.status, 'stale')
    assert.deepEqual(row.stdout, receipt(''))
    assert.ok(!existsSync(f.trace))
    assert.doesNotMatch(JSON.stringify([f.p, f.events]), /private-test-diagnostic/)
    assert.ok(!passingCheck(f.p, f.task))
  })
}

test('the same revision in a linked checkout, a new branch or a new directory cannot inherit an approval', async (t) => {
  const f = fixture(t)
  const linked = join(f.dir, 'linked')
  f.git(['worktree', 'add', '-q', '-b', 'qa', linked])
  const rootReview = await f.review()
  f.owner.cwd = linked
  await assert.rejects(f.start(rootReview))
  const linkedRun = await f.run(await f.review())
  assert.equal(linkedRun.revision, f.revision)
  assert.equal(linkedRun.branch, 'qa')
  assert.equal(readFileSync(f.trace, 'utf8'), linked)
  assert.equal((await f.verify()).id, linkedRun.id)
  delete f.owner.cwd
  assert.ok((await f.verify()).reason)
  const old = await f.review()
  f.git(['update-ref', 'refs/heads/topic', f.revision])
  f.git(['symbolic-ref', 'HEAD', 'refs/heads/topic'])
  await assert.rejects(f.start(old))
  const row = await f.run(await f.review())
  assert.equal(row.branch, 'topic')
  assert.equal((await f.verify()).id, row.id)
  f.replace()
  assert.ok((await f.verify()).reason)
})

test('a changed ignored action invalidates approval and dispatch even when Git is clean', async (t) => {
  const f = fixture(t, { ignored: true })
  const run = await f.run(await f.review())
  const old = await f.review()
  writeFileSync(join(f.cwd, 'relay.json'), JSON.stringify({ actions: { probe: actions.fail } }))
  assert.equal(f.git(['status', '--porcelain']), '')
  await assert.rejects(f.start(old))
  assert.ok((await f.verify()).reason)
  assert.equal(f.task.checkRuns.length, 1)
  assert.equal(f.task.checkRuns[0].id, run.id)
})

test('a command that exits zero after its ignored manifest changed is recorded as stale', async (t) => {
  const f = fixture(t, { ignored: true })
  const row = await f.hold()
  writeFileSync(join(f.cwd, 'relay.json'), JSON.stringify({ actions: { hold: ':' } }))
  writeFileSync(join(f.dir, 'release'), '')
  await until(() => !f.checks.busy(f.cwd))
  assert.equal(row.code, 0)
  assert.equal(row.status, 'stale')
  assert.ok(!passingCheck(f.p, f.task))
})

test('incomplete receipts and mismatched action metadata cannot authorize dispatch', async (t) => {
  const f = fixture(t)
  const original = await f.run(await f.review())
  assert.equal((await f.verify()).id, original.id)
  const dispatch = f.verify()
  f.task.checkRuns.push({ ...original, id: 'newer', status: 'failed', code: 1 })
  assert.ok((await dispatch).reason)
  for (const patch of [
    { startedAt: undefined },
    { endedAt: original.startedAt - 1 },
    { stdout: undefined },
    { stdout: { ...original.stdout, digest: 'truncated' } },
    { stderr: { ...original.stderr, bytes: -1 } },
    { signal: 'SIGTERM' },
    { generation: 'obsolete' },
    { name: 'fail' },
    { source: 'package.json' },
  ]) {
    f.task.checkRuns = [{ ...original, ...patch }]
    assert.ok((await f.verify()).reason, Object.keys(patch)[0])
  }
  for (const malformed of [{}, '']) {
    f.task.checkRuns = malformed
    assert.equal(recoverChecks(f.p), false)
    assert.ok(!passingCheck(f.p, f.task))
    await assert.rejects(f.review())
    assert.ok(!f.checks.busy(f.cwd))
  }
})

test('a failed write before launch or after success holds the task and frees the checkout', async (t) => {
  const f = fixture(t)
  const unavailable = () => {
    throw new Error('Fixture storage unavailable')
  }
  f.coordinator.log = unavailable
  await assert.rejects(f.start(await f.review()))
  assert.ok(!f.checks.busy(f.cwd))
  assert.ok(!f.task.checkRuns?.length)
  assert.ok(!existsSync(f.trace))
  f.coordinator.log = () => {
    f.coordinator.log = unavailable
  }
  const row = await f.run(await f.review())
  assert.equal(row.status, 'interrupted')
  assert.equal(f.task.status, 'waiting')
  assert.ok(f.task.checkReason)
  assert.ok(!passingCheck(f.p, f.task))
  assert.equal(readFileSync(f.trace, 'utf8'), f.cwd)
})

test('recovery interrupts a saved pending run without reverting to a previous pass', async (t) => {
  const f = fixture(t)
  const first = await f.run(await f.review())
  const { id } = await f.hold()
  assert.equal(checkPending(f.task), true)
  assert.throws(() => setCheckRequirement(f.p, f.task, false))
  const restored = JSON.parse(JSON.stringify(f.p))
  assert.equal(recoverChecks(restored), true)
  assert.equal(recoverChecks(restored), false)
  const [task] = restored.tasks
  assert.deepEqual(
    task.checkRuns.map((r) => [r.id, r.status]),
    [
      [first.id, 'passed'],
      [id, 'interrupted'],
    ],
  )
  assert.ok(!passingCheck(restored, task))
  assert.ok(task.checkReason)
  await f.checks.close()
  assert.equal(f.task.checkRuns.at(-1).status, 'cancelled')
  assert.ok(!f.checks.busy(f.cwd))
  await assert.rejects(f.review())
})
