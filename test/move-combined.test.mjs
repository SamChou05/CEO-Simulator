import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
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

test('reviewed actions and selected history survive restart behind a required commit and dispatch once', async (t) => {
  const source = temporaryRepository(t)
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-combined-')))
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
  const commit = (text) => {
    writeFileSync(join(source, 'guide.txt'), text)
    git(source, 'add', 'guide.txt')
    git(source, 'commit', '-qm', text)
    return git(source, 'rev-parse', 'HEAD')
  }
  let db
  t.after(() => {
    db?.close()
    rmSync(root, { recursive: true, force: true })
  })
  const base = commit('Base')
  const branch = 'codex/release'
  git(source, 'worktree', 'add', '-q', '-b', branch, target)
  const seed = makeProject('Guide', source, 'main')
  seed.workers = [
    { id: 'A', name: 'Ada', chat: [], instructions: 'private instruction' },
    { id: 'B', name: 'Bea', chat: [], cwd: target, branch },
  ]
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
  const key = await act('task', { worker: 'A', title: 'Check guide' })
  const [p] = relay.projects
  const [a] = p.workers
  await until(() => a.run?.turn, 'source turn')
  const revision = commit('Draft release')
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
  const attempt = task.attempts[0].id
  const pins = {
    worker: b.id,
    expectedWorker: a.id,
    expectedOwner: b.missionVersion,
    expectedAssignmentVersion: task.assignmentVersion,
  }
  const comparison = await act('readMoveCheckout', { ...pins, task: key, attempt })
  const choice = comparison.requirements.find((row) => row.revision === revision)
  assert.deepEqual(choice.files, ['guide.txt'])
  const [end, start] = moveEvidenceOptions(task)
  assert.ok(end.summary.includes(revision))
  assert.ok(start.summary.includes(base))
  const moveNote = { attempt, evidence: [end], caution: 'Verify publication before repeating it.' }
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
  await assert.rejects(act('reassign', { ...move, reviewedOutcomes: undefined }), /unconfirmed actions/)
  await assert.rejects(
    act('reassign', { ...move, moveNote: { ...moveNote, evidence: [start] } }),
    /unconfirmed actions/,
  )
  // A real edit in the receiving checkout supersedes the original comparison
  // even when the selected revision and action evidence are still current.
  const local = join(target, 'local-draft.txt')
  writeFileSync(local, 'Local changes')
  await assert.rejects(act('reassign', move), /checkout changed/)
  rmSync(local)
  assert.equal(view().tasks[0].worker, 'A')
  await act('reassign', move)
  const retry = () => ({
    key: id(),
    task: key,
    expectedAssignmentVersion: view().tasks[0].assignmentVersion,
    expectedOwner: view().workers[1].missionVersion,
  })
  assert.equal(view().tasks[0].status, 'waiting')
  await act('recheck', retry())
  await until(() => p.tasks[0].waitReason?.includes('needs commit') && !p.workers[1].run, 'commit hold')
  assert.equal(turns.length, 1)
  relay = boot()
  const [held] = view().tasks
  assert.equal(held.worker, 'B')
  assert.equal(held.moveCommit.revision, revision)
  assert.equal(held.moveNote.evidence[0].summary, end.summary)
  assert.equal(held.attempts[0].unconfirmed.length, 1)
  assert.equal(git(target, 'rev-parse', 'HEAD'), base)
  await act('reassign', move)
  await assert.rejects(act('reassign', { ...move, reviewedOutcomes: undefined }), /different action/)
  await assert.rejects(
    act('recheck', { ...retry(), expectedAssignmentVersion: task.assignmentVersion }),
    /assignment changed/,
  )
  assert.equal(turns.length, 1)
  git(target, 'merge', '--ff-only', '-q', revision)
  const stale = retry()
  relay.projects[0].workers[1].role = 'Release reviewer'
  assert.equal(stale.expectedAssignmentVersion, retry().expectedAssignmentVersion)
  await assert.rejects(act('recheck', stale), /receiving agent changed/)
  await assert.rejects(act('recheck', { ...retry(), expectedOwner: undefined }), /receiving agent changed/)
  assert.equal(view().tasks[0].status, 'waiting')
  assert.equal(turns.length, 1)
  const request = retry()
  await Promise.all([act('recheck', request), act('recheck', request)])
  const [restored] = relay.projects
  const [, recipient] = restored.workers
  await until(() => recipient.run?.turn, 'recipient turn')
  assert.equal(turns.length, 2)
  const [, prompt] = turns
  assert.equal(prompt.threadId, recipient.codex)
  assert.equal(prompt.cwd, target)
  assert.equal(prompt.input[0].text, task.title + '\n\n' + formatMoveNote(moveNote))
  assert.match(groupText(prompt.additionalContext), /Prior permissions do not transfer/)
  assert.doesNotMatch(
    JSON.stringify(prompt),
    /private command|private instruction|reviewedOutcomes|Attempt 1 start/,
  )
  await relay.finish(restored, recipient, { id: recipient.run.turn, status: 'completed' })
  await act('recheck', request)
  await act('reassign', move)
  const [done] = db.load()[0].tasks
  assert.equal(done.attempts.length, 2)
  assert.equal(done.moveNote, undefined)
  assert.equal(done.moveCommit, undefined)
  const [, received] = done.attempts
  assert.equal(received.before.revision, revision)
  assert.equal(received.moveCommit.attempt, attempt)
  assert.equal(received.moveNote.worker, 'B')
  assert.equal(received.status, 'completed')
  assert.equal(turns.length, 2)
})
