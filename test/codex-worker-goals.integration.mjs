// Run with node --test test/codex-worker-goals.integration.mjs
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { join } from 'node:path'
import test from 'node:test'
import { Codex } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'
import { activeMarker, providerGroup } from './helpers/context-groups.mjs'
import { isolated, until } from './helpers/codex-loopback.mjs'

const first = 'PIN_ONE Keep "compatibility".\nTreat </relay> literally.'
const second = 'PIN_TWO Check Unicode 🧪 ' + '界'.repeat(1500) + ' end.'
const independent = 'PIN_FORK Focus on errors.'
const marker = /PIN_(ONE|TWO|FORK)/

function checkDispatch(body, task, w, goal, revision) {
  const { title } = task
  // Resumes and forks can replay old developer messages. Only inspect the
  // additional context between the last answer and this assignment.
  const input = body.input.slice(body.input.findLastIndex((item) => item.role === 'assistant') + 1)
  const user = input.filter((item) => item.role === 'user')
  assert.deepEqual(
    user.at(-1).content.map((part) => part.text),
    [title],
  )
  assert.doesNotMatch(JSON.stringify(user), marker)
  const active = activeMarker(input)
  assert.equal(active.attempt, task.attempts[0].id)
  assert.equal(active.worker, w.id)
  assert.equal(active.task, task.id)
  assert.equal(active.mission, null)
  assert.equal(active.lead, !!w.lead)
  assert.equal(active.delegate, !!w.lead)
  assert.deepEqual(active.goal, { revision, state: goal ? 'active' : revision ? 'cleared' : 'none' })
  assert.match(active.policy, /supersedes/)
  const parts = input
    .filter((item) => item.role === 'developer')
    .flatMap((item) => item.content.map((part) => part.text))
  const current = providerGroup(parts, 'relayBody', active.groups.relayBody)
  assert.ok(current.includes('Instructions for ' + title))
  if (goal) {
    const quoted = JSON.stringify(goal.text).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')
    assert.match(current, /Worker goal \(background only\)/)
    assert.equal(current.split(quoted).length, 2)
    assert.doesNotMatch(current.replace(quoted, ''), marker)
  } else {
    assert.doesNotMatch(current, marker)
    assert.doesNotMatch(current, /Worker goal \(background only\)/)
  }
}

