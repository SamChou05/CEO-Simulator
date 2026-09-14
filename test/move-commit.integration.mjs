// Run with node --test test/move-commit.integration.mjs
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { isolated, until } from './helpers/codex-loopback.mjs'

// Keep the CLI home outside both disposable checkouts.
function worktrees(root) {
  const source = join(root, 'source')
  const target = join(root, 'receiver checkout')
  mkdirSync(source)
  const git = (cwd, args, input) =>
    execFileSync(
      'git',
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        ...args,
      ],
      { cwd, input, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1' } },
    ).trim()
  const from = (args, input) => git(source, args, input)
  const to = (...args) => git(target, args)
  from(['init', '--quiet', '--template=', '-b', 'main'])
  const version = (text, parent) => {
    const blob = from(['hash-object', '-w', '--stdin'], text)
    const tree = from(['mktree'], '100644 blob ' + blob + '\tfeature.txt\n')
    const sha = from(['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', text])
    from(['update-ref', 'refs/heads/main', sha])
    from(['read-tree', '--reset', '-u', sha])
    return sha
  }
  const base = version('base')
  const branch = 'codex/receiver'
  from(['worktree', 'add', '-q', '-b', branch, target])
  return { source, target, branch, base, to, change: () => version('requested feature', base) }
}

test(
  'Codex only starts the reassigned turn once the reviewed missing commit reaches its checkout',
  { timeout: 20000 },
  async (t) => {
    const pending = Promise.withResolvers()
    const { root, c, requests } = await isolated(t, (_, n) => {
      if (n === 1) return pending.promise
      if (n === 2) return 'Verified feature.'
      throw new Error('Unexpected additional model request')
    })
    t.after(() => pending.resolve('Stopped'))
    const { source, target, branch, base, to, change } = worktrees(root)
    const db = new Store(':memory:')
    t.after(() => db.close())
    const seed = makeProject('Release', source, 'main')
    seed.workers = [
      { id: 'A', name: 'Ada', role: 'Developer', chat: [] },
      { id: 'B', name: 'Bea', role: 'Developer', chat: [], cwd: target, branch },
    ]
    db.save(seed)
    const turns = []
    c.on('event', ({ method, params }) => {
      if (method === 'turn/started') turns.push(params.threadId)
    })
    const relay = new Coordinator(db, c)
    const [p] = relay.projects
    const view = () => relay.snapshot().projects[0]
    const act = (type, data) => relay.action({ type, project: p.id, key: id(), ...data })
    const key = await act('task', { worker: 'A', title: 'Verify feature' })
    await until(() => requests.length === 1 && p.workers[0].run?.turn, 'source turn')
    const revision = change()
    await act('interrupt', { worker: 'A', expectedTurnId: p.workers[0].run.turn })
    await until(() => p.tasks[0].status === 'interrupted' && !p.workers[0].run, 'confirmed interruption')
    pending.resolve('Stopped')
    const {
      tasks: [task],
      workers: [from, toWorker],
    } = view()
    const attempt = task.attempts[0].id
    const selection = {
      worker: toWorker.id,
      expectedWorker: from.id,
      expectedOwner: toWorker.missionVersion,
      expectedAssignmentVersion: task.assignmentVersion,
    }
    const review = await act('readMoveCheckout', { ...selection, task: key, attempt })
    assert.equal(review.recordedInTarget, 'missing')
    const [choice] = review.requirements
    assert.equal(choice.revision, revision)
    assert.deepEqual(choice.files, ['feature.txt'])
    const move = {
      ...selection,
      key: id(),
      id: key,
      expectedStatus: 'interrupted',
      expectedTurnId: null,
      moveCommit: { attempt, revision, binding: choice.binding },
    }
    await act('reassign', move)
    const recheck = () => ({
      key: id(),
      task: key,
      expectedAssignmentVersion: view().tasks[0].assignmentVersion,
      expectedOwner: view().workers[1].missionVersion,
    })
    assert.equal(p.tasks[0].status, 'waiting')
    await act('recheck', recheck())
    await until(
      () => p.tasks[0].waitReason?.includes('needs commit') && !p.workers[1].run,
      'missing commit hold',
    )
    const held = db.load()[0].tasks[0]
    assert.equal(held.worker, 'B')
    assert.equal(held.moveCommit.revision, revision)
    assert.equal(held.attempts.length, 1)
    assert.equal(to('rev-parse', 'HEAD'), base)
    assert.deepEqual(turns, [from.codex])
    assert.equal(requests.length, 1)

    to('merge', '--ff-only', revision)
    const retry = recheck()
    await Promise.all([act('recheck', retry), act('recheck', retry)])
    await until(() => p.tasks[0].status === 'completed', 'recipient completion')
    await act('reassign', move)
    await act('recheck', retry)
    const saved = db.load()[0]
    const [done] = saved.tasks
    assert.equal(done.attempts.length, 2)
    assert.equal(done.moveCommit, undefined)
    const recipient = done.attempts[1]
    assert.equal(recipient.status, 'completed')
    assert.equal(recipient.worker, 'B')
    assert.equal(recipient.cwd, target)
    assert.equal(recipient.before.revision, revision)
    assert.deepEqual(recipient.moveCommit, { attempt, revision, branch, base })
    assert.deepEqual(
      turns,
      saved.workers.map((w) => w.codex),
    )
    const { thread } = await c.rpc('thread/read', { threadId: turns[1], includeTurns: true })
    assert.equal(thread.cwd, target)
    assert.equal(thread.turns.length, 1)
    assert.equal(thread.turns[0].id, recipient.turn)
    assert.equal(requests.length, 2)
    assert.match(JSON.stringify(requests[1].input), /Verify feature/)
  },
)
