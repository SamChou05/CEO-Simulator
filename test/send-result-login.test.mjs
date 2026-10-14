import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { assignmentVersion } from '../server/assignment-version.mjs'
import { newTask } from '../server/assignments.mjs'
import { makeProject, Store } from '../server/store.mjs'
import { loginHost } from './helpers/login-host.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

test(
  'A persisted login hold permits result receipt replay but blocks new transfers until confirmation',
  { timeout: 40000 },
  async (t) => {
    const host = loginHost(t, 'send-result-login')
    const { boot, call, login, trace, waitForTurn } = host
    const source = makeProject('Source', temporaryRepository(t), 'main')
    const writer = { id: 'writer', name: 'Writer', chat: [] }
    source.workers.push(writer)
    const report = {
      ...newTask(source, writer, { title: 'Inspect' }),
      status: 'completed',
      result: 'Reviewed result',
      attempts: [{ id: 'run', worker: writer.id, turn: 'turn', status: 'completed', cwd: source.cwd }],
    }
    source.tasks.push(report)
    const store = new Store(host.db)
    try {
      store.save(source)
    } finally {
      store.close()
    }
    const { id: accountId } = await boot()
    const project = await call('open', { cwd: temporaryRepository(t) })
    const agent = (name, profile) => call('worker', { project, name, accountId: profile, role: 'Developer' })
    const first = await agent('Docs', accountId)
    const second = await agent('Review', accountId)
    await call('pauseWorker', { project, worker: first, paused: true, expectedRevision: 0 })
    const target = () => host.projectState(project)
    const prepare = async (to) => ({
      project: source.id,
      destination: project,
      to,
      key: randomUUID(),
      intent: randomUUID(),
      expectedOwner: (await target()).workers.find((w) => w.id === to).missionVersion,
      source: {
        task: report.id,
        attempt: 'run',
        worker: writer.id,
        version: assignmentVersion(report),
        digest: createHash('sha256').update(JSON.stringify(report.result)).digest('hex'),
        start: 0,
        end: report.result.length,
      },
      title: 'Check report',
      expected: 'Verify result',
      review: true,
      prior: [],
    })
    const send = (a) => call('sendResult', a)
    const accepted = await prepare(first)
    const receipt = await send(accepted)
    const fresh = await prepare(second)
    // A second SQLite connection observes any commits by the host, even
    // receipt or history writes that wouldn't show up in the queue.
    const checkHeld = async () => {
      const db = new DatabaseSync(host.db, { readOnly: true })
      try {
        const version = () => db.prepare('PRAGMA data_version').get().data_version
        const before = version()
        assert.ok(db.prepare('SELECT 1 FROM codex_login_holds WHERE account=?').get(accountId))
        assert.deepEqual(await send(accepted), receipt)
        assert.deepEqual(await send({ ...accepted, key: randomUUID() }), receipt)
        await assert.rejects(send(fresh), /Destination account check failed.*sign-in changed/)
        assert.equal(version(), before)
        assert.deepEqual(
          (await target()).tasks.filter((t) => t.handoff).map((t) => t.id),
          [receipt.task],
        )
        assert.equal(trace(), '')
      } finally {
        db.close()
      }
    }
    login('replacement')
    await call('reconnect')
    await checkHeld()
    const held = await boot()
    assert.ok(held.loginReview && held.accountChanged)
    await checkHeld()
    const independent = await agent('Independent')
    const other = await call('task', { project, worker: independent, title: 'Independent work' })
    await waitForTurn(project, other)
    login('original')
    await call('reconnect')
    await checkHeld()
    await call('confirmLogin', { accountId, expectedLoginReview: held.loginReview })
    const next = await send(fresh)
    await waitForTurn(project, next.task)
    assert.deepEqual(await send(fresh), next)
    assert.equal((await target()).tasks.find((t) => t.id === next.task).worker, second)
    assert.deepEqual(
      trace()
        .split('\n')
        .filter((line) => line.endsWith('turn/start')),
      ['original turn/start'],
    )
    assert.doesNotMatch(trace(), /replacement/)
  },
)
