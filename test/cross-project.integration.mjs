// Four real Codex threads, synthetic model responses, two temporary repositories.
// The two exports are explicit developer actions. Follow-up coordination should
// require only one result review, even after a cold restart and lost receipts.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as drain } from 'node:timers/promises'
import { resultContext } from '../server/result-context.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'
import { approveFromOverview } from './helpers/overview-approval.mjs'
import { activeMarker, providerGroup } from './helpers/context-groups.mjs'
import { isolated, tool, until } from './helpers/codex-loopback.mjs'

test(
  'a reviewed contract crosses repositories, survives restart and releases QA after a peer reply',
  { timeout: 30000 },
  contractTrial(),
)

test(
  'a limited first attempt excludes a late message until the peer reply resumes the task',
  { timeout: 30000 },
  contractTrial({ limited: true }),
)

test(
  'a guarded result waits across restart for current destination guidance without losing its message filter',
  { timeout: 30000 },
  contractTrial({ limited: true, guarded: true }),
)

function contractTrial({ limited, guarded } = {}) {
  return async (t) => {
    const passage = 'Expiry is seven days 🌿'
    const contract = 'GET /session returns expiresAt.'
    const draft = 'PRIVATE API research. ' + contract + ' PRIVATE migration notes.'
    const ask = 'How should an expired session appear?'
    const answer = 'Display the sign-in link.'
    const later = 'Use the new test environment for future checks.'
    const goals = 'Support keyboard login.'
    const rule = 'Preserve the return path.'
    let web, message, late, decision, atReview, confirmation
    const turns = []
    const { c, root, requests } = await isolated(t, async ({ input }, n) => {
      if (n === 1) return draft
      assert.doesNotMatch(JSON.stringify(input), /PRIVATE/)
      const user = input
        .slice(input.findLastIndex((row) => row.role === 'assistant') + 1)
        .filter((row) => row.role === 'user')
        .flatMap((row) => row.content.map((part) => part.text))
      const latest = user.at(-1)
      // An incoming answer starts a second attempt. It can receive an
      // unrelated deferred finding without waking the worker just for that.
      if (limited) {
        const resumed = latest.includes('Relay message from Design')
        assert.equal(JSON.stringify(input).includes(later), resumed)
        if (resumed && input.at(-1).type !== 'function_call_output') {
          const { groups } = activeMarker(input)
          assert.deepEqual(JSON.parse(providerGroup(user, 'relayDeferred', groups.relayDeferred)), [
            { id: late, kind: 'message', from: 'You', text: later, files: '', remaining: '' },
          ])
        }
      }
      if (latest === 'Implement login') {
        const calls = input.filter((x) => x.type === 'function_call_output').length
        if (!calls) {
          const { groups } = activeMarker(input)
          const references = JSON.parse(providerGroup(user, 'relayEvidence', groups.relayEvidence))
          assert.deepEqual(
            references.map((row) => row.text),
            [contract],
          )
          assert.deepEqual(JSON.parse(providerGroup(user, 'relayDeferred', groups.relayDeferred)), [
            { id: message, kind: 'message', from: 'You', text: passage },
          ])
          const developer = JSON.stringify(input.filter((row) => row.role === 'developer'))
          assert.doesNotMatch(developer, /seven days|expiresAt/)
          return tool('relay_ack', { id: message, result: 'Applied the expiry rule.' })
        }
        if (calls === 1) return tool('relay_send', { kind: 'question', to: 'Design', text: ask })
        return 'Waiting for design.'
      }
      if (latest.includes('Relay question from Client')) {
        assert.match(latest, /expired session/)
        // Sending the reply can resume Client before Design receives its tool output.
        if (input.at(-1).type === 'function_call_output') return 'Answered.'
        await until(() => web.tasks[0].status === 'waiting', 'client to wait for the answer')
        const question = web.messages.find((row) => row.kind === 'question')
        return tool('relay_send', { kind: 'message', to: 'Client', text: answer, replyTo: question.id })
      }
      if (latest.includes('Relay message from Design')) {
        assert.match(latest, /sign-in link/)
        if (input.at(-1).type === 'function_call_output') return 'Implemented the sign-in link.'
        const reply = web.messages.find((row) => row.replyTo)
        return tool('relay_ack', { id: reply.id, result: 'Used the design.' })
      }
      if (latest === 'Verify login') {
        assert.match(JSON.stringify(input), /Implemented the sign-in link/)
        return 'Verified.'
      }
      throw new Error('Unexpected request ' + n + ' ' + latest?.slice(0, 100))
    })
    const path = join(root, 'trial.sqlite')
    let store
    function boot() {
      c.on('event', ({ method, params }) => {
        if (method === 'turn/started') turns.push(params.threadId)
      })
      store = new Store(path)
      return new Coordinator(store, c)
    }
    let relay = boot()
    t.after(() => store.close())
    const act = (project, type, fields) => relay.action({ type, key: id(), project, ...fields })
    const project = (key) => relay.projects.find((p) => p.id === key)
    async function open(name) {
      const cwd = join(root, name)
      execFileSync('git', ['init', '--quiet', '-b', 'main', cwd])
      execFileSync('git', [
        '-C',
        cwd,
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'user.name=Relay trial',
        '-c',
        'user.email=trial@example.invalid',
        'commit',
        '--no-gpg-sign',
        '--quiet',
        '--allow-empty',
        '-m',
        'Initial checkout',
      ])
      return relay.action({ type: 'open', key: id(), cwd })
    }
    const apiId = await open('API')
    const webId = await open('Web')
    const api = project(apiId)
    web = project(webId)
    const author = await act(apiId, 'worker', { name: 'Backend', role: 'API' })
    const client = await act(webId, 'worker', { name: 'Client', role: 'Frontend' })
    await act(webId, 'worker', { name: 'Design', role: 'Designer' })
    const qa = await act(webId, 'worker', { name: 'QA', role: 'Test' })
    await act(webId, 'pause', { paused: true, expectedRevision: 0 })
    await act(apiId, 'task', { worker: author, title: 'PRIVATE Specify session API' })
    await until(() => api.tasks[0].status === 'completed', 'contract')
    const noteId = await act(apiId, 'note', {
      text: 'PRIVATE work. ' + passage + ' PRIVATE exceptions.',
      decision: true,
    })
    const snapshots = relay.snapshot().projects
    const task = snapshots.find((p) => p.id === apiId).tasks[0]
    const owner = snapshots.find((p) => p.id === webId).workers.find((w) => w.id === client)
    const target = { project: apiId, destination: webId, to: client, expectedOwner: owner.missionVersion }
    const start = draft.indexOf(contract)
    const handoff = {
      ...target,
      type: 'sendResult',
      key: id(),
      intent: id(),
      prior: [],
      review: true,
      title: 'Implement login',
      expected: 'Show the signed-out state',
      source: {
        worker: author,
        task: task.id,
        version: task.assignmentVersion,
        attempt: task.attempts[0].id,
        digest: createHash('sha256').update(JSON.stringify(draft)).digest('hex'),
        start,
        end: start + contract.length,
      },
    }
    const note = api.notes.find((n) => n.id === noteId)
    const offset = note.text.indexOf(passage)
    const share = {
      ...target,
      type: 'shareNote',
      key: id(),
      note: noteId,
      at: note.at,
      decision: true,
      revision: 1,
      start: offset,
      end: offset + passage.length,
      text: passage,
    }
    if (guarded)
      decision = await act(webId, 'note', { text: 'PRIVATE superseded destination rule', decision: true })
    if (limited) {
      message = (await relay.action(share)).message
      const dest = relay.snapshot().projects.find((p) => p.id === webId)
      const context = resultContext(
        dest,
        dest.workers.find((w) => w.id === client),
      )
      assert.deepEqual(context.messages, [message])
      handoff.expectedContext = createHash('sha256').update(JSON.stringify(context)).digest('hex')
      handoff.limitDeferred = true
      if (guarded) {
        handoff.guardGuidance = true
        atReview = context.receipt
        assert.deepEqual(atReview, { revision: 1, decisions: [{ id: decision, revision: 1 }] })
      }
    }
    const result = await relay.action(handoff)
    if (limited)
      late = await act(webId, 'message', {
        kind: 'message',
        to: client,
        text: later,
        defer: true,
      })
    else message = (await relay.action(share)).message
    const verification = {
      project: webId,
      type: 'task',
      key: id(),
      worker: qa,
      title: 'Verify login',
      deps: [result.task],
    }
    const verifyId = await relay.action(verification)
    if (guarded) await act(webId, 'brief', { goals, constraints: '', conventions: '', expectedRevision: 1 })
    assert.equal(requests.length, 1)
    assert.equal(web.messages[0].state, 'sent')
    const stopped = once(c, 'offline')
    c.close()
    await stopped
    for (const channel of ['ready', 'offline', 'event', 'request']) c.removeAllListeners(channel)
    store.close()
    await c.connect()
    relay = boot()
    web = project(webId)
    assert.deepEqual(await relay.action({ ...handoff, key: id() }), result)
    assert.deepEqual(await relay.action(share), { project: webId, message })
    assert.equal(await relay.action(verification), verifyId)
    assert.equal(web.tasks.length, 2)
    assert.equal(web.messages.length, limited ? 2 : 1)
    await act(webId, 'pause', { paused: false, expectedRevision: 1 })
    if (guarded) {
      // Only the destination brief changed before restart. A decision then
      // changes while the first confirmation is open on the running project.
      const review = () => {
        const dest = relay.snapshot().projects.find((p) => p.id === webId)
        const owner = dest.workers.find((w) => w.id === client)
        const held = dest.tasks.find((t) => t.id === result.task)
        assert.equal(dest.paused, false)
        assert.ok(['waiting', 'queued'].includes(held.status))
        assert.equal(held.attempts?.length ?? 0, 0)
        assert.deepEqual(held.resultBrief, { worker: client, intent: handoff.intent, atReview })
        assert.deepEqual(held.resultFilter, {
          worker: client,
          intent: handoff.intent,
          onlyDeferred: [message],
        })
        const alerts = dest.issues.filter((i) => i.id === 'move-brief:' + held.id)
        assert.equal(alerts.length, 1)
        assert.equal(alerts[0].kind, 'decision change')
        assert.equal(alerts[0].worker, client)
        assert.ok(web.workers.every((w) => !w.run))
        assert.equal(turns.length, 1)
        assert.equal(requests.length, 1)
        return {
          type: 'confirmMoveBrief',
          key: id(),
          project: webId,
          task: held.id,
          worker: client,
          expectedOwner: owner.missionVersion,
          expectedAssignmentVersion: held.assignmentVersion,
          brief: resultContext(dest, owner).receipt,
        }
      }
      const stale = review()
      assert.deepEqual(stale.brief, { revision: 2, decisions: [{ id: decision, revision: 1 }] })
      await act(webId, 'note', { id: decision, text: rule, expectedRevision: 1 })
      await assert.rejects(relay.action(stale), /changed/)
      await drain()
      confirmation = review()
      assert.equal(confirmation.expectedOwner, stale.expectedOwner)
      assert.equal(confirmation.expectedAssignmentVersion, stale.expectedAssignmentVersion)
      assert.equal(web.calls['action:' + stale.key], undefined)
      assert.deepEqual(confirmation.brief, { revision: 2, decisions: [{ id: decision, revision: 2 }] })
      assert.equal(await relay.action(confirmation), result.task)
      assert.equal(await relay.action(confirmation), result.task)
    }
    await until(() => web.issues.some((i) => !i.closed), 'review')
    await until(() => web.workers.every((worker) => !worker.run), 'all peer turns to finish before review')
    const openIssues = web.issues.filter((i) => !i.closed)
    assert.deepEqual(
      openIssues.map((i) => i.kind),
      ['review'],
      openIssues[0]?.reason,
    )
    assert.equal(openIssues[0].task, result.task)
    assert.equal(web.tasks[1].status, 'waiting')
    assert.equal(web.messages.length, limited ? 4 : 3)
    assert.equal(web.messages.filter((row) => row.state === 'acted').length, 3)
    if (limited) {
      const [first, followup] = web.tasks[0].attempts
      assert.deepEqual(first.resultFilter, {
        worker: client,
        intent: handoff.intent,
        onlyDeferred: [message],
      })
      assert.deepEqual(first.deferred, [message])
      assert.equal(first.skippedDeferred, 1)
      assert.equal(followup.resultFilter, undefined)
      const received = web.messages.find((row) => row.id === late)
      assert.equal(received.state, 'received')
      assert.equal(received.attempt, followup.id)
      assert.deepEqual(followup.deferred, [late])
    }
    if (guarded) {
      assert.equal(await relay.action(confirmation), result.task)
      const saved = store.load().find((p) => p.id === webId)
      assert.equal(saved.calls['action:' + confirmation.key].result, result.task)
      const [received] = saved.tasks
      const [first, followup] = received.attempts
      assert.equal(received.resultBrief, undefined)
      assert.deepEqual(first.resultBrief, {
        worker: client,
        intent: handoff.intent,
        atReview,
        confirmedBrief: confirmation.brief,
      })
      assert.deepEqual(first.brief, confirmation.brief)
      assert.equal(followup.resultBrief, undefined)
      const { input } = requests[1]
      const marker = activeMarker(input)
      assert.equal(marker.attempt, first.id)
      const parts = input
        .filter((row) => row.role === 'developer')
        .flatMap((row) => row.content.map((p) => p.text))
      const body = providerGroup(parts, 'relayBody', marker.groups.relayBody)
      assert.deepEqual(JSON.parse(body.match(/^Shared brief: (.+)$/m)[1]), {
        goals,
        constraints: '',
        conventions: '',
        decisions: [rule],
      })
      const wire = JSON.stringify(requests.slice(1))
      assert.doesNotMatch(
        wire,
        /resultBrief|guardGuidance|confirmedBrief|atReview|confirmMoveBrief|onlyDeferred/,
      )
      for (const internal of [
        decision,
        handoff.intent,
        handoff.expectedContext,
        confirmation.key,
        confirmation.expectedOwner,
        confirmation.expectedAssignmentVersion,
      ])
        assert.ok(!wire.includes(internal))
    }
    const accept = {
      type: 'resolve',
      project: webId,
      key: id(),
      id: openIssues[0].id,
      answer: 'Accept result',
    }
    await approveFromOverview(t, relay, accept)
    await until(() => web.tasks[1].status === 'completed', 'downstream QA')
    assert.equal(web.tasks[1].result, 'Verified.')
    const revision = execFileSync('git', ['-C', web.cwd, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
    assert.equal(web.tasks[1].attempts[0].before.revision, revision)
    assert.equal(web.issues.filter((i) => !i.closed).length, 0)
    assert.equal(turns.length, 5)
    assert.equal(requests.length, 9)
    assert.equal(new Set(turns).size, 4)
    assert.deepEqual(
      web.tasks.map((row) => row.attempts.length),
      [2, 1],
    )
    assert.deepEqual(
      project(apiId).tasks.map((row) => row.attempts.length),
      [1],
    )
  }
}

test(
  'a lost QA turn/start acknowledgement survives a cold restart and exact approval and task retries',
  { timeout: 20000 },
  async (t) => {
    const { c, root, requests } = await isolated(t, (_, n) => {
      assert.ok(n <= 2, 'Unexpected extra model request')
      return n === 1 ? 'Ready for review.' : 'Verified.'
    })
    const path = join(root, 'approval.sqlite')
    let store = new Store(path)
    t.after(() => store.close())
    store.save(makeProject('Review', root, 'main'))
    const relay = new Coordinator(store, c)
    const [p] = relay.projects
    const action = (type, fields) => ({ project: p.id, key: id(), type, ...fields })
    const author = await relay.action(action('worker', { name: 'Client', role: 'Engineer' }))
    const qa = await relay.action(action('worker', { name: 'QA', role: 'Tester' }))
    const upstream = await relay.action(
      action('task', { worker: author, title: 'Implement login', review: true }),
    )
    const task = action('task', { worker: qa, title: 'Verify login', deps: [upstream] })
    const verify = await relay.action(task)
    const review = () => p.issues.find((i) => !i.closed && i.kind === 'review' && i.task === upstream)
    await until(() => review() && p.workers.every((w) => !w.run), 'review before QA dispatch')
    assert.equal(requests.length, 1)
    const approve = action('resolve', { id: review().id, answer: 'Accept result' })

    // Let the real app-server finish QA. Relay buffers notifications while
    // waiting for the one acknowledgement that the crash will lose.
    const worker = p.workers.find((w) => w.id === qa)
    let accepted, completed
    const starts = []
    c.on('event', ({ method, params }) => {
      if (method === 'turn/completed' && params.threadId === worker.codex) completed = params.turn
    })
    const rpc = c.rpc.bind(c)
    t.mock.method(c, 'rpc', async (method, params, ...rest) => {
      if (method === 'turn/start') starts.push(params.clientUserMessageId)
      const reply = await rpc(method, params, ...rest)
      if (method === 'turn/start' && params.threadId === worker.codex && !accepted) {
        accepted = reply.turn.id
        return new Promise(() => {})
      }
      return reply
    })
    const result = await relay.action(approve)
    await until(() => accepted && completed, 'QA to complete in Codex before acknowledgement')
    assert.equal(completed.id, accepted)
    assert.equal(completed.status, 'completed')
    const [before] = store.load()
    const run = before.workers.find((w) => w.id === qa).run
    assert.ok(run.key)
    assert.equal(run.task, verify)
    assert.equal(run.turn, undefined)
    const checkAttempt = (project, status) => {
      const assignment = project.tasks.find((row) => row.id === verify)
      assert.equal(assignment.status, status)
      assert.deepEqual(
        assignment.attempts.map((a) => [a.id, a.worker, a.turn, a.status]),
        [[run.key, qa, undefined, status]],
      )
      assert.equal(project.usage.roots['task:' + verify].total, 1)
      assert.equal(project.usage.workers['worker:' + qa].turns, 1)
    }
    checkAttempt(before, 'working')

    // A normal offline notification would recover the run before restart.
    for (const channel of ['ready', 'offline', 'event', 'request']) c.removeAllListeners(channel)
    const stopped = once(c, 'offline')
    c.close()
    await stopped
    store.close()
    store = new Store(path)
    checkAttempt(store.load()[0], 'working')
    await c.connect()
    assert.ok(c.online && c.signedIn)
    const restored = new Coordinator(store, c)
    restored.pumpAll()
    assert.deepEqual(await restored.action(approve), result)
    await assert.rejects(restored.action({ ...approve, key: id() }), /already resolved/)
    assert.equal(await restored.action(task), verify)
    restored.pumpAll()
    await drain()
    const [after] = store.load()
    checkAttempt(after, 'interrupted')
    assert.equal(after.tasks.length, 2)
    assert.equal(after.tasks.find((row) => row.id === upstream).status, 'completed')
    assert.ok(restored.projects[0].workers.every((w) => !w.run))
    const [visible] = restored.snapshot().projects
    assert.equal(visible.tasks.find((row) => row.id === verify).status, 'interrupted')
    const pending = visible.issues.filter((i) => !i.closed)
    assert.deepEqual(
      pending.map((i) => [i.kind, i.worker, i.task]),
      [['interrupted', qa, verify]],
    )
    assert.match(pending[0].reason, /workspace restarted/i)
    assert.deepEqual(
      after.issues.filter((i) => !i.closed).map((i) => i.id),
      [pending[0].id],
    )
    assert.deepEqual(starts, [run.key])
    assert.equal(requests.length, 2)
  },
)
