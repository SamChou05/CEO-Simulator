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
import { activeMarker } from './helpers/context-groups.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const {
  outputFiles: [bundle],
} = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('..', import.meta.url)),
    contents: `
    export {ownerSuggestion} from './src/missions/ownerSuggestion'
    export {accountPinKey} from './src/missions/useDraftAccountPins'
  `,
  },
  write: false,
  format: 'esm',
  bundle: true,
  minify: true,
})
const { ownerSuggestion, accountPinKey } = await import(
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

test(
  'only the unpinned stage switches accounts, then one launch survives replay and queue resume',
  { timeout: 25000 },
  async (t) => {
    const titles = ['Check the glossary', 'Check the release notes']
    const results = ['Glossary checked.', 'Release notes checked.']
    const workReply = Promise.withResolvers()
    const { root, c, requests } = await isolated(t, ({ input }) => {
      const title = input.findLast((row) => row.role === 'user').content[0].text
      const n = titles.indexOf(title)
      assert.notEqual(n, -1)
      assert.ok(JSON.stringify(input).includes('private-stage-' + n))
      assert.ok(!JSON.stringify(input).includes('private-stage-' + (1 - n)))
      return n === 1 ? workReply.promise : results[n]
    })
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
    const db = new Store(join(cwd, '.git', 'test.sqlite'))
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
      const act = (type, fields) => coordinator.action({ type, project: p.id, key: id(), ...fields })
      const a = await act('worker', { name: 'Ava', role: 'Docs' })
      const b = await act('worker', { name: 'Bea', role: 'Docs', accountId: 'work' })
      await act('accountRecommendations', { order, expectedRevision: 0 })
      await act('pauseWorker', { worker: a, paused: true, expectedRevision: 0 })
      const original = titles.map((title, n) => ({
        id: 'step-' + n,
        worker: a,
        title,
        context: 'private-stage-' + n,
        files: 'part' + n + '.md',
        review: false,
        expected: '',
        deps: [],
        codeDeps: [],
      }))
      const review = () => {
        const snapshot = coordinator.snapshot()
        const project = snapshot.projects[0]
        const owner = project.workers.find((w) => w.id === a)
        const pins = [accountPinKey(p.id, original[0].id, owner)]
        return ownerSuggestion(project, snapshot, owner, original, [1, 2], pins, Date.now())
      }
      const suggestion = review()
      assert.ok(suggestion, 'No compatible alternative for the paused queue')
      assert.deepEqual([suggestion.from.id, suggestion.to.id, suggestion.stages], [a, b, [2]])
      const fresh = review()
      assert.equal(fresh.stamp, suggestion.stamp)
      const steps = original.map((s, i) => (fresh.stages.includes(i + 1) ? { ...s, worker: fresh.to.id } : s))
      assert.deepEqual(
        original.map((s) => s.worker),
        [a, a],
      )
      const expectedOwners = [fresh.from, fresh.to].map((w) => ({ id: w.id, version: w.missionVersion }))
      const launch = { missionId: id(), goal: 'Check release docs', steps, expectedOwners }
      assert.deepEqual([p.tasks.length, requests.length, starts.length], [0, 0, 0])
      const stale = [expectedOwners[0], { ...expectedOwners[1], version: 'stale' }]
      await assert.rejects(act('launchMission', { ...launch, expectedOwners: stale }), /owner|agent/i)
      assert.deepEqual([p.tasks.length, requests.length, starts.length], [0, 0, 0])
      assert.equal(await act('launchMission', launch), launch.missionId)
      const tasks = () => p.missions[0].steps.map((s) => p.tasks.find((task) => task.id === s.task))
      await until(() => requests.length === 1 && starts.length === 1, 'Work request in flight')
      // A retry can have a fresh HTTP key but must resolve the same mission.
      assert.equal(await act('launchMission', launch), launch.missionId)
      assert.deepEqual(
        tasks().map((task) => task.status),
        ['queued', 'working'],
      )
      workReply.resolve(results[1])
      await until(() => tasks()[1].status === 'completed', 'switched task to finish on Work')
      assert.deepEqual(
        tasks().map((task) => [task.worker, task.status]),
        [
          [a, 'queued'],
          [b, 'completed'],
        ],
      )
      assert.equal(await act('launchMission', launch), launch.missionId)
      assert.deepEqual([requests.length, starts.length], [1, 1])
      assert.equal(pool.accountOf(starts[0][0]), 'work')
      await act('pauseWorker', { worker: a, paused: false, expectedRevision: 1 })
      await until(() => tasks()[0].status === 'completed', 'pinned task to finish on Default')
      assert.equal(await act('launchMission', launch), launch.missionId)
      const [saved] = db.load()
      assert.deepEqual(
        [saved.missions.length, saved.tasks.length, requests.length, starts.length],
        [1, 2, 2, 2],
      )
      assert.ok(!saved.issues.some((issue) => !issue.closed))
      for (const [n, step] of saved.missions[0].steps.entries()) {
        assert.equal(step.id, original[n].id)
        const task = saved.tasks.find((task) => task.id === step.task)
        const worker = saved.workers.find((w) => w.id === task.worker)
        const account = order[n].id
        assert.equal(worker.id, [a, b][n])
        assert.equal(worker.accountId ?? 'default', account)
        assert.equal(pool.accountOf(worker.codex), account)
        assert.equal(task.attempts.length, 1)
        const [attempt] = task.attempts
        assert.equal(attempt.accountId ?? 'default', account)
        assert.deepEqual(starts[1 - n], [worker.codex, attempt.turn])
        const marker = activeMarker(requests[1 - n].input)
        assert.deepEqual([marker.task, marker.attempt], [task.id, attempt.id])
        assert.equal(task.result, results[n])
        assert.equal(saved.usage.roots['task:' + task.id].total, 1)
        const { thread } = await pool
          .forAccount(account)
          .rpc('thread/read', { threadId: worker.codex, includeTurns: true })
        assert.deepEqual(
          thread.turns.map((turn) => turn.id),
          [attempt.turn],
        )
      }
    } finally {
      workReply.resolve('Stopped.')
      const exits = [c, work].filter((client) => client.proc).map((client) => once(client.proc, 'exit'))
      pool.close()
      await Promise.all(exits)
    }
  },
)
