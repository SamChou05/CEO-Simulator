// Four real Codex threads, synthetic model responses, two temporary repositories.
// The two exports are explicit developer actions. Follow-up coordination should
// require only one result review, even after a cold restart and lost receipts.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { join } from 'node:path'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id } from '../server/store.mjs'
import { approveFromOverview } from './helpers/overview-approval.mjs'
import { activeMarker, providerGroup } from './helpers/context-groups.mjs'
import { isolated, tool, until } from './helpers/codex-loopback.mjs'

test(
  'a reviewed contract crosses repositories, survives restart and releases QA after a peer reply',
  { timeout: 30000 },
  async (t) => {
    const passage = 'Expiry is seven days 🌿'
    const contract = 'GET /session returns expiresAt.'
    const draft = 'PRIVATE API research. ' + contract + ' PRIVATE migration notes.'
    const ask = 'How should an expired session appear?'
    const answer = 'Display the sign-in link.'
    let web, message
    const turns = []
    const { c, root, requests } = await isolated(t, async ({ input }, n) => {
      if (n === 1) return draft
      assert.doesNotMatch(JSON.stringify(input), /PRIVATE/)
      const user = input
        .filter((row) => row.role === 'user')
        .flatMap((row) => row.content.map((part) => part.text))
      const latest = user.at(-1)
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
    const result = await relay.action(handoff)
    message = (await relay.action(share)).message
    const verification = {
      project: webId,
      type: 'task',
      key: id(),
      worker: qa,
      title: 'Verify login',
      deps: [result.task],
    }
    const verifyId = await relay.action(verification)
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
    assert.equal(web.messages.length, 1)
    await act(webId, 'pause', { paused: false, expectedRevision: 1 })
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
    assert.equal(web.messages.length, 3)
    assert.ok(web.messages.every((row) => row.state === 'acted'))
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
    assert.equal(new Set(turns).size, 4)
    assert.deepEqual(
      web.tasks.map((row) => row.attempts.length),
      [2, 1],
    )
    assert.deepEqual(
      project(apiId).tasks.map((row) => row.attempts.length),
      [1],
    )
  },
)
