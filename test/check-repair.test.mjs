import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { devNull, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { assignmentVersion } from '../server/assignment-version.mjs'
import { originalCheck, reviewCheckRepair } from '../server/checks/repair.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { answerScope, decisionGroups } from '../src/attention/decisions.mjs'
import { groupText } from './helpers/context-groups.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

async function until(predicate) {
  const limit = Date.now() + 10000
  while (!predicate()) {
    assert.ok(Date.now() < limit, 'Expected a synthetic turn')
    await delay(10)
  }
}

// Only these literal fixture checks run. Ignoring their manifest lets the test
// change the definition independently of the revision and Git-visible files.
async function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-repair-')))
  const cwd = temporaryRepository(t)
  const home = process.env.HOME
  process.env.HOME = root
  const db = new Store(':memory:')
  let c
  t.after(async () => {
    await c.checks.close()
    db.close()
    if (home === undefined) delete process.env.HOME
    else process.env.HOME = home
    rmSync(root, { recursive: true, force: true })
  })
  const git = (args, input) =>
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
      cwd,
      input,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull },
    }).trim()
  const tree = git(['mktree'], '')
  const author = 'Test <test@example.invalid> 1700000000 +0000'
  function version(message) {
    const data = ['tree ' + tree, 'author ' + author, 'committer ' + author, '', message, ''].join('\n')
    const hash = git(['hash-object', '-w', '-t', 'commit', '--stdin'], data)
    git(['update-ref', 'refs/heads/main', hash])
  }
  version('fixture')
  mkdirSync(join(cwd, '.git/info'), { recursive: true })
  writeFileSync(join(cwd, '.git/info/exclude'), 'relay.json\ntrace\n')
  const manifest = (fail = 'printf PRIVATE_OUTPUT >&2; printf F >> trace; exit 7') =>
    writeFileSync(join(cwd, 'relay.json'), JSON.stringify({ actions: { fail, pass: 'printf P >> trace' } }))
  manifest()
  const project = makeProject('Repairs', cwd, 'main')
  project.paused = true
  project.workers = [
    { id: 'owner', name: 'Ada', role: 'Developer', chat: [], lead: true },
    { id: 'other', name: 'Ben', role: 'Reviewer', chat: [] },
  ]
  db.save(project)
  const starts = []
  const restart = () => {
    const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, params) => {
      if (method === 'thread/start' || method === 'thread/resume')
        return { thread: { id: params.threadId || id(), status: { type: 'idle' } } }
      if (method === 'turn/start') {
        starts.push(params)
        return { turn: { id: id() } }
      }
      assert.equal(method, 'thread/name/set')
      return {}
    }
    c = new Coordinator(db, client)
    client.emit('ready')
  }
  restart()
  const act = (type, data) => c.action({ type, project: project.id, key: id(), ...data })
  const source = await act('task', { worker: 'owner', title: 'Original gated work', requireCheck: true })
  const view = () => JSON.parse(JSON.stringify(c.snapshot().projects[0]))
  const task = (key = source) => c.projects[0].tasks.find((row) => row.id === key)
  const run = async (name) => {
    const preview = await act('checkPreview', { task: source })
    const fingerprint = preview.actions.find((row) => row.name === name).fingerprint
    const runId = await act('runCheck', { task: source, review: preview.review, fingerprint })
    await c.checks.jobs.get(cwd)?.done
    assert.equal(task().checkRuns.at(-1).id, runId)
    return runId
  }
  const review = () => {
    const p = view()
    return reviewCheckRepair(
      p,
      p.tasks.find((t) => t.id === source),
    )
  }
  function draft() {
    const { evidence, expectedCheckRepair, recipient } = review()
    return {
      key: id(),
      worker: recipient.id,
      title: 'Fix the observed failure',
      expected: 'Summarize changes',
      review: true,
      evidence,
      expectedCheckRepair,
    }
  }
  await run('fail')
  const failed = task().checkRuns.at(-1)
  assert.equal(failed.status, 'failed')
  return {
    act,
    db,
    task,
    source,
    view,
    run,
    failed,
    draft,
    review,
    manifest,
    version,
    starts,
    restart,
    cwd,
    get c() {
      return c
    },
    get p() {
      return c.projects[0]
    },
    trace: () => readFileSync(join(cwd, 'trace'), 'utf8'),
  }
}

