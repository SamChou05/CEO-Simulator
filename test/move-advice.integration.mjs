// Installed Codex, two disposable profiles, scripted loopback only.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { copyFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Codex } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { isolated, until } from './helpers/codex-loopback.mjs'
import { activeMarker, providerGroup } from './helpers/context-groups.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

// Load the browser's actual recommendation code without running a UI server.
const {
  outputFiles: [bundle],
} = await build({
  entryPoints: [fileURLToPath(new URL('../src/details/moveAdvice.ts', import.meta.url))],
  write: false,
  format: 'esm',
  bundle: true,
  minify: true,
})
const { moveAdvice } = await import(
  'data:text/javascript;base64,' + Buffer.from(bundle.contents).toString('base64')
)

// The unauthenticated loopback deliberately has no ChatGPT catalog. Project
// only the installed CLI's own configured model and advertised effort levels.
async function exposeModel(client) {
  const { config } = await client.rpc('config/read', {})
  assert.equal(config.model_provider, 'relay_mock')
  const { data } = await client.rpc('model/list', { limit: 100 })
  const model = data.find((m) => !m.hidden && m.model === config.model)
  assert.ok(model)
  client.accountDefault = model.model
  client.models = [
    {
      id: model.model,
      name: model.displayName,
      defaultEffort: model.defaultReasoningEffort,
      efforts: model.supportedReasoningEfforts.map((e) => e.reasoningEffort),
    },
  ]
}

async function disconnect(client) {
  const offline = once(client, 'offline')
  client.close()
  await offline
}

test(
  'a reviewed file assignment waits for the suggested account and starts there only once',
  { timeout: 25000 },
  trial(false),
)
test(
  'an explicit idle alternative on the approved account starts once without charging the primary',
  { timeout: 25000 },
  trial(true),
)

