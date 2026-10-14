import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { devNull, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'
import { until } from './helpers/codex-loopback.mjs'
import { detailsPage } from './helpers/details-page.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

async function transfer(t, withdraw = false) {
  const source = temporaryRepository(t)
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-move-decision-')))
  const target = join(root, 'receiving checkout')
  const author = ['-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid']
  const git = (cwd, ...args) =>
    execFileSync('git', ['-c', 'core.hooksPath=' + devNull, ...author, ...args], {
      cwd,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1' },
    }).trim()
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
  commit('Base')
  const branch = 'codex/release'
  git(source, 'worktree', 'add', '-q', '-b', branch, target)
  const seed = makeProject('Guide', source, 'main')
  seed.workers = [
    { id: 'A', name: 'Ada', chat: [], role: 'Author', skin: 0 },
    { id: 'B', name: 'Bea', chat: [], role: 'Reviewer', skin: 1, cwd: target, branch },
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
  const decision = await act('note', { text: 'ORIGINAL_TERMS', decision: true })
  const pin = (revision) => ({ id: decision, revision })
  const key = await act('task', { decisionRefs: [pin(1)], worker: 'A', title: 'Check guide' })
  const [p] = relay.projects
  const [a] = p.workers
  await until(() => a.run?.turn, 'source turn')
  const revision = commit('Draft release')
  await relay.finish(p, a, { id: a.run.turn, status: 'interrupted' })
  const {
    tasks: [task],
    workers: [, b],
  } = view()
  assert.deepEqual(task.attempts[0].decisionRefs, [pin(1)])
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

  await act('reassign', {
    ...pins,
    id: key,
    expectedStatus: 'interrupted',
    expectedTurnId: null,
    moveCommit: { attempt, revision, binding: choice.binding },
  })
  const current = () => view().tasks[0]
  const recheck = () =>
    act('recheck', {
      task: key,
      expectedAssignmentVersion: current().assignmentVersion,
      expectedOwner: view().workers[1].missionVersion,
    })
  await recheck()
  await until(() => p.tasks[0].waitReason?.includes('needs commit') && !p.workers[1].run, 'missing commit')
  await act('note', { id: decision, expectedRevision: 1, text: 'REVIEWED_TERMS' })
  if (withdraw) await act('deleteNote', { id: decision, expectedRevision: 2 })
  const restart = () => {
    relay = boot()
  }
  restart()
  const issue = () =>
    view().issues.find(
      (i) => i.task === key && i.worker === b.id && i.kind === 'decision change' && !i.closed,
    )
  function waiting() {
    const row = current()
    assert.equal(row.status, 'waiting')
    assert.equal(row.worker, b.id)
    assert.equal(row.moveCommit.revision, revision)
    assert.equal(row.attempts.length, 1)
    assert.equal(turns.length, 1)
  }
  waiting()
  assert.deepEqual(current().decisionRefs, [pin(1)])
  assert.match(issue().reason, withdraw ? /withdrawn/ : /v1 to v2/)
  const integrate = () => git(target, 'merge', '--ff-only', '-q', revision)
  const snapshot = () => relay.snapshot()
  return { act, current, waiting, recheck, integrate, restart, issue, pin, revision, turns, snapshot }
}

for (const withdrawn of [false, true]) {
  const mode = withdrawn ? 'withdrawn decision' : 'missing commit'
  test('an early recheck cannot bypass a ' + mode + ' across restarts', async (t) => {
    const f = await transfer(t, withdrawn)
    if (withdrawn) f.integrate()
    await f.recheck()
    f.restart()
    f.waiting()
    assert.equal(f.current().waitReason, undefined)
    const confirmation = f.act('confirmDecision', {
      ...f.pin(withdrawn ? 3 : 2),
      previousRevision: 1,
      task: f.current().id,
      expectedAssignmentVersion: f.current().assignmentVersion,
    })
    if (withdrawn) {
      await assert.rejects(confirmation, /withdrawn/)
      assert.match(f.issue().reason, /withdrawn/)
    } else {
      await confirmation
      await until(() => f.current().waitReason?.includes('needs commit'), 'commit hold after review')
      assert.equal(f.issue(), undefined)
      assert.deepEqual(f.current().decisionRefs, [f.pin(2)])
    }
    f.waiting()
  })
}

// Forward only the requests emitted by the actual detail panel, then show
// the Coordinator's updated snapshot. The simulated transport records starts.
test('Task details keeps commit and decision review independent at 320px', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 568 })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const events = () => page.evaluate(() => window.events.splice(0))
  const commit = page.getByRole('region', { name: 'Required commit' })
  const body = page.locator('.rd-body')
  for (const order of ['code first', 'decision first', 'withdrawn'])
    await t.test(order, async (t) => {
      const f = await transfer(t, order === 'withdrawn')
      const task = f.current().id
      async function show() {
        const snapshot = f.snapshot()
        await page.evaluate(
          (args) => window.show(args),
          [snapshot.projects[0], { kind: 'task', id: task }, snapshot],
        )
        assert.ok(
          await body.evaluate(
            (b) => b.scrollWidth <= b.clientWidth && document.documentElement.scrollWidth <= innerWidth,
          ),
        )
        assert.ok((await commit.innerText()).includes(f.revision))
      }
      async function apply(name, type) {
        await button(name).press('Enter')
        const calls = await events()
        assert.equal(calls.length, 1)
        assert.equal(calls[0].type, type)
        const data = { ...calls[0].data, key: id() }
        assert.equal(data.expectedAssignmentVersion, f.current().assignmentVersion)
        await f.act(type, data)
        if (type === 'confirmDecision') await f.act(type, data)
      }
      await show()
      assert.match(await body.innerText(), /Pinned v1/)
      assert.match(await body.innerText(), /waits for decision review/)
      assert.ok(await button('Recheck code').isEnabled())
      await button('Inspect code prerequisites').press('Enter')
      assert.deepEqual(await events(), [{ kind: 'codeReview', tab: 'consumer', id: task }])
      if (order === 'withdrawn') {
        assert.match(await body.innerText(), /Withdrawn v3/)
        assert.equal(await button('Use v3').count(), 0)
        await button('Edit').press('Enter')
        await page.getByRole('checkbox', { name: /Withdrawn/ }).press('Space')
        await apply('Save changes', 'editTask')
        f.waiting()
        assert.deepEqual(f.current().decisionRefs, [])
        return
      }
      assert.match(await body.innerText(), /Current v2/)
      assert.ok(await button('Use v2').isEnabled())
      if (order === 'code first') {
        f.integrate()
        await apply('Recheck code', 'recheck')
        f.restart()
        f.waiting()
        await show()
        assert.match(await body.innerText(), /Commit verification pending/)
        assert.equal(await button('Recheck code').count(), 0)
        await apply('Use v2', 'confirmDecision')
      } else {
        await apply('Use v2', 'confirmDecision')
        f.restart()
        f.waiting()
        await show()
        assert.match(await body.innerText(), /Pinned v2/)
        assert.doesNotMatch(await body.innerText(), /Commit verification pending/)
        f.integrate()
        await apply('Recheck code', 'recheck')
      }
      await until(() => f.current().attempts[1]?.turn, 'receiving turn')
      assert.equal(f.turns.length, 2)
      const second = f.current().attempts[1]
      assert.equal(second.worker, 'B')
      assert.deepEqual(second.decisionRefs, [f.pin(2)])
      assert.equal(second.before.revision, f.revision)
      assert.equal(second.moveCommit.revision, f.revision)
      assert.match(groupText(f.turns[1].additionalContext), /REVIEWED_TERMS/)
      assert.doesNotMatch(JSON.stringify(f.turns[1]), /ORIGINAL_TERMS/)
    })
  assert.deepEqual(errors, [])
})