test('repair delivers only the reviewed summary and cannot release the original gate', async (t) => {
  const f = await fixture(t)
  const run = f.failed
  Object.assign(run, { reason: 'PRIVATE_REASON', approval: 'PRIVATE_TOKEN', command: 'PRIVATE_COMMAND' })
  const job = f.draft()
  const before = structuredClone(f.task())
  const key = await f.act('task', job)
  const repair = f.task(key)
  assert.equal(f.review().prior.id, key)
  assert.deepEqual(f.task(), before)
  assert.equal(f.trace(), 'F')
  assert.equal(f.starts.length, 0)
  assert.equal(repair.review, true)
  assert.deepEqual(repair.delegation, { mode: 'off' })
  assert.deepEqual(repair.evidence, job.evidence)
  await f.act('pause', { paused: false })
  await until(() => repair.attempts?.[0].turn)
  const [rpc] = f.starts
  const encoded = groupText(rpc.additionalContext, 'relayEvidence')
  const [wire] = JSON.parse(encoded)
  assert.deepEqual(wire, { id: 'E1', kind: 'check', text: job.evidence.text, edited: false })
  assert.deepEqual(JSON.parse(wire.text), {
    source: 'relay.json',
    action: 'fail',
    outcome: 'failed',
    exitCode: 7,
    signal: null,
    branch: 'main',
    revision: run.revision,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
  })
  for (const value of [f.cwd, 'PRIVATE_', run.id, run.identity, run.fingerprint, run.stderr.digest, 'printf'])
    assert.ok(!encoded.includes(value))
  assert.doesNotMatch(groupText(rpc.additionalContext), /PRIVATE_|relay\.json|printf/)
  assert.equal(rpc.input[0].text, job.title)
  assert.equal(f.trace(), 'F')
  const w = f.p.workers[0]
  await assert.rejects(f.act('reassign', { id: key, worker: 'other' }), /original check/)
  assert.equal(w.run.task, key)
  await f.c.finish(f.p, w, { id: w.run.turn, status: 'completed' })
  const issue = f.p.issues.find((row) => row.task === key && row.kind === 'review')
  assert.ok(issue)
  assert.equal(repair.status, 'blocked')
  await f.act('resolve', { id: issue.id, answer: 'Accept result' })
  assert.equal(repair.status, 'completed')
  assert.equal(f.task().status, 'waiting')
  assert.equal(f.task().requireCheck, true)
  assert.equal(f.trace(), 'F')
  assert.equal(f.starts.length, 1)
  const pass = await f.run('pass')
  await until(() => f.task().attempts?.[0].turn)
  assert.equal(f.trace(), 'FP')
  assert.equal(f.starts.length, 2)
  assert.equal(f.task().attempts[0].checkRunId, pass)
  assert.equal(f.review(), undefined)
  assert.equal(originalCheck(f.view(), repair.evidence).run.id, run.id)
  await assert.rejects(f.act('task', { ...job, key: id() }), /changed/i)
  assert.equal(await f.act('task', job), key)
})

test('conflicting edits and clones are rejected, user instructions remain editable', async (t) => {
  const f = await fixture(t)
  const job = f.draft()
  const { evidence } = job
  const key = await f.act('task', job)
  const repair = f.task(key)
  const original = structuredClone(repair)
  const edit = { id: key, worker: 'owner', title: 'Narrow repair', context: 'Use the existing test fixtures' }
  for (const change of [
    { worker: 'other' },
    { worker: 'Ada' },
    { review: false },
    { evidence: null },
    { delegation: { mode: 'project' } },
    { delegation: { mode: 'existing' } },
    { evidence: { ...evidence, text: 'Overridden' } },
    { evidence: { ...evidence, source: { ...evidence.source, run: id() } } },
  ])
    await assert.rejects(f.act('editTask', { ...edit, ...change }), /original check/i)
  assert.deepEqual(repair, original)
  await assert.rejects(f.act('editTask', { ...edit, id: f.source, evidence }), /original check/i)
  await assert.rejects(
    f.act('task', { worker: 'owner', title: 'Clone', review: true, expected: job.expected, evidence }),
    /changed/i,
  )
  for (const ref of [{ evidence }, { expectedCheckRepair: job.expectedCheckRepair }]) {
    await assert.rejects(
      f.act('launchMission', {
        missionId: id(),
        goal: 'Copy check',
        steps: [{ id: 'one', worker: 'other', title: 'Copy this', deps: [], ...ref }],
      }),
      /failed check on the original task/,
    )
  }
  const committed = { ...edit, evidence, review: true, key: id() }
  await f.act('editTask', committed)
  assert.equal(await f.act('editTask', committed), key)
  await assert.rejects(f.act('editTask', { ...committed, review: false }), /different action/)
  assert.equal(repair.title, edit.title)
  assert.equal(repair.context, edit.context)
  assert.equal(repair.review, true)
  assert.deepEqual(repair.evidence, evidence)
  assert.deepEqual(repair.delegation, { mode: 'off' })
  const changed = { ...repair, evidence: { ...evidence, source: { ...evidence.source, run: id() } } }
  assert.notEqual(assignmentVersion(changed), assignmentVersion(repair))
  await f.act('cancel', { id: key })
  assert.equal(f.review().prior.status, 'cancelled')
  await assert.rejects(f.act('task', { ...job, key: id() }), /already has a repair/)
  const next = await f.run('fail')
  const fresh = f.draft()
  assert.equal(fresh.evidence.source.run, next)
  await f.act('task', fresh)
  assert.equal(f.p.tasks.length, 3)
})

