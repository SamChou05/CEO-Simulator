// Real CLI threads and SQLite, with only the model replaced by a local script.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { join } from 'node:path'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { resultContext } from '../server/result-context.mjs'
import { id, Store } from '../server/store.mjs'
import { isolated, until } from './helpers/codex-loopback.mjs'
import { activeMarker, providerGroup } from './helpers/context-groups.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const texts = (input, role) =>
  input.filter((row) => row.role === role).flatMap((row) => row.content.map((part) => part.text))

test(
  'cold replay releases only the two reviewed project results with their own evidence and current guidance',
  { timeout: 30000 },
  async (t) => {
    const excerpts = ['Session expires after 7 days.', 'Refresh after 6 days.', 'Warn with 2 hours left.']
    const goals = 'Show session state.'
    const rule = 'Use UTC timestamps.'
    const sent = []
    const { root, c, requests } = await isolated(t, ({ input }, n) => {
      // Three separate source assignments. Recipient starts can arrive in either order.
      if (n <= 3) return 'PRIVATE research. ' + excerpts[n - 1] + ' PRIVATE notes.'
      const marker = activeMarker(input)
      const developer = texts(input, 'developer')
      const user = texts(input, 'user')
      assert.ok(excerpts.every((text) => !developer.some((part) => part.includes(text))))
      const body = providerGroup(developer, 'relayBody', marker.groups.relayBody)
      const evidence = JSON.parse(providerGroup(user, 'relayEvidence', marker.groups.relayEvidence))
      const guidance = JSON.parse(body.match(/^Shared brief: (.+)$/m)[1])
      sent.push({ marker, evidence, guidance, goal: user.at(-1) })
      return evidence[0].text + ' ' + guidance.decisions[0]
    })

    const path = join(root, 'workspace.sqlite')
    let store = new Store(path)
    t.after(() => store.close())
    let relay = new Coordinator(store, c)
    const turns = []
    function countTurns({ method, params }) {
      if (method === 'turn/started') turns.push([params.threadId, params.turn.id])
    }
    c.on('event', countTurns)
    async function restart() {
      const offline = once(c, 'offline')
      c.close()
      await offline
      for (const event of ['ready', 'offline', 'event', 'request']) c.removeAllListeners(event)
      store.close()
      store = new Store(path)
      await c.connect()
      relay = new Coordinator(store, c)
      c.on('event', countTurns)
    }
    const open = () => relay.action({ type: 'open', key: id(), cwd: temporaryRepository(t) })
    const source = await open()
    const destination = await open()
    const act = (project, type, fields) => relay.action({ project, type, key: id(), ...fields })
    const view = (key = destination) => relay.snapshot().projects.find((p) => p.id === key)
    const author = await act(source, 'worker', { name: 'Author', role: 'API' })
    await act(destination, 'pause', { paused: true, expectedRevision: 0 })
    const decision = await act(destination, 'note', { decision: true, text: 'PRIVATE obsolete rule' })
    const atReview = { revision: 1, decisions: [{ id: decision, revision: 1 }] }
    const jobs = []
    for (const [i, excerpt] of excerpts.entries()) {
      const worker = await act(destination, 'worker', { name: 'Client ' + i, role: 'Frontend' })
      const task = await act(source, 'task', { worker: author, title: 'PRIVATE define session field ' + i })
      const original = () => view(source).tasks.find((row) => row.id === task)
      await until(() => original().status === 'completed', 'source result ' + i)
      const { result, attempts, assignmentVersion } = original()
      const start = result.indexOf(excerpt)
      assert.ok(start >= 0)
      const dest = view()
      const owner = dest.workers.find((row) => row.id === worker)
      const intent = id()
      const title = 'Implement field ' + i
      const receipt = await act(source, 'sendResult', {
        intent,
        destination,
        to: worker,
        title,
        expected: 'Describe the session field',
        review: false,
        prior: [],
        expectedOwner: owner.missionVersion,
        expectedContext: digest(resultContext(dest, owner)),
        guardGuidance: true,
        source: {
          task,
          worker: author,
          attempt: attempts[0].id,
          version: assignmentVersion,
          digest: digest(result),
          start,
          end: start + excerpt.length,
        },
      })
      jobs.push({ task: receipt.task, worker, title, excerpt, guard: { worker, intent, atReview } })
    }
    await act(destination, 'brief', { goals, constraints: '', conventions: '', expectedRevision: 1 })
    await act(destination, 'note', { id: decision, text: rule, expectedRevision: 1 })
    const brief = { revision: 2, decisions: [{ id: decision, revision: 2 }] }
    const held = () =>
      view()
        .issues.filter((i) => i.kind === 'decision change' && !i.closed)
        .map((i) => i.task)
        .sort()
    assert.deepEqual(held(), jobs.map((j) => j.task).sort())
    const selected = [jobs[0], jobs[2]]
    const ids = selected.map((j) => j.task)
    const items = selected.map(({ task, worker }) => ({
      task,
      worker,
      expectedAssignmentVersion: view().tasks.find((row) => row.id === task).assignmentVersion,
      expectedOwner: view().workers.find((w) => w.id === worker).missionVersion,
    }))
    const review = { type: 'confirmMoveBriefs', project: destination, key: id(), items, brief }
    assert.deepEqual(await relay.action(review), ids)
    // The queue remains paused. Replaying a durable receipt after reboot must
    // neither reapply it to the middle task nor bypass the project's pause.
    await restart()
    const restored = view()
    for (const { task, guard } of selected) {
      const row = restored.tasks.find((t) => t.id === task)
      assert.deepEqual(row.resultBrief, { ...guard, confirmedBrief: brief })
      assert.equal(row.attempts?.length ?? 0, 0)
    }
    assert.deepEqual(await relay.action(review), ids)
    assert.deepEqual(held(), [jobs[1].task])
    assert.equal(view().paused, true)
    assert.equal(requests.length, 3)
    assert.equal(turns.length, 3)
    await act(destination, 'pause', { paused: false, expectedRevision: 1 })
    await until(
      () => view().tasks.filter((row) => row.status === 'completed').length === 2,
      'reviewed results',
    )
    await until(() => view().workers.every((w) => !w.run), 'recipient queues to settle')
    assert.deepEqual(await relay.action(review), ids)
    const dest = view()
    assert.equal(dest.paused, false)
    assert.ok(dest.workers.every((w) => !w.queuePaused && !w.run))
    assert.deepEqual(held(), [jobs[1].task])
    const pending = dest.tasks.find((row) => row.id === jobs[1].task)
    assert.deepEqual(pending.resultBrief, jobs[1].guard)
    assert.equal(pending.status, 'waiting')
    assert.equal(pending.attempts?.length ?? 0, 0)
    assert.equal(turns.length, 5)
    assert.equal(requests.length, 5)
    assert.equal(sent.length, 2)
    const recipientWire = JSON.stringify(requests.slice(3))
    assert.doesNotMatch(recipientWire, /PRIVATE|resultBrief|confirmedBrief|atReview/)
    for (const secret of [excerpts[1], decision, review.key, ...jobs.map((j) => j.guard.intent)])
      assert.ok(!recipientWire.includes(secret))
    for (const { task, worker, guard, title, excerpt } of selected) {
      const row = dest.tasks.find((row) => row.id === task)
      assert.equal(row.attempts.length, 1)
      const [attempt] = row.attempts
      assert.equal(row.resultBrief, undefined)
      assert.deepEqual(attempt.resultBrief, { ...guard, confirmedBrief: brief })
      assert.deepEqual(attempt.brief, brief)
      const thread = dest.workers.find((w) => w.id === worker).codex
      assert.deepEqual(
        turns.filter(([key]) => key === thread),
        [[thread, attempt.turn]],
      )
      const { marker, goal, evidence, guidance } = sent.find((r) => r.marker.task === task)
      assert.deepEqual([marker.mode, marker.delegate], ['assignment', false])
      assert.deepEqual([marker.worker, marker.attempt, goal], [worker, attempt.id, title])
      assert.deepEqual(evidence, [{ id: 'E1', kind: 'result', text: excerpt, edited: false }])
      assert.deepEqual(guidance, { goals, constraints: '', conventions: '', decisions: [rule] })
      assert.equal(row.result, excerpt + ' ' + rule)
    }
  },
)