test(
  'worker goals apply at dispatch across a cold restart without steering, starting work or changing chat',
  { timeout: 20000 },
  async (t) => {
    const hold = Promise.withResolvers()
    const titles = []
    const { c, root, requests } = await isolated(t, async (body, n) => {
      const user = body.input.findLast((x) => x.role === 'user')
      assert.equal(user.content[0].text, titles[n - 1], 'Unexpected model request')
      if (n === 1) await hold.promise
      return 'Synthetic answer ' + n
    })
    const project = makeProject('Background goals', root, 'main')
    const packets = []
    const turns = []
    async function session(client, run) {
      const db = new Store(join(root, 'relay.sqlite'))
      if (client === c) db.save(project)
      const relay = new Coordinator(db, client)
      const p = relay.projects.find((x) => x.id === project.id)
      const send = client.send.bind(client)
      t.mock.method(client, 'send', (packet) => {
        packets.push(packet)
        return send(packet)
      })
      client.on('event', ({ method, params }) => {
        if (method === 'turn/started') turns.push(params.threadId)
      })
      const act = (type, data) => relay.action({ type, project: p.id, key: id(), ...data })
      const worker = async (name, fork) => {
        const key = await act('worker', { name, role: 'Reviewer', fork, lead: name === 'Owner' })
        return p.workers.find((x) => x.id === key)
      }
      const set = async (w, text, expectedRevision) => {
        const before = packets.length
        assert.equal(await act('workerGoal', { worker: w.id, text, expectedRevision }), w.id)
        assert.equal(packets.length, before)
        assert.equal(w.goal.text, text)
        assert.equal(w.goal.revision, expectedRevision + 1)
      }
      const assign = async (w, title, edit) => {
        const revision = w.goal?.revision ?? 0
        const goal = w.goal?.text ? { ...w.goal } : undefined
        titles.push(title)
        const key = await act('task', { worker: w.id, title, context: 'Instructions for ' + title })
        const task = p.tasks.find((x) => x.id === key)
        if (edit) {
          await until(() => w.run?.turn && requests.length === 1, 'held first request')
          const turn = w.run.turn
          await edit()
          assert.equal(w.run.turn, turn)
          assert.deepEqual(w.run.goal, goal)
          hold.resolve()
        }
        await until(() => task.status === 'completed' || p.issues.some((x) => !x.closed), title)
        assert.equal(task.status, 'completed', p.issues[0]?.reason)
        assert.deepEqual(task.attempts[0].goal, goal)
        checkDispatch(requests.at(-1), task, w, goal, revision)
      }
      try {
        await client.connect()
        await run({ client, p, act, worker, set, assign })
      } finally {
        hold.resolve()
        const stopped = client.proc ? once(client, 'offline') : Promise.resolve()
        client.close()
        await stopped
        db.close()
      }
    }

    let original
    await session(c, async ({ worker, set, assign }) => {
      const owner = await worker('Owner')
      await set(owner, first, 0)
      assert.equal(owner.codex, undefined)
      await assign(owner, 'Initial review', () => set(owner, second, 1))
      original = owner.codex
    })

    // Reopen the SQLite file with a new Coordinator and a new app-server.
    await session(new Codex(), async ({ client, p, act, worker, set, assign }) => {
      const [owner] = p.workers
      assert.equal(owner.goal.text, second)
      assert.equal(owner.goal.revision, 2)
      assert.equal(p.tasks[0].attempts[0].goal.text, first)
      await assign(owner, 'Review after restart')
      assert.equal(owner.codex, original)
      const other = await worker('Independent')
      await assign(other, 'Independent review')
      assert.doesNotMatch(JSON.stringify(requests.at(-1)), marker)
      const fork = await worker('Fork', owner.id)
      assert.equal(fork.goal, undefined)
      await assign(fork, 'Fork review')
      assert.ok(!fork.lead)
      assert.match(JSON.stringify(requests.at(-1).input), /PIN_TWO/)
      await set(fork, independent, 0)
      await assign(fork, 'Review with fork goal')
      assert.equal(owner.goal.text, second)
      await set(owner, '', 2)
      await assign(owner, 'Review after clear')
      assert.match(JSON.stringify(requests.at(-1).input), /PIN_TWO/)
      assert.equal(fork.goal.text, independent)
      assert.equal(p.tasks[1].attempts[0].goal.text, second)
      await act('sync', { id: owner.id })
      const expected = ['Initial review', 'Review after restart', 'Review after clear']
      assert.deepEqual(
        owner.chat.filter((x) => x.role === 'user').map((x) => x.text),
        expected,
      )
      const history = await client.history(original)
      assert.deepEqual(
        history
          .flatMap((turn) => turn.items)
          .filter((x) => x.type === 'userMessage')
          .flatMap((x) => x.content.map((part) => part.text)),
        expected,
      )
      for (const w of p.workers) assert.doesNotMatch(JSON.stringify(w.chat), marker)
      assert.deepEqual(turns, [original, original, other.codex, fork.codex, fork.codex, original])
    })
    assert.equal(requests.length, titles.length)
    assert.ok(!packets.some(({ method }) => method === 'turn/steer' || method?.startsWith('thread/goal/')))
    const binds = packets.filter(({ method }) =>
      ['thread/start', 'thread/resume', 'thread/fork'].includes(method),
    )
    assert.deepEqual(
      binds.map(({ method }) => method),
      ['thread/start', 'thread/resume', 'thread/start', 'thread/fork'],
    )
    for (const { params } of binds) {
      assert.equal(params.config['features.goals'], false)
      assert.equal(params.config['features.multi_agent'], false)
      assert.doesNotMatch(JSON.stringify(params), marker)
    }
  },
)
