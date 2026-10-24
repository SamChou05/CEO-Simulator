import assert from 'node:assert/strict'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { answerSources } from '../server/peer-answer-source.mjs'
import { CodexPool } from '../server/accounts/pool.mjs'
import { temporaryRepository } from './temporary-repository.mjs'
import { until } from './helpers/codex-loopback.mjs'

// Both profiles reuse native IDs. Persist the paused handoff, reopen SQLite
// and replay the reviewed request before and after the destination runs.
const title = 'Pack 109 labels. How many sheets? Default to 10 per sheet unless a note specifies otherwise.'
const question = 'Which sheet capacity applies? Q_PRIVATE_381'
const waiting = 'Waiting on Print. CHAT_PRIVATE_272 credential=FAKE_ONLY_341'
const answer = 'Use 17 labels per sheet. Omit print account RAW_PRIVATE_643.'
const nativeThread = '11111111-1111-4111-8111-111111111111'
const unselected = 'Keep UNSELECTED_499 with the warehouse.'

for (const carry of [false, true]) {
  const scenario = carry ? 'carries only the edited answer' : 'leaves both answers behind'
  test('a cross-account handoff after restart ' + scenario + ' and requires fresh approval', async (t) => {
    const cwd = temporaryRepository(t)
    const file = join(cwd, '.git', 'trial.sqlite')
    const starts = [],
      calls = [],
      answers = []
    let db, relay, p, clients
    const open = () => {
      db = new Store(file)
      if (!db.load().length) db.save(makeProject('Labels', cwd, 'main'))
      clients = {}
      const accounts = ['default', 'studio'].map((account) => {
        let n = 0
        const client = (clients[account] = Object.assign(new EventEmitter(), {
          online: true,
          signedIn: true,
          async rpc(method, params) {
            calls.push({ account, method, params })
            if (method === 'thread/start')
              return {
                thread: {
                  id: n++ === 0 ? nativeThread : '22222222-2222-4222-8222-222222222222',
                  status: { type: 'idle' },
                },
              }
            if (method === 'turn/start') {
              const turnId = 'turn-' + (1 + starts.filter((s) => s.account === account).length)
              starts.push({ account, turnId, ...params })
              return { turn: { id: turnId, status: 'inProgress' } }
            }
            assert.ok(['thread/name/set', 'turn/interrupt'].includes(method), method)
            return {}
          },
          answer(id, result) {
            answers.push({ account, id, result })
          },
        }))
        return { id: account, name: account, client }
      })
      relay = new Coordinator(db, new CodexPool(accounts), undefined, {
        observeCheckout: () => ({ branch: 'main', dirty: false }),
      })
      ;[p] = relay.projects
    }
    open()
    t.after(() => db.close())
    const act = (type, fields) => relay.action({ type, key: id(), project: p.id, ...fields })
    const view = () => relay.snapshot().projects[0]
    const worker = (k) => p.workers.find((w) => w.id === k)
    const current = () => starts.at(-1)
    const emit = (method, data = {}, request) => {
      const { account, turnId, threadId } = current()
      clients[account].emit(request ? 'request' : 'event', {
        method,
        id: request,
        params: { turnId, threadId, ...data },
      })
    }
    const end = (text, status = 'completed') => {
      if (text)
        emit('item/completed', { item: { type: 'agentMessage', id: id(), phase: 'final_answer', text } })
      emit('turn/completed', { turn: { id: current().turnId, status } })
    }
    const permission = async (w, command, choice) => {
      const before = answers.length
      emit('item/commandExecution/requestApproval', { command, itemId: 'command' }, 7)
      const issue = p.issues.find((i) => i.kind === 'permission' && !i.closed)
      assert.equal(issue.worker, w)
      assert.equal(answers.length, before)
      await act('resolve', { id: issue.id, answer: choice })
      assert.deepEqual(answers.slice(before), [
        {
          account: current().account,
          id: 7,
          result: { decision: choice === 'Decline' ? 'decline' : 'accept' },
        },
      ])
    }
    await act('workspaceCapacity', { limit: 1, expectedRevision: 0 })
    const ship = await act('worker', { name: 'Ship', role: 'Shipping' })
    const print = await act('worker', { name: 'Print', role: 'Printing' })
    const check = await act('worker', { name: 'Check', role: 'Review', accountId: 'studio' })
    const task = await act('task', { worker: ship, title })
    const work = () => p.tasks.find((x) => x.id === task)
    await until(() => worker(ship).run?.turn, 'starting')
    await permission(ship, 'SOURCE_PERMISSION_285', 'Allow once')
    async function ask(text, result, idx) {
      emit(
        'item/tool/call',
        { callId: 'send' + idx, tool: 'relay_send', arguments: { to: 'Print', kind: 'question', text } },
        80 + idx,
      )
      assert.equal(answers.at(-1).result.success, true)
      end(waiting)
      await until(() => worker(print).run?.turn, 'Print')
      end('')
      await until(
        () => p.issues.some((i) => i.peerQuestion && !i.closed) && p.workers.every((w) => !w.run),
        'escalate',
      )
      const issue = view().issues.find((i) => i.peerQuestion && !i.closed)
      await act('ack', { id: issue.message, expectedAnswerVersion: issue.answerVersion, result })
      await until(() => worker(ship).run?.turn, 'Ship again')
      const reply = p.messages.find((m) => m.replyTo === issue.message)
      assert.deepEqual(
        [reply.state, reply.resume, reply.attempt, reply.to, reply.createdByUser],
        ['received', task, work().attempts.at(-1).id, ship, true],
      )
      assert.ok(current().input[0].text.includes(result))
      return { issue, reply }
    }
    const first = await ask('Which stock? OTHER_Q_421', unselected, 0)
    const { issue, reply } = await ask(question, answer, 1)
    await act('interrupt', { worker: ship, expectedTurnId: worker(ship).run.turn })
    end(null, 'interrupted')
    await until(() => work().status === 'interrupted' && !worker(ship).run, 'confirmed interruption')
    const review = view()
    assert.equal(
      answerSources(review).peer(review.issues.find((i) => i.id === first.issue.id)).outcome,
      'reply',
    )
    const source = answerSources(review).peer(review.issues.find((i) => i.id === issue.id))
    assert.equal(source.outcome, 'reply')
    assert.equal(source.proof.reply.text, answer)
    const from = review.tasks.find((t) => t.id === task)
    const dest = review.workers.find((w) => w.id === check)
    assert.ok(dest.missionVersion && from.assignmentVersion)
    assert.equal(from.attempts.at(-1).id, reply.attempt)
    const edited =
      'Approved capacity: ' + source.proof.reply.text.match(/Use (\d+) labels/)[1] + ' per sheet. Round up.'
    const move = {
      key: id(),
      id: task,
      worker: check,
      expectedStatus: 'interrupted',
      expectedWorker: ship,
      expectedTurnId: null,
      expectedOwner: dest.missionVersion,
      expectedAssignmentVersion: from.assignmentVersion,
      ...(carry && { moveNote: { attempt: reply.attempt, remaining: edited } }),
    }
    // Reopen before the queued destination can consume the note.
    await act('pause', { paused: true })
    await act('reassign', move)
    assert.equal(starts.length, 5)
    assert.equal(work().worker, check)
    assert.equal(work().moveNote?.remaining, carry ? edited : undefined)
    assert.ok(worker(ship).chat.some((m) => m.text === waiting))
    db.close()
    open()
    await act('reassign', move)
    assert.equal(starts.length, 5)
    assert.equal(work().moveNote?.remaining, carry ? edited : undefined)
    await act('pause', { paused: false })
    await until(() => worker(check).run?.turn, 'Check')
    const target = current()
    assert.equal(target.account, 'studio')
    assert.equal(target.threadId, nativeThread)
    assert.equal(target.turnId, starts[0].turnId)
    assert.equal(starts[0].threadId, target.threadId)
    assert.notEqual(worker(ship).codex, worker(check).codex)
    const prompt = target.input[0].text
    const expected =
      title + (carry ? '\n\nContinuation note from the developer\n\nRemaining work\n' + edited : '')
    assert.equal(prompt, expected)
    await permission(check, 'DEST_CHECK', 'Decline')
    // Calculate from the dispatched input, independently of the selected case.
    const count = Number(prompt.match(/Pack (\d+) labels/)[1])
    const capacity = Number((prompt.match(/Approved capacity: (\d+)/) ?? prompt.match(/Default to (\d+)/))[1])
    end(Math.ceil(count / capacity) + ' sheets.')
    await until(() => work().status === 'completed', 'result')
    await act('reassign', move)
    const [saved] = db.load()
    const done = saved.tasks.find((t) => t.id === task)
    assert.equal(done.result, carry ? '7 sheets.' : '11 sheets.')
    assert.deepEqual(
      done.attempts.map((r) => r.worker),
      [ship, ship, ship, check],
    )
    assert.equal(done.attempts.at(-1).accountId, 'studio')
    assert.equal(done.attempts.at(-1).moveNote?.remaining, carry ? edited : undefined)
    assert.equal(done.moveNote, undefined)
    assert.equal(saved.notes.length, 0)
    assert.equal(saved.messages.length, 4)
    for (const original of [first.reply, reply]) {
      const retained = saved.messages.find((m) => m.id === original.id)
      assert.equal(retained.to, ship)
      assert.equal(retained.attempt, original.attempt)
      assert.equal(retained.text, original.text)
      assert.equal(done.attempts.find((r) => r.id === retained.attempt).worker, ship)
    }
    assert.equal(done.attempts.at(-1).id, target.clientUserMessageId)
    assert.equal(done.attempts.at(-1).moveNote?.attempt, carry ? reply.attempt : undefined)
    assert.deepEqual(
      answers.filter((a) => a.id === 7).map((a) => [a.account, a.result.decision]),
      [
        ['default', 'accept'],
        ['studio', 'decline'],
      ],
    )
    assert.equal(calls.filter((r) => r.method === 'turn/steer').length, 0)
    assert.deepEqual(
      starts.map((s) => s.account),
      ['default', 'default', 'default', 'default', 'default', 'studio'],
    )
    const wire = JSON.stringify(calls.filter((r) => r.account === 'studio'))
    assert.equal(wire.split(edited).length - 1, carry ? 1 : 0)
    for (const secret of [
      'OTHER_Q_421',
      'UNSELECTED_499',
      'Q_PRIVATE_381',
      'CHAT_PRIVATE_272',
      'FAKE_ONLY_341',
      'RAW_PRIVATE_643',
      'SOURCE_PERMISSION_285',
      'Use 17 labels',
      reply.id,
      first.reply.id,
      issue.message,
      reply.attempt,
    ]) {
      assert.ok(!wire.includes(secret), secret)
      assert.ok(!JSON.stringify(worker(check).chat).includes(secret), secret)
    }
  })
}
