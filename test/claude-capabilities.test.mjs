import assert from 'node:assert/strict'
import test from 'node:test'
import { newTask } from '../server/assignments.mjs'
import { addChat } from '../server/conversation.mjs'
import { endAttempt, recordAttempt } from '../server/handoffs.mjs'
import { claudeTurnHold } from '../server/providers/claude/capabilities.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { resolveTurnSettings } from '../server/turn-settings.mjs'
import { saveDispatch } from '../server/turn-write.mjs'
import { usageEnded } from '../server/usage/index.mjs'
import { newWorker } from '../server/worker-profiles.mjs'

function reserve(project, worker, binding, fields) {
  const task = newTask(project, worker, { title: 'Explain UTF-8', worker: worker.id, ...fields })
  project.tasks.push(task)
  const run = (worker.run = { key: id(), task: task.id, delivery: undefined })
  task.status = 'working'
  const attempt = recordAttempt(project, worker, run, task, { dirty: false })
  attempt.accountId = worker.accountId
  run.settings = attempt.settings = Object.freeze(
    resolveTurnSettings(project, worker, {
      accounts: [
        {
          id: binding.accountId,
          provider: 'claude',
          models: [{ id: binding.model, efforts: [binding.effort] }],
        },
      ],
    }),
  )
  const request = { cwd: binding.cwd, prompt: task.title }
  return { project, worker, task, binding, request }
}

function fixture() {
  const project = makeProject('Trial', '/fixtures/repository', 'main')
  project.model = 'codex-default'
  const binding = {
    version: '2.1.251',
    status: 'signed-in',
    accountId: 'claude_private',
    threadId: 'acct:claude_private:' + Buffer.from(id()).toString('base64url'),
    model: 'claude-sonnet-4-6',
    effort: 'medium',
    cwd: '/fixtures/private',
    busy: false,
    retired: false,
  }
  const { accountId, model, effort, cwd } = binding
  const worker = newWorker(
    project,
    { key: 'analyst', name: 'Analyst', role: 'Summarize', receiveDelegation: false, model, effort },
    { accountId, models: [{ id: model, efforts: [effort] }] },
    { provider: 'claude', accountId, codex: binding.threadId, cwd },
  )
  project.workers.push(worker)
  return reserve(project, worker, binding)
}

function held(input) {
  const before = structuredClone(input)
  const reason = claudeTurnHold(input)
  assert.ok(typeof reason === 'string' && reason.length > 0)
  assert.doesNotMatch(reason, /private|fixtures|acct:|Explain UTF-8/)
  assert.deepEqual(input, before)
}

test('two independent reservations on the same handle allow text, review and current decision pins', (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const coordinator = { persist: (p) => db.save(p), changed() {} }
  const first = fixture()
  const { project: p, worker: w, binding } = first
  const submit = (input) => {
    const before = structuredClone(input)
    assert.equal(claudeTurnHold(input), undefined)
    assert.deepEqual(input, before)
    const [attempt] = input.task.attempts
    saveDispatch(coordinator, p, w, { attempt, deferred: [] })
    held(input) // a committed reservation cannot be submitted twice
    w.run.turn = id()
    addChat(w, 'user', input.task.title, w.run.key)
    addChat(w, 'agent', 'Answer')
    usageEnded(p, w)
    endAttempt(p, w.run, 'completed')
    input.task.status = 'completed'
    w.run = null
  }
  submit(first)
  w.pos = { x: 1, y: 2 }
  w.queueRevision = 2
  w.imported = undefined
  p.notes.push({ id: 'doc', decision: true, revision: 2, text: 'Use plain English.' })
  const second = reserve(p, w, binding, {
    title: 'Summarize it',
    context: 'One sentence',
    expected: 'Short',
    review: true,
    decisionRefs: [{ id: 'doc', revision: 2 }],
  })
  p.notes[0].revision++
  held(second)
  p.notes[0].revision--
  submit(second)
  assert.equal(Object.keys(db.load()[0].usage.roots).length, 2)
  assert.equal(w.codex, binding.threadId)
})