function trial(alternative) {
  return async (t) => {
    const title = 'Review the account guide'
    const files = 'docs/accounts.md'
    const reply = Promise.withResolvers()
    const { root, c, requests } = await isolated(t, () => reply.promise)
    const home = join(root, 'work-home')
    mkdirSync(home)
    copyFileSync(join(root, 'config.toml'), join(home, 'config.toml'))
    const work = new Codex({ home })
    const order = [
      { id: 'default', name: 'Default' },
      { id: 'work', name: 'Work' },
    ]
    const pool = new CodexPool([
      { ...order[0], client: c },
      { ...order[1], client: work },
    ])
    const cwd = temporaryRepository(t)
    const db = new Store(join(cwd, '.git', 'trial.sqlite'))
    t.after(() => db.close())
    db.save(makeProject('Guide', cwd, 'main'))
    try {
      await pool.connect()
      assert.notEqual(c.proc.pid, work.proc.pid)
      for (const client of [c, work]) await exposeModel(client)
      const starts = []
      pool.on('event', ({ method, params }) => {
        if (method === 'turn/started') starts.push([params.threadId, params.turn.id])
      })
      const coordinator = new Coordinator(db, pool)
      const [p] = coordinator.projects
      const act = (type, data) => coordinator.action({ type, project: p.id, key: id(), ...data })
      // Pin both settings explicitly. A disconnect must not change the
      // assignment's reviewed model or depend on an unavailable default.
      const profile = { role: 'Docs', model: work.accountDefault, effort: 'medium' }
      const original = await act('worker', { ...profile, name: 'Ada' })
      const primary = await act('worker', { ...profile, name: 'Bea', accountId: 'work' })
      const target = alternative
        ? await act('worker', { ...profile, name: 'Cy', accountId: 'work' })
        : primary
      await disconnect(c)
      const key = await act('task', { title, files: 'docs/old.md', worker: original, review: false })
      function review() {
        const snapshot = coordinator.snapshot()
        const [project] = snapshot.projects
        const [task] = project.tasks
        return { task, advice: moveAdvice(project, task, snapshot, Date.now()) }
      }
      function queued(owner) {
        const [saved] = db.load()
        assert.equal(saved.tasks.length, 1)
        const [row] = saved.tasks
        assert.deepEqual([row.id, row.worker, row.files, row.status], [key, owner, files, 'queued'])
        assert.equal(row.attempts?.length ?? 0, 0)
        assert.ok(p.workers.every((w) => !w.run))
        assert.deepEqual([requests.length, starts.length], [0, 0])
      }
      assert.equal(review().advice, undefined)
      await act('accountRecommendations', { order, expectedRevision: 0 })
      function select(advice) {
        assert.equal(advice.suggestion?.to.id, primary)
        if (!alternative) return advice.suggestion
        const { agents } = advice.rows.find((row) => row.id === 'work')
        assert.ok(Array.isArray(agents), 'Expected individual choices on the Work profile')
        assert.equal(agents.find((a) => a.to.id === primary)?.choice, advice.suggestion)
        const other = agents.find((a) => a.to.id === target)
        assert.ok(other?.choice && !other.wait)
        assert.notEqual(other.choice.stamp, advice.suggestion.stamp)
        return other.choice
      }
      const earlier = review()
      const prior = select(earlier.advice)
      await act('editTask', {
        id: key,
        title,
        files,
        worker: original,
        expectedAssignmentVersion: earlier.task.assignmentVersion,
      })
      const { task, advice } = review()
      const choice = select(advice)
      assert.ok(choice, JSON.stringify(advice))
      assert.deepEqual(
        advice.rows.map((row) => row.id),
        ['default', 'work'],
      )
      assert.match(advice.rows[0].detail, /offline/i)
      assert.equal(choice.to.id, target)
      assert.match(choice.account, /work/i)
      assert.ok(choice.reason.includes(profile.model))
      assert.match(choice.reason, /medium/i)
      assert.match(choice.reason, /quota unchecked/i)
      assert.match(choice.reason, /provider permissions unknown/i)
      assert.notEqual(choice.stamp, prior.stamp)
      assert.ok(choice.stamp)
      assert.equal(select(review().advice).stamp, choice.stamp)
      queued(original)
      // Prepare the usual Task detail action while Work is available. Only
      // this explicit choice may move the task, even if Work drops in flight.
      const move = {
        key: id(),
        id: task.id,
        worker: choice.to.id,
        expectedOwner: choice.to.missionVersion,
        expectedWorker: task.worker,
        expectedAssignmentVersion: task.assignmentVersion,
        expectedStatus: task.status,
        expectedTurnId: null,
      }
      await assert.rejects(
        act('reassign', { ...move, key: id(), expectedAssignmentVersion: earlier.task.assignmentVersion }),
        /assignment changed/i,
      )
      await disconnect(work)
      const offline = review().advice
      assert.equal(offline?.suggestion, undefined)
      assert.ok(!offline?.rows.some((row) => row.agents?.some((agent) => agent.choice)))
      queued(original)
      assert.equal(await act('reassign', move), key)
      queued(target)
      await c.connect()
      queued(target)
      assert.equal(await act('reassign', move), key)
      queued(target)
      await work.connect()
      await until(() => starts.length === 1 && requests.length === 1, 'Work turn')
      assert.equal(await act('reassign', move), key)
      assert.equal(review().advice, undefined)
      reply.resolve('Guide reviewed.')
      await until(
        () => p.tasks[0].status === 'completed' && !p.workers.some((w) => w.run),
        'review completed',
      )
      assert.equal(await act('reassign', move), key)
      const [saved] = db.load()
      const [done] = saved.tasks
      const worker = saved.workers.find((w) => w.id === target)
      assert.equal(done.attempts.length, 1)
      const [attempt] = done.attempts
      assert.deepEqual(
        [done.worker, done.result, attempt.accountId, attempt.worker, attempt.cwd],
        [target, 'Guide reviewed.', 'work', target, cwd],
      )
      assert.equal(pool.accountOf(worker.codex), 'work')
      assert.deepEqual(starts, [[worker.codex, attempt.turn]])
      assert.equal(saved.usage.roots['task:' + key].total, 1)
      assert.deepEqual(Object.keys(saved.usage.workers), ['worker:' + target])
      if (alternative) {
        const idle = saved.workers.find((w) => w.id === primary)
        assert.ok(!idle.run && !idle.chat.length)
      }
      assert.equal(requests.length, 1)
      assert.doesNotMatch(
        JSON.stringify(requests),
        /docs\/old\.md|Quota unchecked|Provider permissions unknown/,
      )
      const [{ input, model, reasoning }] = requests
      assert.deepEqual([model, reasoning.effort], [profile.model, profile.effort])
      const marker = activeMarker(input)
      assert.deepEqual([marker.worker, marker.task, marker.attempt], [target, key, attempt.id])
      assert.equal(input.findLast((row) => row.role === 'user').content.at(-1).text, title)
      const parts = input
        .filter((row) => row.role === 'developer')
        .flatMap((row) => row.content.map((p) => p.text))
      const body = providerGroup(parts, 'relayBody', marker.groups.relayBody)
      assert.equal(body.match(/^File scope: (.+)$/m)[1], files)
    } finally {
      reply.resolve('Stopped.')
      const exits = [c, work].filter((client) => client.proc).map((client) => once(client.proc, 'exit'))
      pool.close()
      await Promise.all(exits)
    }
  }
}