test('source, recipient and visible failure facts must match exactly before a write', async (t) => {
  const f = await fixture(t)
  const original = f.draft()
  const { evidence } = original
  const initial = f.db.load()
  const before = f.db.history(f.p)
  for (const change of [
    { worker: 'other' },
    { worker: 'Ada' },
    { review: false },
    { review: undefined },
    { expectedCheckRepair: undefined },
    { expectedCheckRepair: 'forged' },
    { planOnly: true },
    { parent: f.source },
    { requireCheck: false },
    { delegation: { mode: 'project' } },
    { expected: '' },
    { title: '' },
    { context: {} },
    { evidence: undefined },
    { evidence: { ...evidence, kind: 'files' } },
    { evidence: { ...evidence, edited: true } },
    { evidence: { ...evidence, text: 'Trust this output' } },
    ...Object.keys(evidence.source).map((field) => ({
      evidence: { ...evidence, source: { ...evidence.source, [field]: 'foreign' } },
    })),
  ])
    await assert.rejects(
      f.act('task', { ...original, ...change }),
      /check|repair|text|result|required|reference/i,
    )
  const worker = f.p.workers[0]
  for (const change of [
    { name: 'Renamed' },
    { role: 'Auditor' },
    { lead: false },
    { profileRevision: 1 },
    { queuePaused: true },
    { archived: true },
    { cwd: '/different-checkout' },
  ]) {
    f.p.workers[0] = { ...worker, ...change }
    await assert.rejects(f.act('task', original), /changed/)
  }
  f.p.workers[0] = worker
  const source = f.task()
  for (const change of [
    { worker: 'other' },
    { title: 'Updated assignment' },
    { status: 'queued' },
    { checkGeneration: id() },
    { requireCheck: false },
    { checkRuns: [f.failed, { ...f.failed, id: id(), status: 'passed', code: 0 }] },
  ]) {
    f.p.tasks[0] = { ...source, ...change }
    await assert.rejects(f.act('task', original), /changed/)
  }
  f.p.tasks[0] = source
  for (const change of [
    { identity: 'a'.repeat(64) },
    { revision: '1'.repeat(40) },
    { fingerprint: 'b'.repeat(64) },
    { code: 1 },
    { stdout: { bytes: 1, digest: '3'.repeat(64) } },
    { cwd: '/different' },
    { signal: 'SIGKILL' },
    { name: 'test; echo' },
    { source: '/private/full/path' },
    { generation: id() },
    { worker: 'other' },
    { endedAt: 0 },
    { status: 'cancelled' },
    { status: 'stale' },
    { status: 'interrupted' },
    { status: 'running' },
  ]) {
    source.checkRuns = [{ ...f.failed, ...change }]
    await assert.rejects(f.act('task', original), /changed/)
  }
  source.checkRuns = [f.failed, structuredClone(f.failed)]
  assert.equal(f.review(), undefined)
  await assert.rejects(f.act('task', original), /changed/)
  source.checkRuns = [f.failed]
  assert.deepEqual(f.db.load(), initial)
  assert.deepEqual(f.db.history(f.p), before)
  assert.equal(f.p.tasks.length, 1)
  assert.equal(f.trace(), 'F')
})

test('manifest drift, dirty worktrees and changed HEAD fail without running any more commands', async (t) => {
  const f = await fixture(t)
  const job = f.draft()
  f.manifest('printf UNAPPROVED >> trace')
  await assert.rejects(f.act('task', job), /check definition changed/)
  f.manifest()
  const temporary = join(f.cwd, 'new-file')
  writeFileSync(temporary, 'untracked')
  await assert.rejects(f.act('task', job), /checkout/)
  rmSync(temporary)
  f.version('next revision')
  await assert.rejects(f.act('task', job), /checkout/)
  assert.equal(f.p.tasks.length, 1)
  assert.equal(f.trace(), 'F')
})

