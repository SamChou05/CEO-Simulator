// An installed Codex app-server, three disposable repositories and a local
// model endpoint. No user workspace, credentials or real model calls.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id } from '../server/store.mjs'
import { capacityBaseline } from './helpers/capacity-baseline.mjs'
import { isolated, until } from './helpers/codex-loopback.mjs'

test(
  'ten threads in three repositories share capacity and resume once per assignment',
  { timeout: 30000 },
  async (t) => {
    const first = Promise.withResolvers()
    const second = Promise.withResolvers()
    // Matched threads need identical answers in their follow-up histories.
    const answers = new Map()
    const { c, root, requests } = await isolated(t, async (body, n) => {
      if (n === 1) await first.promise
      if (n === 2) await second.promise
      const title = body.input.findLast((item) => item.role === 'user').content.at(-1).text
      if (!answers.has(title)) answers.set(title, 'Complete ' + n)
      return answers.get(title)
    })
    const db = new Store(':memory:')
    t.after(() => db.close())
    let baseline
    const relay = new Coordinator(db, c, () => baseline?.observe())
    const act = (type, data) => relay.action({ type, key: id(), ...data })
    const assignments = []
    for (const [name, count] of [
      ['API', 4],
      ['Web', 3],
      ['QA', 3],
    ]) {
      const cwd = join(root, name)
      execFileSync('git', ['init', '--quiet', '-b', 'main', cwd])
      const project = await act('open', { cwd })
      for (let i = 1; i <= count; i++) {
        const worker = await act('worker', { project, role: 'Engineer', name: name + i })
        assignments.push({ project, worker, title: 'Assignment ' + name + i })
      }
    }
    const live = () => relay.projects.filter((p) => !p.demo)
    const ready = () => relay.snapshot().projects.flatMap((p) => p.usage.waits.filter((w) => w.workspace))
    const tasks = () => live().flatMap((p) => p.tasks)
    const cap = (limit, expectedRevision) => act('workspaceCapacity', { limit, expectedRevision })
    try {
      await cap(1, 0)
      baseline = capacityBaseline(relay, c, assignments, requests)
      for (const a of assignments) await act('task', a)
      await until(() => requests.length === 1, 'first reserved turn')
      assert.equal(ready().length, 9)
      assert.match(JSON.stringify(requests[0].input), /Assignment API1/)
      await cap(2, 1)
      await until(() => requests.length === 2, 'second repository')
      assert.match(JSON.stringify(requests[1].input), /Assignment Web1/)
      assert.equal(ready().length, 8)
      await cap(1, 2)
      first.resolve()
      await until(() => tasks().some((t) => t.status === 'completed'), 'first completion')
      assert.equal(relay.snapshot().workspaceCapacity.occupied, 1)
      assert.equal(ready().length, 8)
      second.resolve()
      for (let n = 2; n <= assignments.length; n++)
        await until(() => tasks().filter((t) => t.status === 'completed').length >= n, 'completion ' + n)
    } finally {
      first.resolve()
      second.resolve()
    }
    assert.equal(requests.length, 10)
    assert.match(JSON.stringify(requests[2].input), /Assignment QA1/)
    assert.equal(new Set(live().flatMap((p) => p.workers.map((w) => w.codex))).size, 10)
    assert.ok(tasks().every((t) => t.attempts.length === 1 && t.attempts[0].turn))
    assert.equal(ready().length, 0)
    assert.equal(relay.snapshot().workspaceCapacity.occupied, 0)

    const metrics = await baseline.report()
    t.diagnostic('relay-capacity ' + JSON.stringify(metrics))
    assert.equal(metrics.turns, assignments.length)
    assert.equal(metrics.duplicateStarts, 0)
    assert.equal(metrics.unnecessaryRequests, 0)
    assert.ok(metrics.contextBytes > 0)
    assert.equal(metrics.comparison.direct.contextBytes, 0)
    assert.equal(metrics.requests, assignments.length)
    assert.equal(requests.length, metrics.requests + 3)
    const { followUp } = metrics.comparison
    assert.equal(followUp.direct.contextBytes, 0)
    assert.ok(followUp.relay.history.contextBytes > 0)
    assert.ok(followUp.relay.added.contextBytes > 0)
    assert.equal(followUp.relay.history.contextBytes, metrics.comparison.relay.contextBytes)
    assert.ok(followUp.repeatedBodyLineBytes <= followUp.bodyLineBytes)
    for (const delta of [
      metrics.comparison.delta,
      followUp.delta,
      followUp.delta.history,
      followUp.delta.added,
    ])
      assert.equal(delta.inputBytes, delta.wrappedJsonBytes + delta.remainingInputBytes)
    assert.equal(relay.snapshot().workspaceCapacity.occupied, 0)
  },
)
