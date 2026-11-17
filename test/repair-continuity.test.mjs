import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { devNull, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { verifyHandoff } from '../server/handoffs.mjs'
import { formatMoveNote } from '../server/move-note.mjs'
import { moveOutcomes } from '../server/move-outcomes.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { until } from './helpers/codex-loopback.mjs'
import { detailsPage } from './helpers/details-page.mjs'
import { groupText } from './helpers/context-groups.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

function git(cwd, args, input) {
  return execFileSync('git', ['-c', 'core.hooksPath=' + devNull, ...args], {
    cwd,
    input,
    encoding: 'utf8',
    env: { HOME: cwd, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull },
  }).trim()
}

// Literal fixture revisions. Only checkout.cjs changes between them.
function paymentRevision(cwd, parent) {
  const files = {
    'relay.json': JSON.stringify({
      version: 1,
      actions: { payment: { purpose: 'check', command: 'node payment.cjs' } },
    }),
    'payment.cjs':
      "const total=require('./checkout.cjs')(7,3); console.log(total); process.exitCode=Number(total!==21)",
    'checkout.cjs': 'module.exports=(price,count)=>price' + (parent ? '*' : '+') + 'count',
  }
  const entries = Object.entries(files).map(([name, body]) => {
    const blob = git(cwd, ['hash-object', '-w', '--stdin'], body)
    return `100644 blob ${blob}\t${name}\n`
  })
  const tree = git(cwd, ['mktree'], entries.join(''))
  const author = 'Fixture <fixture@example.invalid> 1700000000 +0000'
  const lineage = parent ? `parent ${parent}\n` : ''
  const content = `tree ${tree}\n${lineage}author ${author}\ncommitter ${author}\n\nPayment\n`
  const sha = git(cwd, ['hash-object', '-w', '-t', 'commit', '--stdin'], content)
  git(cwd, ['update-ref', 'HEAD', sha])
  git(cwd, ['read-tree', '--reset', '-u', sha])
  return sha
}

function transport(starts, account, online = true) {
  return Object.assign(new EventEmitter(), {
    online,
    signedIn: online,
    models: [],
    async rpc(method, args) {
      if (method === 'thread/start' || method === 'thread/resume')
        return { thread: { id: args.threadId || id(), status: { type: 'idle' } } }
      if (method === 'thread/name/set') return {}
      assert.equal(method, 'turn/start')
      const turn = id()
      starts.push({ account, turn, ...args })
      return { turn: { id: turn } }
    },
  })
}

test('reviewed account recovery preserves an interrupted edit and gates QA on the integrated payment fix', async (t) => {
  const main = temporaryRepository(t)
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-repair-')))
  let db, c, p, source
  t.after(async () => {
    await c?.checks.close()
    db?.close()
    rmSync(root, { recursive: true, force: true })
  })
  git(main, ['config', 'user.name', 'Fixture'])
  git(main, ['config', 'user.email', 'fixture@example.invalid'])
  const base = paymentRevision(main)
  function checkout(name) {
    const cwd = join(root, name)
    const branch = 'codex/' + name
    git(main, ['worktree', 'add', '-q', '-b', branch, cwd, base])
    return { cwd, branch }
  }
  const original = checkout('engineer')
  const fix = checkout('fix')
  const qa = checkout('qa')
  const seed = makeProject('Payment', main, 'main')
  seed.workers = [
    { id: 'lead', name: 'Lead', role: 'Captain', lead: true, chat: [], ...qa },
    {
      id: 'eng',
      name: 'Engineer',
      role: 'Engineer',
      accountId: 'build',
      instructions: 'PRIVATE_A',
      chat: [],
      ...original,
    },
    { id: 'backup', name: 'Backup', role: 'Engineer', chat: [], ...fix },
    { id: 'qa', name: 'QA', role: 'Tester', chat: [], ...qa },
  ]
  const starts = []
  function boot() {
    const fresh = !db
    db?.close()
    db = new Store(join(root, 'trial.sqlite'))
    if (fresh) db.save(seed)
    source = transport(starts, 'build', fresh)
    c = new Coordinator(
      db,
      new CodexPool([
        { id: 'default', name: 'Default', client: transport(starts, 'default') },
        { id: 'build', name: 'Build', client: source },
      ]),
    )
    p = c.projects[0]
    c.pumpAll()
  }
  boot()
  const act = (type, data) => c.action({ type, project: p.id, key: id(), ...data })
  const worker = (key) => p.workers.find((w) => w.id === key)
  const task = (key) => p.tasks.find((row) => row.id === key)
  const snapshot = (key) => c.snapshot().projects[0].tasks.find((row) => row.id === key)
  const running = (key) => until(() => worker(key).run?.turn, key + ' turn')
  async function finish(key, report) {
    const w = worker(key)
    w.run.output = report
    await c.finish(p, w, { id: w.run.turn, status: 'completed' })
  }

  await act('pauseWorker', { worker: 'eng', paused: true, expectedRevision: 0 })
  const submit = {
    key: id(),
    worker: 'lead',
    title: 'Fix the failing payment test for review before merging',
    review: true,
    delegation: { mode: 'existing', limit: 2 },
  }
  const parent = await act('task', submit)
  await running('lead')
  const delegate = (args) => c.agent(p, worker('lead'), 'relay_delegate', args).task
  const repair = delegate({ to: 'Engineer', goal: 'Repair checkout totals', files: 'checkout.cjs' })
  const verify = delegate({ to: 'QA', goal: 'Verify payment totals', after: repair, requireCode: true })
  await finish('lead', 'Waiting for repair and verification.')

  // The developer requires the named check on the delegated QA assignment.
  await act('editTask', {
    id: verify,
    worker: 'qa',
    title: task(verify).title,
    requireCheck: true,
    expectedAssignmentVersion: snapshot(verify).assignmentVersion,
    expectedCheckGeneration: null,
  })
  assert.deepEqual(task(verify).codeDeps, [repair])
  async function preview(revision) {
    const row = await act('checkPreview', { task: verify })
    assert.deepEqual([row.worker, row.cwd, row.revision], ['qa', qa.cwd, revision])
    const check = row.actions.find((a) => a.name === 'payment')
    assert.deepEqual(check.steps, [{ name: 'payment', command: 'node payment.cjs' }])
    return { task: verify, review: row.review, fingerprint: check.fingerprint, key: id() }
  }
  async function run(request, revision, code, total) {
    const runId = await act('runCheck', request)
    assert.equal(await act('runCheck', request), runId)
    const receipt = () => task(verify).checkRuns.find((r) => r.id === runId)
    await until(() => receipt() && receipt().status !== 'running', 'payment result')
    const row = receipt()
    assert.deepEqual(
      [row.status, row.name, row.worker, row.revision, row.code, row.fingerprint],
      [code ? 'failed' : 'passed', 'payment', 'qa', revision, code, request.fingerprint],
    )
    assert.equal(
      row.stdout.digest,
      createHash('sha256')
        .update(total + '\n')
        .digest('hex'),
    )
    return runId
  }
  const first = await preview(base)
  const failed = await run(first, base, 1, 10)
  await act('pauseWorker', { worker: 'eng', paused: false, expectedRevision: 1 })
  await running('eng')
  const interrupted = starts.at(-1)
  assert.equal(interrupted.account, 'build')
  const file = join(original.cwd, 'checkout.cjs')
  source.emit('event', {
    method: 'item/started',
    params: {
      threadId: interrupted.threadId,
      turnId: interrupted.turn,
      item: {
        type: 'fileChange',
        id: 'write-1',
        changes: [{ path: 'checkout.cjs', kind: { type: 'update' }, diff: 'PRIVATE_DIFF' }],
      },
    },
  })
  writeFileSync(file, 'PRIVATE_UNFINISHED')
  source.emit('offline', 'Disconnected mid-edit')
  await c.checks.close()
  boot()
  assert.equal(await act('task', submit), parent)
  const row = snapshot(repair)
  const [prior] = row.attempts
  assert.deepEqual([row.status, prior.status, prior.accountId], ['interrupted', 'interrupted', 'build'])
  const expectedOwner = c.snapshot().projects[0].workers.find((w) => w.id === 'backup').missionVersion
  const outcomes = moveOutcomes(p, row, 'backup', expectedOwner, 'reassign')
  assert.deepEqual(
    outcomes.rows.map((r) => r.action.kind),
    ['file'],
  )
  const moveNote = {
    attempt: prior.id,
    remaining: 'Repair totals in this clean checkout.',
    caution: 'Original write unconfirmed. Inspect before proceeding.',
  }
  const move = {
    key: id(),
    id: repair,
    worker: 'backup',
    expectedWorker: 'eng',
    expectedStatus: 'interrupted',
    expectedTurnId: null,
    expectedOwner,
    expectedAssignmentVersion: row.assignmentVersion,
    moveNote,
  }
  await assert.rejects(act('reassign', move), /unconfirmed actions/)
  assert.equal(starts.length, 2)
  move.reviewedOutcomes = outcomes.review
  await act('reassign', move)
  await act('reassign', move)
  await running('backup')
  const resumed = starts.at(-1)
  assert.equal(resumed.input[0].text, row.title + '\n\n' + formatMoveNote(moveNote))
  assert.doesNotMatch(JSON.stringify(resumed), /PRIVATE|reviewedOutcomes/)
  const revision = paymentRevision(fix.cwd, base)
  const reports = ['Checkout now multiplies price by count.', 'Payment test passed.']
  await finish('backup', reports[0])
  const second = task(repair).attempts[1]
  assert.deepEqual([second.worker, second.before.revision, second.after.revision], ['backup', base, revision])
  async function inspect(status, head) {
    const {
      targets: [target],
    } = await act('reviewIntegration', { task: verify, view: 'requirements' })
    const [item] = target.items
    assert.deepEqual(
      [target.revision, item.task, item.attempt, item.base, item.revision, item.status],
      [head, repair, second.id, base, revision, status],
    )
    assert.equal(task(verify).status, 'waiting')
    assert.equal(starts.length, 3)
  }
  await inspect('missing', base)
  // The failing check already holds dispatch. Verify the independent code gate too.
  const hold = await verifyHandoff(p, task(verify), qa.cwd)
  assert.ok(hold.reason?.includes(revision.slice(0, 12)), hold.reason)
  assert.equal(task(verify).attempts?.length ?? 0, 0)
  // QA independently documented the same line. Resolve the overlap without
  // losing either the note, the repaired formula or the interrupted edit.
  const qaFile = join(qa.cwd, 'checkout.cjs')
  const note = ' // amount in cents'
  writeFileSync(qaFile, readFileSync(qaFile, 'utf8') + note)
  git(qa.cwd, ['add', '--', 'checkout.cjs'])
  git(qa.cwd, ['commit', '-qm', 'Document payment units'])
  const local = git(qa.cwd, ['rev-parse', 'HEAD'])
  const stale = await preview(local)
  const request = {
    task: verify,
    producer: repair,
    attempt: second.id,
    sourceRevision: revision,
    branch: qa.branch,
    revision: local,
  }
  const conflict = await act('previewIntegration', request)
  assert.equal(conflict.review, undefined)
  assert.match(conflict.conflicts[0].text, /amount in cents/)
  const text = 'module.exports=(price,count)=>price*count' + note
  const review = await act('previewIntegration', {
    ...request,
    conflictReview: conflict.conflictReview,
    resolutions: [{ path: 'checkout.cjs', text }],
  })
  assert.ok(review.combinedDiff.includes('+' + text))
  const approval = { task: verify, review: review.review, key: id() }
  const result = await act('integrateCommit', approval)
  const merged = result.revision
  assert.equal(git(qa.cwd, ['rev-list', '--parents', '-n', '1', 'HEAD']), [merged, local, revision].join(' '))
  assert.equal(readFileSync(qaFile, 'utf8'), text)
  await inspect('present', merged)
  await assert.rejects(act('runCheck', stale), /out of date/)
  await c.checks.close()
  boot()
  assert.deepEqual(await act('integrateCommit', approval), result)
  await inspect('present', merged)
  const current = await preview(merged)
  assert.equal(current.fingerprint, first.fingerprint)
  const passed = await run(current, merged, 0, 21)
  await running('qa')
  assert.equal(task(verify).checkRuns.length, 2)
  const [checked] = task(verify).attempts
  assert.deepEqual(
    [checked.checkRunId, checked.before.revision, checked.verified],
    [passed, merged, [{ task: repair, revision, integratedRevision: merged }]],
  )
  await finish('qa', reports[1])
  await running('lead')
  assert.deepEqual(
    JSON.parse(groupText(starts.at(-1).additionalContext, 'relayResults')).map((r) => r.text),
    reports,
  )
  await finish('lead', 'Payment repaired and verified. Ready for review.')
  const reviews = p.issues.filter((i) => i.kind === 'review')
  assert.deepEqual(
    reviews.map((i) => i.task),
    [parent],
  )
  const accept = { id: reviews[0].id, key: id(), answer: 'Accept result' }
  await act('resolve', accept)
  await act('resolve', accept)
  c.pumpAll()
  const [saved] = db.load()
  const attempts = saved.tasks.flatMap((t) => t.attempts)
  assert.equal(saved.messages.length, 0)
  assert.equal(attempts.length, 5)
  assert.equal(new Set(starts.map((s) => s.clientUserMessageId)).size, 5)
  assert.deepEqual(
    [parent, repair, verify].map((key) => task(key).attempts.length),
    [2, 2, 1],
  )
  assert.equal(saved.usage.roots['task:' + parent].total, 5)
  assert.deepEqual(
    starts.map((s) => s.account),
    ['default', 'build', 'default', 'default', 'default'],
  )
  for (const start of starts) {
    const attempt = attempts.find((a) => a.id === start.clientUserMessageId)
    assert.deepEqual(
      [attempt.accountId ?? 'default', attempt.turn, attempt.cwd],
      [start.account, start.turn, start.cwd],
    )
  }
  const receipt = saved.issues.find((i) => i.id === accept.id).acceptance
  assert.deepEqual([receipt.attempt, receipt.revision], [starts.at(-1).clientUserMessageId, merged])
  const accepted = attempts.find((a) => a.id === receipt.attempt)
  assert.deepEqual(accepted.delegatedReports, [
    { task: repair, worker: 'backup', attempt: second.id },
    { task: verify, worker: 'qa', attempt: checked.id },
  ])
  assert.deepEqual(
    attempts.filter((a) => a.delegatedReports),
    [accepted],
  )
  assert.equal(readFileSync(file, 'utf8'), 'PRIVATE_UNFINISHED')
  assert.equal(git(main, ['rev-parse', 'HEAD']), base)
  await t.test('the accepted receipt opens the exact QA check without a new action', async (t) => {
    const ui = await detailsPage(t)
    if (!ui) return
    const { page, errors } = ui
    const state = c.snapshot()
    await page.evaluate(
      (args) => window.show(args),
      [state.projects[0], { kind: 'issue', id: accept.id }, state],
    )
    const evidence = page.getByRole('region', { name: 'Delegated evidence' })
    const text = await evidence.innerText()
    for (const fact of [
      revision,
      merged,
      checked.id,
      second.id,
      'Engineer',
      'File change completion unconfirmed',
    ])
      assert.ok(text.includes(fact), fact)
    assert.doesNotMatch(text, /PRIVATE|UNFINISHED/)
    assert.deepEqual(await page.evaluate(() => window.events), [])
    await evidence.getByRole('button', { name: /Passed before work.*payment/ }).click()
    assert.deepEqual(await page.evaluate(() => window.events), [
      { kind: 'task', id: verify, tab: 'checks', source: passed },
    ])
    assert.deepEqual(errors, [])
  })
  t.diagnostic(
    'relay-repair ' +
      JSON.stringify({
        revision,
        merged,
        attempts: starts.map((s) => s.clientUserMessageId),
        checks: [failed, passed],
        review: accept.id,
      }),
  )
})
