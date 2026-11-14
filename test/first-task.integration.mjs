// Installed Codex CLI with scripted loopback responses and a disposable Git repository.
import assert from 'node:assert/strict'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { projectDefaults } from '../server/project-defaults.mjs'
import { Store, id, makeProject } from '../server/store.mjs'
import { isolated, until } from './helpers/codex-loopback.mjs'
import { activeMarker, providerGroup } from './helpers/context-groups.mjs'

const goal = 'Check the status of the 13 keyboard tests.'
const expected = 'Identify the number of outstanding cases.'

async function launch(t, mode, respond) {
  const { c, root, requests } = await isolated(t, respond)
  const db = new Store(':memory:')
  t.after(() => db.close())
  db.save(makeProject('First assignment', root, 'main'))
  const relay = new Coordinator(db, c)
  const [p] = relay.projects
  const action = {
    type: 'startFirstTask',
    project: p.id,
    key: id(),
    mode,
    text: goal,
    expected,
    expectedDefaults: projectDefaults(p),
  }
  const [receipt, retry] = await Promise.all([relay.action(action), relay.action(action)])
  assert.deepEqual(retry, receipt)
  assert.deepEqual(receipt, { worker: p.workers[0].id, task: action.key })
  await until(() => p.issues.length && p.workers.every((w) => !w.run), 'first review')
  assert.deepEqual(
    p.issues.map((i) => i.kind),
    ['review'],
    p.issues[0]?.reason,
  )
  assert.deepEqual(await relay.action(action), receipt)
  return { p: db.load()[0], requests }
}

test('one prompt starts Rio then Scout exactly once and sends the review to the developer', async (t) => {
  const report = '11 of 13 tests passed.'
  const { p, requests } = await launch(t, 'pair', ({ input }, n) => {
    const active = activeMarker(input)
    const parts = (role) => input.filter((x) => x.role === role).flatMap((x) => x.content.map((c) => c.text))
    const body = providerGroup(parts('developer'), 'relayBody', active.groups.relayBody)
    assert.ok(body.includes(goal))
    assert.ok(body.includes(expected))
    assert.equal(active.groups.relayDeferred, null)
    if (n === 1) {
      assert.equal(active.step, 'build')
      assert.equal(active.groups.relayResults, null)
      return report
    }
    assert.equal(n, 2)
    assert.equal(active.step, 'review')
    assert.match(body, /without editing files/)
    const reports = JSON.parse(providerGroup(parts('user'), 'relayResults', active.groups.relayResults))
    assert.deepEqual(
      reports.map((r) => r.text),
      [report],
    )
    const [, passed, total] = reports[0].text.match(/(\d+) of (\d+)/)
    return Number(total) - Number(passed) + ' tests need attention.'
  })
  assert.equal(requests.length, 2)
  assert.equal(new Set(p.workers.map((w) => w.codex)).size, 2)
  assert.deepEqual(
    p.tasks.map((task) => [task.status, task.result]),
    [
      ['completed', report],
      ['blocked', '2 tests need attention.'],
    ],
  )
  assert.equal(p.issues[0].task, p.tasks[1].id)
  assert.equal(p.messages.length, 0)
  assert.equal(p.completionRules, undefined)
})

test('one lead prompt runs a planning turn and leaves the proposal awaiting approval', async (t) => {
  const { p, requests } = await launch(t, 'lead', ({ input, text }, n) => {
    assert.equal(n, 1)
    const active = activeMarker(input)
    assert.equal(active.mode, 'plan')
    assert.equal(active.lead, true)
    assert.equal(active.delegate, false)
    assert.equal(text.format.type, 'json_schema')
    return JSON.stringify({
      goal,
      steps: [
        {
          id: 'count',
          worker: active.worker,
          title: 'Read the test results',
          expected,
          context: '',
          files: '',
          deps: [],
          codeDeps: [],
          review: true,
        },
      ],
      specialist: null,
    })
  })
  assert.equal(requests.length, 1)
  assert.equal(p.tasks.length, 1)
  assert.equal(p.workers.length, 1)
  assert.equal(p.tasks[0].status, 'blocked')
  assert.equal(p.tasks[0].proposal.steps[0].worker, p.workers[0].id)
  assert.equal(p.issues[0].proposalId, p.tasks[0].proposal.id)
  assert.equal(p.missions, undefined)
})