test('no account fallback, imported threads, duplicate identities or stale handles', () => {
  held(undefined)
  for (const key of ['binding', 'project', 'worker', 'task', 'request']) {
    const f = fixture()
    delete f[key]
    held(f)
  }
  for (const key of Object.keys(fixture().binding)) {
    const f = fixture()
    delete f.binding[key]
    held(f)
  }
  for (const change of [
    (f) => (f.worker = { ...f.worker }),
    (f) => (f.task = { ...f.task }),
    (f) => f.project.tasks.push({ ...f.task }),
    (f) => f.project.workers.push({ ...f.worker }),
    (f) => f.project.workers.push({ id: 'other', codex: f.worker.codex }),
    (f) => (f.worker.provider = 'codex'),
    (f) => (f.binding.accountId = 'other'),
    (f) => (f.worker.accountId = f.binding.accountId = 'default'),
    (f) => (f.binding.status = 'unknown'),
    (f) => (f.binding.version = '2.1.168'),
    (f) => (f.binding.busy = true),
    (f) => (f.binding.retired = true),
    (f) => (f.binding.threadId = 'other'),
    (f) => (f.binding.threadId = f.worker.codex = 'acct:claude_private:bad:value'),
    (f) => (f.worker.codex = f.binding.threadId = id()),
    (f) => (f.worker.codex = f.binding.threadId = 'acct:other:YWJj'),
    (f) => (f.request.cwd = '/elsewhere'),
    (f) => (f.worker.cwd = '/elsewhere'),
    (f) => (f.worker.run.task = 'other'),
    (f) => (f.task.worker = 'other'),
    (f) => (f.task.attempts[0].worker = 'other'),
    (f) => f.task.attempts.unshift({ status: 'interrupted' }),
    (f) => (f.task.attempts[0].turn = id()),
    (f) => (f.worker.run.settings = { model: f.binding.model, effort: 'high' }),
  ]) {
    const f = fixture()
    change(f)
    held(f)
  }
})

test('no command, file, recovery, delivery or approval route', () => {
  const patches = {
    binding: [{ mode: 'plan' }, { sessionId: id() }, { tools: ['read'] }, { fast: true }],
    request: [
      { sessionId: undefined },
      { tools: [] },
      { approvalPolicy: 'never' },
      { permissionMode: 'auto' },
      { env: {} },
      { flags: [] },
      { mode: 'resume' },
      { prompt: ' ' },
      { prompt: '\0' },
      { prompt: '\ud800' },
      { prompt: '🌏'.repeat(16385) },
    ],
    worker: [
      { lead: true },
      { receiveDelegation: true },
      { receiveDelegation: undefined },
      { codex: 'other' },
      { imported: true },
      { forkPoint: {} },
      { run: {} },
      { archived: true },
      { queuePaused: true },
      { tools: ['relay_send'] },
      { effortHold: 'Unknown model' },
    ],
    task: [
      { parent: 'lead' },
      { delegation: { mode: 'project' } },
      { delegatedByLead: true },
      { requireCheck: true },
      { checkAfterDelegation: true },
      { files: 'api' },
      { codeDeps: ['source'] },
      { deps: ['source'] },
      { decisionRefs: [{ id: 'doc', revision: 1 }] },
      { evidence: { kind: 'files' } },
      { planOnly: true },
      { continuation: 'Resume' },
      { handoff: {} },
      { moveNote: {} },
      { status: 'queued' },
      { attachments: ['x'] },
      { unknownMode: true },
    ],
    project: [
      { demo: true },
      { paused: true },
      { storageHold: {} },
      { issues: [{ worker: 'analyst', kind: 'permission' }] },
      { messages: [{ state: 'sent', to: 'analyst', defer: true }] },
    ],
  }
  for (const [key, rows] of Object.entries(patches))
    for (const patch of rows) {
      const f = fixture()
      Object.assign(f[key], patch)
      held(f)
    }
  for (const key of ['delivery', 'turn', 'planning', 'checking', 'stop', 'leadGrant']) {
    const f = fixture()
    f.worker.run[key] = true
    held(f)
  }
  for (const cwd of ['/fixtures', '/fixtures/repository', '/fixtures/repository/sub', 'relative']) {
    const f = fixture()
    f.worker.cwd = f.request.cwd = f.binding.cwd = cwd
    held(f)
  }
  const f = fixture()
  f.request.prompt = '🌏'.repeat(16384)
  assert.equal(claudeTurnHold(f), undefined)
  f.project.workers.push({ id: 'other', cwd: f.request.cwd })
  held(f)
})

test('require explicit worker model and effort even when project defaults match', () => {
  const f = fixture()
  f.project.effortPolicy = 'medium'
  held(f)
  f.project.effortPolicy = 'off'
  f.worker.effort = ''
  f.project.effort = 'medium'
  held(f)
  f.worker.effort = 'medium'
  f.project.effort = 'high'
  assert.equal(claudeTurnHold(f), undefined)
  f.worker.model = 'claude-other'
  held(f)
  const setSelection = (model, effort) => {
    f.worker.model = f.binding.model = model
    f.worker.effort = f.binding.effort = effort
    f.worker.run.settings = f.task.attempts[0].settings = { model, effort }
  }
  setSelection('alias', 'medium')
  held(f)
  setSelection('claude-test', 'max')
  held(f)
  setSelection('claude-test', 'high')
  assert.equal(claudeTurnHold(f), undefined)
})