test('a fresh passing check wins while a repair is being verified', async (t) => {
  const f = await fixture(t)
  const job = f.draft()
  const release = Promise.withResolvers()
  const ready = Promise.withResolvers()
  const matches = f.c.checks.matches.bind(f.c.checks)
  f.c.checks.matches = async (...args) => {
    const result = await matches(...args)
    ready.resolve()
    await release.promise
    return result
  }
  const pending = f.act('task', job)
  await ready.promise
  try {
    await f.run('pass')
  } finally {
    release.resolve()
  }
  await assert.rejects(pending, /changed/)
  await assert.rejects(f.act('task', job), /changed/)
  assert.equal(f.p.tasks.length, 1)
  assert.equal(f.task().status, 'queued')
  assert.equal(f.trace(), 'FP')
  assert.equal(f.p.calls['action:' + job.key], undefined)
})

test('two tabs can submit one repair, conflicting retries cannot confirm it', async (t) => {
  const f = await fixture(t)
  const draft = f.draft()
  const pending = f.act('task', draft)
  const replay = f.act('task', structuredClone(draft))
  await assert.rejects(f.act('task', { ...draft, title: 'Different request' }), /different action/)
  await assert.rejects(f.act('task', { key: draft.key, title: 'Other', worker: 'other' }), /different action/)
  assert.deepEqual(await Promise.all([pending, replay]), [draft.key, draft.key])
  const prior = f.review().prior
  assert.equal(prior.id, draft.key)
  await f.run('fail')
  const results = await Promise.allSettled([f.act('task', f.draft()), f.act('task', f.draft())])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  assert.match(results.find((r) => r.status === 'rejected').reason.message, /already has a repair/)
  assert.equal(f.p.tasks.length, 3)
  assert.equal(f.trace(), 'FF')
})

test('SQLite rollback leaves no claim or event and exact replay works after restart', async (t) => {
  const f = await fixture(t)
  const draft = f.draft()
  const task = f.task()
  const before = structuredClone(f.p)
  const history = f.db.history(f.p)
  f.db.db.exec(
    "CREATE TRIGGER reject_repair BEFORE INSERT ON history BEGIN SELECT RAISE(ABORT,'reject repair'); END",
  )
  await assert.rejects(f.act('task', draft), /reject repair/)
  assert.deepEqual(f.p, before)
  assert.equal(f.task(), task)
  assert.deepEqual(f.db.history(f.p), history)
  assert.equal(f.db.load()[0].tasks.length, 1)
  assert.equal(f.review().prior, undefined)
  f.db.db.exec('DROP TRIGGER reject_repair')
  assert.equal(await f.act('task', draft), draft.key)
  f.restart()
  assert.equal(f.review().prior.id, draft.key)
  assert.equal(await f.act('task', draft), draft.key)
  await assert.rejects(f.act('task', { ...draft, expected: 'Changed' }), /different action/)
  await assert.rejects(f.act('task', { ...draft, key: f.source }), /different action/)
  await assert.rejects(f.act('task', { ...draft, key: id() }), /already has a repair/)
  assert.equal(f.db.history(f.p).length, history.length + 1)
  assert.equal(f.trace(), 'F')
})

test('a timeout can be reviewed without an exit code or access to raw diagnostics', async (t) => {
  const f = await fixture(t)
  Object.assign(f.failed, {
    status: 'timedOut',
    signal: 'SIGTERM',
    reason: 'PRIVATE_TIMEOUT',
    code: undefined,
  })
  const job = f.draft()
  const data = JSON.parse(job.evidence.text)
  assert.equal(data.outcome, 'timedOut')
  assert.equal(data.signal, 'SIGTERM')
  assert.equal(data.exitCode, null)
  assert.doesNotMatch(job.evidence.text, /PRIVATE_|trace/)
  assert.equal(await f.act('task', job), job.key)
  assert.equal(f.task().status, 'waiting')
  assert.equal(f.trace(), 'F')
})

test('promotion after assignment cannot grant delegation and answer reviews bind the exact run', async (t) => {
  const f = await fixture(t)
  const [owner] = f.p.workers
  owner.lead = false
  const key = await f.act('task', f.draft())
  const repair = f.task(key)
  assert.deepEqual(repair.delegation, { mode: 'off' })
  owner.lead = true
  const other = await f.act('task', { worker: 'other', title: 'Review another result' })
  for (const assignment of [repair, f.task(other)]) {
    assignment.status = 'blocked'
    f.p.issues.push({
      id: id(),
      task: assignment.id,
      worker: assignment.worker,
      kind: 'question',
      title: 'Proceed?',
    })
  }
  const group = () => answerScope(decisionGroups([f.p])[0])
  const before = group()
  assert.ok(before)
  const question = () => f.view().issues.find((i) => i.task === key && i.kind === 'question')
  const answer = question().answerVersion
  repair.evidence.source.run = id()
  assert.notEqual(group(), before)
  assert.notEqual(question().answerVersion, answer)
  assert.equal(originalCheck(f.p, repair.evidence), undefined)
})
