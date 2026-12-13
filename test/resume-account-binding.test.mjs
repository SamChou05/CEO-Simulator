import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

function fixture(t, client, { accountId, codex = 'thread', stop } = {}) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Resume', '/fixture', 'main')
  const worker = 'A'
  const status = stop ? 'interrupted' : 'failed'
  const attempt = {
    id: 'run',
    worker,
    accountId,
    cwd: p.cwd,
    turn: 'turn',
    status,
    recovery: { thread: codex },
  }
  p.workers.push({ id: worker, name: 'Ada', accountId, codex, chat: [] })
  p.tasks.push({ id: 'job', worker, title: 'Build', deps: [], status, attempts: [attempt] })
  p.issues.push({ id: 'issue', worker, task: 'job', kind: status, at: 1, title: 'Check build', stop })
  db.save(p)
  const c = new Coordinator(db, client)
  const resume = (action) => c.action({ project: p.id, key: id(), expectedAttemptId: 'run', ...action })
  return { db, resume, project: c.projects[0] }
}

const task = { type: 'resume', id: 'job' }
const inbox = { type: 'resolve', id: 'issue', answer: 'Resume' }

for (const action of [task, inbox]) {
  test(action.type + ' checks the provider before and after the uncertain stop probe', async (t) => {
    const calls = []
    const client = Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      provider: 'claude',
      async rpc(method) {
        calls.push(method)
        this.provider = 'claude'
        throw new Error('History unavailable')
      },
    })
    const { db, resume } = fixture(t, client, { stop: { attempt: 'run', turn: 'turn', thread: 'thread' } })
    const before = db.load()
    await assert.rejects(resume(action), /provider/)
    assert.deepEqual(calls, [])
    client.provider = 'codex'
    await assert.rejects(resume(action), /provider/)
    assert.deepEqual(calls, ['thread/read'])
    assert.deepEqual(db.load(), before)
  })
}

test('a configured offline account can queue Resume only with the original thread and account', async (t) => {
  const pool = new CodexPool([
    { id: 'default', name: 'Default', client: new EventEmitter() },
    { id: 'work', name: 'Work', client: new EventEmitter() },
  ])
  const codex = 'acct:work:' + Buffer.from('thread').toString('base64url')
  const { db, resume, project } = fixture(t, pool, { accountId: 'work', codex })
  const before = db.load()
  const [worker] = project.workers
  worker.codex = 'thread'
  await assert.rejects(resume(task), /thread/)
  worker.codex = 'acct:work:' + Buffer.from('other').toString('base64url')
  await assert.rejects(resume(inbox), /thread/)
  worker.codex = codex
  const [attempt] = project.tasks[0].attempts
  delete attempt.accountId
  await assert.rejects(resume(task), /account/)
  attempt.accountId = 'work'
  attempt.provider = 'claude'
  await assert.rejects(resume(inbox), /account/)
  delete attempt.provider
  assert.deepEqual(db.load(), before)
  await resume(inbox)
  const [saved] = db.load()
  assert.equal(saved.tasks[0].status, 'queued')
  assert.equal(saved.tasks[0].attempts.length, 1)
  assert.equal(saved.issues[0].closed, 'Resume')
})
