import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { devNull, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { moveEvidenceOptions } from '../server/move-evidence.mjs'
import { formatMoveNote } from '../server/move-note.mjs'
import { moveOutcomes } from '../server/move-outcomes.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

async function until(ready, label) {
  const deadline = Date.now() + 8000
  while (!ready()) {
    if (Date.now() > deadline) assert.fail('Timed out waiting for ' + label)
    await delay(10)
  }
}

test('a partial cherry-pick holds across restart and a reviewed transfer resumes without a manual recap', async (t) => {
  const source = temporaryRepository(t)
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-partial-')))
  const target = join(root, 'receiving checkout')
  const git = (cwd, ...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'core.hooksPath=' + devNull,
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=test@example.invalid',
        ...args,
      ],
      {
        cwd,
        encoding: 'utf8',
        env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1' },
      },
    ).trim()

  const commit = (cwd, file, text) => {
    writeFileSync(join(cwd, file), text + '\n')
    git(cwd, 'add', file)
    git(cwd, 'commit', '-qm', 'Update ' + file)
    return git(cwd, 'rev-parse', 'HEAD')
  }
  const head = (cwd) => git(cwd, 'rev-parse', 'HEAD')
  let db
  t.after(() => {
    db?.close()
    rmSync(root, { recursive: true, force: true })
  })
  const base = commit(source, 'transfer.cases.json', JSON.stringify({ valid: true, '': false }))
  const branch = 'codex/release'
  git(source, 'worktree', 'add', '-q', '-b', branch, target)
  const seed = makeProject('Transfers', source, 'main')
  seed.workers = [
    { id: 'A', name: 'Ada', chat: [], instructions: 'private instruction' },
    { id: 'B', name: 'Bea', chat: [], cwd: target, branch },
  ]
  commit(target, 'release.txt', 'Receiver-only rollout schedule')
  const turns = []
  function boot() {
    const fresh = !db
    db?.close()
    db = new Store(join(root, 'workspace.sqlite'))
    if (fresh) db.save(seed)
    const client = Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      async rpc(method, params) {
        if (method === 'thread/start') return { thread: { id: id(), status: { type: 'idle' } } }
        if (method === 'thread/name/set') return {}
        assert.equal(method, 'turn/start')
        turns.push(params)
        return { turn: { id: id() } }
      },
    })
    const c = new Coordinator(db, client)
    client.emit('ready')
    return c
  }
  let relay = boot()
  const act = (type, data) => relay.action({ type, key: id(), project: seed.id, ...data })
  const view = () => relay.snapshot().projects[0]

  const job = {
    worker: 'A',
    title: 'Reject blank transfer keys and report any missing regression cases',
    files: 'key.mjs, transfer.mjs, transfer.cases.json',
    context: 'Normalize surrounding whitespace before validating a transfer key.',
    expected:
      'Check coverage of these transfer key cases in transfer.cases.json: ' +
      JSON.stringify({ valid: true, '': false, '   ': false }),
  }
  const key = await act('task', job)
  const [p] = relay.projects
  const [a] = p.workers
  await until(() => a.run?.turn, 'source turn')
  const normalize = commit(source, 'key.mjs', 'export const normalize = key => key.trim()')
  const revision = commit(
    source,
    'transfer.mjs',
    "import { normalize } from './key.mjs'\nexport const accept = key => normalize(key).length > 0",
  )
  a.run.output = 'PRIVATE_DRAFT'
  relay.onEvent({
    method: 'item/started',
    params: {
      threadId: a.codex,
      turnId: a.run.turn,
      item: { type: 'commandExecution', id: 'publish', command: 'private command' },
    },
  })
  await relay.finish(p, a, { id: a.run.turn, status: 'interrupted' })
  const {
    tasks: [task],
    workers: [, b],
  } = view()
  assert.match(JSON.stringify(turns[0]), /private instruction/)
  assert.match(JSON.stringify(db.history(p)), /private command/)
  assert.equal(task.attempts[0].unconfirmed.length, 1)
  const attempt = task.attempts[0].id
  const pins = {
    worker: b.id,
    expectedWorker: a.id,
    expectedOwner: b.missionVersion,
    expectedAssignmentVersion: task.assignmentVersion,
  }

  git(target, 'cherry-pick', normalize)
  const partial = head(target)
  assert.notEqual(partial, normalize)
  assert.equal(
    git(target, 'diff', '--name-only', revision, 'HEAD', '--', 'key.mjs', 'transfer.mjs'),
    'transfer.mjs',
  )
  const comparison = await act('readMoveCheckout', { ...pins, task: key, attempt })
  assert.equal(comparison.recordedInTarget, 'missing')
  assert.equal(comparison.sourceInTarget, 'missing')
  assert.equal(comparison.target.revision, partial)
  const [choice] = comparison.requirements
  assert.equal(choice.base, base)
  assert.equal(choice.revision, revision)
  assert.deepEqual(choice.files, ['key.mjs', 'transfer.mjs'])
  const [end] = moveEvidenceOptions(task)
  assert.equal(end.kind, 'after')
  assert.ok(end.summary.includes(revision))
  // Opt in to one immutable observation only. No free-form move summary.
  const moveNote = { attempt, evidence: [end] }
  const move = {
    ...pins,
    id: key,
    key: id(),
    expectedStatus: 'interrupted',
    expectedTurnId: null,
    moveCommit: { attempt, revision, binding: choice.binding },
    moveNote,
    reviewedOutcomes: moveOutcomes(p, task, b.id, b.missionVersion, 'reassign', [end]).review,
  }

  await act('reassign', move)
  const retry = () => ({
    key: id(),
    task: key,
    expectedAssignmentVersion: view().tasks[0].assignmentVersion,
    expectedOwner: view().workers[1].missionVersion,
  })
  async function held(rev, differences) {
    await act('recheck', retry())
    await until(
      () =>
        view().tasks[0].waitReason?.includes('needs commit ' + revision.slice(0, 12)) &&
        !relay.projects[0].workers[1].run,
      'missing source ancestry',
    )
    const [saved] = db.load()[0].tasks
    assert.equal(saved.status, 'waiting')
    assert.equal(saved.moveCommit.revision, revision)
    assert.equal(saved.attempts.length, 1)
    assert.equal(saved.moveNote.evidence[0].summary, end.summary)
    const review = await act('reviewIntegration', { view: 'requirements', task: key })
    const [item] = review.targets[0].items
    assert.equal(item.status, 'missing')
    assert.deepEqual(item.differences, differences)
    assert.equal(head(target), rev)
    assert.equal(git(target, 'status', '--porcelain'), '')
    assert.equal(turns.length, 1)
  }
  await held(partial, [1])
  relay = boot()
  await act('reassign', move)
  await held(partial, [1])
  // Even matching content under a different parent isn't the required commit.
  git(target, 'cherry-pick', revision)
  const equivalent = head(target)
  assert.notEqual(equivalent, revision)
  await held(equivalent, [])
  git(target, 'merge', '--no-edit', '-q', revision)
  const merged = head(target)
  assert.notEqual(merged, revision)
  assert.equal(git(target, 'diff', '--name-only', equivalent, merged), '')
  assert.equal(turns.length, 1)
  const request = retry()
  await Promise.all([act('recheck', request), act('recheck', request)])
  const [restored] = relay.projects
  const [, recipient] = restored.workers
  await until(() => recipient.run?.turn, 'recipient turn')
  assert.deepEqual(
    turns.map((x) => x.threadId),
    [a.codex, recipient.codex],
  )
  const [, prompt] = turns
  assert.equal(prompt.cwd, target)
  assert.equal(prompt.input[0].text, job.title + '\n\n' + formatMoveNote(moveNote))
  const body = groupText(prompt.additionalContext)
  for (const line of [
    'Context: ' + job.context,
    'Expected result: ' + job.expected,
    'File scope: ' + job.files,
    'Your starting revision: ' + merged,
    'Checkout continuity is unverified',
    'Prior permissions do not transfer',
  ])
    assert.ok(body.includes(line), line)
  const wire = JSON.stringify(prompt)
  assert.doesNotMatch(
    wire,
    /PRIVATE_DRAFT|private instruction|private command|reviewedOutcomes|Attempt 1 start|targetIdentity|moveCommit/,
  )
  for (const field of [
    source,
    comparison.targetIdentity,
    choice.binding,
    attempt,
    a.codex,
    task.attempts[0].turn,
  ]) {
    assert.ok(field)
    assert.ok(!wire.includes(field))
  }
  // A deterministic stand-in reads only the approved expectation and the
  // receiving checkout. It never evaluates repository code or asks a model.
  const [, filename, json] = body.match(
    /^Expected result: Check coverage of these transfer key cases in (\S+): (.*)$/m,
  )
  assert.equal(filename, 'transfer.cases.json')
  const cases = JSON.parse(readFileSync(join(prompt.cwd, filename), 'utf8'))
  const missing = Object.entries(JSON.parse(json)).filter(([key, value]) => cases[key] !== value)
  assert.deepEqual(missing, [['   ', false]])
  recipient.run.output = 'Remaining test cases: ' + JSON.stringify(missing)
  await relay.finish(restored, recipient, { id: recipient.run.turn, status: 'completed' })
  await act('recheck', request)
  await act('reassign', move)
  const [done] = db.load()[0].tasks
  assert.equal(done.attempts.length, 2)
  assert.equal(done.moveCommit, undefined)
  assert.equal(done.moveNote, undefined)
  const received = done.attempts[1]
  assert.equal(received.before.revision, merged)
  assert.deepEqual(received.moveCommit, { attempt, revision, branch, base })
  assert.equal(received.status, 'completed')
  assert.equal(done.result, 'Remaining test cases: ' + JSON.stringify(missing))
  assert.equal(head(source), revision)
  assert.equal(head(target), merged)
  assert.equal(turns.length, 2)
})
