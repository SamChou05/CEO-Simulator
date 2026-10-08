import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import test from 'node:test'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { ClaudeClient } from '../server/providers/claude/client.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { claudeFixture } from './helpers/claude-cli.mjs'
import { until } from './helpers/codex-loopback.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const accountId = 'claude_demo'
const selection = { model: 'claude-sonnet-4-6', effort: 'medium' }
const profile = { name: 'Analyst', role: 'Summarize', receiveDelegation: false, ...selection }

// Keep Codex busy until Claude has finished. Neither connection talks to a provider.
class FakeCodex extends EventEmitter {
  online = true
  signedIn = true
  accountDefault = 'codex-test'
  calls = []
  async rpc(method, params) {
    this.calls.push({ method, params })
    if (method === 'thread/start') return { thread: { id: 'codex-thread', status: { type: 'idle' } } }
    if (method === 'turn/start') return { turn: { id: 'codex-turn', status: 'inProgress' } }
    if (method === 'thread/name/set') return {}
    throw new Error('Unexpected Codex request: ' + method)
  }
  finish() {
    const threadId = 'codex-thread',
      turnId = 'codex-turn'
    const item = { type: 'agentMessage', id: id(), phase: 'final_answer', text: 'PRIVATE_CODEX_RESULT' }
    this.emit('event', { method: 'item/completed', params: { threadId, turnId, item } })
    this.emit('event', {
      method: 'turn/completed',
      params: { threadId, turn: { id: turnId, status: 'completed', items: [item] } },
    })
  }
  close() {}
}

function checkLaunch(call, cwd, session, first) {
  assert.equal(call.cwd, cwd)
  const { args } = call
  const value = (flag) => {
    assert.ok(args.includes(flag), flag)
    return args[args.indexOf(flag) + 1]
  }
  assert.equal(value('--tools'), '')
  assert.equal(value('--max-turns'), '1')
  assert.equal(value('--disallowedTools'), 'mcp__*')
  assert.equal(value('--setting-sources'), 'user')
  assert.equal(value('--model'), selection.model)
  assert.equal(value('--effort'), selection.effort)
  for (const flag of ['--safe-mode', '--strict-mcp-config', '--disable-slash-commands'])
    assert.ok(args.includes(flag), flag)
  assert.deepEqual(args.slice(-2), [first ? '--session-id' : '--resume', session])
}

