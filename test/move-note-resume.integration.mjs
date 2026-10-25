// Installed CLI with a scripted loopback only. Run with node --test test/move-note-resume.integration.mjs
import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { isolated, tool, until } from './helpers/codex-loopback.mjs'
import { activeMarker } from './helpers/context-groups.mjs'

const bytes = (value) => Buffer.byteLength(JSON.stringify(value))
const title = (n) => 'Pack ' + n + ' labels. Default to 10 per sheet unless this assignment overrides it.'
const header = 'Continuation note from the developer\n\nRemaining work\n'
const question = 'Which stock and capacity apply? PRIVATE_QUESTION'
const replies = ['UNSELECTED_STOCK', 'Use 17 per sheet. PRIVATE_ACCOUNT']
const notes = ['Capacity: 8 per sheet.', 'Capacity: 17 per sheet. Round up.']

// Compute from the newest user input only, even when an older note is still visible.
function sheets(input) {
  const text = input.findLast((item) => item.role === 'user').content.at(-1).text
  const count = Number(text.match(/Pack (\d+) labels/)[1])
  const capacity = Number((text.match(/Capacity: (\d+)/) ?? text.match(/Default to (\d+)/))[1])
  return Math.ceil(count / capacity) + ' sheets.'
}

for (const edited of [false, true]) {
  const name = 'reviewed move on a resumed recipient ' + (edited ? 'with an edit' : 'without a note')
  test(name, { timeout: 30000 }, async (t) => {
    const pending = replies.map(() => Promise.withResolvers())
    const { c, root, requests } = await isolated(t, ({ input }, n) => {
      // Each move has a question, its tool result, an empty specialist answer
      // (escalates), a resumed source interrupted mid-request, and the recipient.
      if (n === 1 || n === 6) return tool('relay_send', { to: 'Print', kind: 'question', text: question })
      if (n === 2 || n === 7) return 'Waiting for Print. PRIVATE_CHAT'
      if (n === 3 || n === 8) return ''
      if (n === 4 || n === 9) return pending[n === 4 ? 0 : 1].promise
      if ([5, 10, 11].includes(n)) return sheets(input)
      throw Error('Unexpected provider request')
    })
    t.after(() => pending.forEach((gate) => gate.resolve('Stopped')))
    const db = new Store(':memory:')
    t.after(() => db.close())
    db.save(makeProject('Labels', root, 'main'))
    const relay = new Coordinator(db, c)
    const [p] = relay.projects
    const act = (type, data) => relay.action({ type, key: id(), project: p.id, ...data })
    const worker = async (name) => {
      const key = await act('worker', { name, role: 'Developer' })
      return p.workers.find((w) => w.id === key)
    }
    await act('workspaceCapacity', { limit: 1, expectedRevision: 0 })
    const ship = await worker('Ship'),
      print = await worker('Print'),
      check = await worker('Check')
    const rpc = t.mock.method(c, 'rpc')
    const calls = (method) =>
      rpc.mock.calls.filter((x) => x.arguments[0] === method).map((x) => x.arguments[1])
    const task = async (owner, n) => {
      const key = await act('task', { worker: owner.id, title: title(n) })
      return p.tasks.find((row) => row.id === key)
    }
    const idle = () => p.workers.every((w) => !w.run)
    const received = []
    async function move(i, remaining) {
      const work = await task(ship, i === 0 ? 40 : 109)
      await until(() => idle() && p.issues.some((x) => x.task === work.id && x.peerQuestion), 'escalation')
      const issue = relay.snapshot().projects[0].issues.find((x) => x.task === work.id && x.peerQuestion)
      await act('ack', {
        id: issue.message,
        expectedAnswerVersion: issue.answerVersion,
        result: replies[i],
      })
      await until(() => requests.length === 4 + 5 * i && ship.run?.turn, 'Reply only received')
      const reply = p.messages.find((x) => x.replyTo === issue.message)
      assert.deepEqual([reply.state, reply.to, reply.attempt], ['received', ship.id, work.attempts[1].id])
      const source = JSON.stringify(requests.at(-1).input)
      for (const text of [replies[i], question, 'PRIVATE_CHAT']) assert.ok(source.includes(text), text)
      await act('interrupt', { worker: ship.id, expectedTurnId: ship.run.turn })
      await until(() => idle() && work.status === 'interrupted', 'confirmed interruption')
      pending[i].resolve('Stopped')
      const view = relay.snapshot().projects[0]
      const request = {
        id: work.id,
        key: id(),
        worker: check.id,
        expectedWorker: ship.id,
        expectedStatus: 'interrupted',
        expectedTurnId: null,
        expectedAssignmentVersion: view.tasks.find((x) => x.id === work.id).assignmentVersion,
        expectedOwner: view.workers.find((x) => x.id === check.id).missionVersion,
        ...(remaining && { moveNote: { attempt: reply.attempt, remaining } }),
      }
      await act('reassign', request)
      await until(() => idle() && work.status === 'completed', 'reviewed move')
      assert.equal(await act('reassign', request), work.id)
      assert.deepEqual(
        work.attempts.map((a) => a.worker),
        [ship.id, ship.id, check.id],
      )
      assert.equal(work.attempts.at(-1).moveNote?.remaining, remaining)
      received.push({ work, remaining, request: requests.at(-1) })
    }
    await move(0, notes[0])
    const recipient = check.codex
    const offline = once(c, 'offline')
    c.close()
    await offline
    await c.connect()
    await move(1, edited ? notes[1] : undefined)
    const followup = await task(check, 51)
    await until(() => idle() && followup.status === 'completed', 'follow-up')
    received.push({ work: followup, request: requests.at(-1) })
    assert.equal(p.notes.length, 0)
    assert.equal(requests.length, 11)
    const cycle = [ship.codex, print.codex, ship.codex, recipient]
    assert.deepEqual(
      calls('turn/start').map((x) => x.threadId),
      [...cycle, ...cycle, recipient],
    )
    assert.equal(calls('turn/steer').length, 0)
    assert.ok(calls('thread/resume').some((x) => x.threadId === recipient))
    assert.equal(new Set(cycle).size, 3)
    const { thread } = await c.rpc('thread/read', { threadId: recipient, includeTurns: true })
    assert.deepEqual(
      thread.turns.map((x) => x.id),
      received.map((x) => x.work.attempts.at(-1).turn),
    )
    assert.deepEqual(
      received.map((x) => x.work.result),
      ['5 sheets.', edited ? '7 sheets.' : '11 sheets.', '6 sheets.'],
    )

    let previous = []
    const measurements = received.map(({ work, remaining, request }, i) => {
      const { input } = request
      const marker = activeMarker(input)
      assert.deepEqual(
        [marker.worker, marker.task, marker.attempt],
        [check.id, work.id, work.attempts.at(-1).id],
      )
      assert.deepEqual(input.slice(0, previous.length), previous, 'recipient input prefix')
      const fresh = input.slice(input.findLastIndex((x) => x.role === 'assistant') + 1)
      const expected = work.title + (remaining ? '\n\n' + header + remaining : '')
      const texts = (role) =>
        fresh.filter((x) => x.role === role).flatMap((x) => x.content.map((part) => part.text))
      assert.deepEqual(
        texts('user').filter((s) => !s.startsWith('<environment_context>')),
        [expected],
      )
      const messages = thread.turns[i].items.filter((x) => x.type === 'userMessage')
      assert.deepEqual(
        messages.map((x) => x.content.at(-1).text),
        [expected],
      )
      const wire = JSON.stringify(request)
      assert.doesNotMatch(wire, /PRIVATE_|UNSELECTED_STOCK|Use 17 per sheet/)
      for (const [j, note] of notes.entries()) {
        assert.equal(wire.split(note).length - 1, Number(i >= j && !!received[j].remaining))
        assert.equal(JSON.stringify(fresh).split(note).length - 1, Number(note === remaining))
      }
      // Exact prior input prefix only. Added bytes include the prior assistant
      // response, changed application context and JSON array brackets.
      const replay = bytes(previous) - 2
      previous = input
      return {
        input: bytes(input),
        replay,
        added: bytes(input) - replay,
        user: Buffer.byteLength(expected),
        developer: Buffer.byteLength(texts('developer').join('')),
      }
    })
    t.diagnostic(
      JSON.stringify({
        edited,
        starts: calls('turn/start').length,
        requests: requests.length,
        recipient: measurements,
      }),
    )
  })
}