test(
  'a named Claude worker runs only isolated text tasks alongside Default and resumes its own session',
  { timeout: 15000 },
  async (t) => {
    const { executable, home, cwd, calls } = claudeFixture(t)
    const root = temporaryRepository(t)
    const db = new Store(join(root, '.git', 'mixed.sqlite'))
    t.after(() => db.close())
    const seed = makeProject('Mixed', root, 'main')
    seed.notes.push({ id: id(), text: 'PRIVATE_FINDING', decision: false, at: 1 })
    db.save(seed)
    const codex = new FakeCodex()
    const claude = new ClaudeClient({ executable, home, workspace: cwd, selection })
    const pool = new CodexPool([
      { id: 'default', name: 'Default', client: codex },
      { id: accountId, name: 'Claude', client: claude },
    ])
    try {
      await pool.connect()
      assert.ok(pool.forAccount(accountId).signedIn)
      // Observe the accepted turn synchronously through Coordinator's notification.
      // Polling for a live handle could miss the fast fixture's entire turn.
      const ready = Promise.withResolvers()
      let analyst
      const c = new Coordinator(
        db,
        pool,
        () => {
          if (!analyst) return
          if (analyst.run?.turn) ready.resolve(analyst.run.turn)
          else if (p.issues.some((i) => i.worker === analyst.id && !i.closed)) ready.resolve()
        },
        { observeCheckout: () => ({ branch: 'main', dirty: false }) },
      )
      const [p] = c.projects
      const act = (type, data) => c.action({ type, project: p.id, key: id(), ...data })
      const task = (key) => p.tasks.find((row) => row.id === key)
      const writer = await act('worker', { name: 'Writer', role: 'Docs', accountId: 'default' })
      const worker = await act('worker', { ...profile, accountId })
      analyst = p.workers.find((w) => w.id === worker)
      const primary = p.workers.find((w) => w.id === writer)
      assert.equal(analyst.accountId, accountId)
      const pin = await act('note', { text: 'PRIVATE_OLD_DECISION', decision: true })
      const other = await act('task', {
        worker: writer,
        title: 'PRIVATE_CODEX_GOAL',
        context: 'PRIVATE_CODEX_CONTEXT',
      })
      await until(() => primary.run?.turn, 'Codex turn')
      const requests = []
      let thread
      for (const n of [1, 2]) {
        const brief = { goals: 'Brief edition ' + n, constraints: 'Limit ' + n, conventions: 'Résumé ' + n }
        const decision = 'Decision edition ' + n
        await act('brief', { ...brief, expectedRevision: n })
        await act('note', { id: pin, text: decision, expectedRevision: n })
        const request = {
          key: id(),
          worker,
          title: 'Summarize batch ' + n,
          context: 'Context for ' + n,
          expected: 'Expected format ' + n,
          decisionRefs: [{ id: pin, revision: n + 1 }],
        }
        requests.push(request)
        const key = await act('task', request)
        assert.equal(key, request.key)
        if (n === 1) {
          const expectedTurnId = await ready.promise
          assert.ok(expectedTurnId, p.issues.find((i) => i.worker === worker)?.reason)
          assert.equal(primary.run.turn, 'codex-turn')
          assert.equal(analyst.run.turn, expectedTurnId)
          assert.equal(await act('task', request), key)
          await assert.rejects(act('chat', { worker, text: 'UNSUPPORTED_STEER', expectedTurnId }))
        }
        await until(() => !analyst.run && task(key).status !== 'queued', 'Claude task completed')
        assert.equal(task(key).status, 'completed', p.issues[0]?.reason)
        assert.equal(await act('task', request), key)
        thread ??= analyst.codex
        assert.equal(analyst.codex, thread)
        assert.equal(pool.accountOf(thread), accountId)
        assert.equal(calls().length, n)
        const call = calls()[n - 1]
        const session = calls()[0].args.at(-1)
        assert.notEqual(session, thread)
        checkLaunch(call, cwd, session, n === 1)
        for (const field of [
          request.title,
          request.context,
          request.expected,
          decision,
          ...Object.values(brief),
        ])
          assert.ok(call.text.includes(field), field)
        assert.doesNotMatch(call.text, /PRIVATE_|UNSUPPORTED_STEER|relay_delegate|relay_send|RELAY_/)
        assert.ok(!call.text.includes(root))
        if (n === 2)
          assert.doesNotMatch(call.text, /Summarize batch 1|Decision edition 1|Brief edition 1|Answer to /)
        assert.equal(task(key).result, 'Answer to ' + call.text)
        if (n === 1) {
          assert.equal(task(other).status, 'working')
          codex.finish()
          await until(() => !primary.run, 'Default completed')
          assert.equal(task(other).result, 'PRIVATE_CODEX_RESULT')
        }
      }
      const [saved] = db.load()
      assert.equal(saved.tasks.length, 3)
      assert.deepEqual(saved.issues, [])
      const defaultJob = saved.tasks.find((row) => row.id === other)
      assert.equal(defaultJob.attempts.length, 1)
      assert.equal(defaultJob.attempts[0].worker, writer)
      assert.equal(defaultJob.attempts[0].accountId ?? 'default', 'default')
      assert.equal(saved.calls['action:' + other].result, other)
      const history = saved.workers.find((w) => w.id === worker).chat
      assert.deepEqual(
        history.map((x) => [x.role, x.text]),
        requests.flatMap((r, i) => [
          ['user', r.title],
          ['agent', 'Answer to ' + calls()[i].text],
        ]),
      )
      const turns = new Set()
      for (const r of requests) {
        const job = saved.tasks.find((t) => t.id === r.key)
        assert.equal(saved.calls['action:' + r.key].result, r.key)
        assert.equal(job.attempts.length, 1)
        const [attempt] = job.attempts
        assert.equal(attempt.provider, 'claude')
        assert.equal(attempt.cwd, '')
        assert.equal(attempt.shared, false)
        assert.ok(
          !attempt.concurrent && !attempt.recovery && !attempt.before.revision && !attempt.after.revision,
        )
        assert.equal(attempt.accountId, accountId)
        assert.equal(attempt.worker, worker)
        assert.deepEqual(attempt.decisionRefs, r.decisionRefs)
        assert.deepEqual(attempt.settings, selection)
        assert.equal(attempt.status, 'completed')
        assert.ok(attempt.turn)
        turns.add(attempt.turn)
      }
      assert.equal(turns.size, 2)
      assert.ok(!JSON.stringify(saved).includes(calls()[0].args.at(-1)))
      await assert.rejects(act('editWorker', { id: worker, ...profile, lead: true }))
      assert.ok(!analyst.lead)
      assert.ok(!task(other).attempts[0].concurrent)
      for (const patch of [
        { requireCheck: true },
        { files: 'index.js' },
        { deps: [other] },
        { attachment: 'secret', tools: ['tool'] },
      ])
        await assert.rejects(
          act('task', { worker, title: 'Requires commands', ...patch }),
          /Claude|text assignment|check/i,
        )
      await assert.rejects(
        act('task', { worker: writer, title: 'Unsupported dependency', deps: [requests[0].key] }),
        /Claude/,
      )
      await assert.rejects(act('message', { to: worker, kind: 'message', text: 'unsupported' }), /Claude/)
      assert.equal(p.messages.length, 0)
      assert.equal(p.tasks.length, 3)
      assert.equal(calls().length, 2)
      assert.equal(codex.calls.filter((x) => x.method === 'turn/start').length, 1)
      assert.doesNotMatch(JSON.stringify(codex.calls), /Summarize batch|UNSUPPORTED_STEER|Requires commands/)
      assert.deepEqual(
        c.snapshot().projects[0].usage.workers.map((w) => [w.worker, w.turns]),
        [
          [writer, 1],
          [worker, 2],
        ],
      )
      const reviewTask = await act('task', { worker, title: 'Please review', review: true })
      await until(() => !analyst.run && task(reviewTask).status === 'blocked', 'Review pending')
      const issue = p.issues.find((row) => row.task === reviewTask)
      const result = task(reviewTask).result
      assert.ok(result)
      await assert.rejects(act('resolve', { id: issue.id, answer: 'Edit', revise: true }), /Claude/)
      assert.equal(task(reviewTask).result, result)
      assert.ok(!issue.closed)
      await act('resolve', { id: issue.id, answer: 'Accept result' })
      assert.equal(task(reviewTask).status, 'completed')
      assert.equal(calls().length, 3)
    } finally {
      pool.close()
      await claude.close()
    }
  },
)
