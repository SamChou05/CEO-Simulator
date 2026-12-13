import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { assignmentVersion } from '../server/assignment-version.mjs'
import { missionVersion } from '../server/missions/authority.mjs'

const {
  outputFiles: [bundle],
} = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('..', import.meta.url)),
    contents: `
      export { moveAdvice } from './src/details/moveAdvice'
      export { observeQuota } from './src/usage/quotaObservation'
    `,
  },
  write: false,
  format: 'esm',
  bundle: true,
  minify: true,
})
const { moveAdvice, observeQuota } = await import(
  'data:text/javascript;base64,' + Buffer.from(bundle.contents).toString('base64')
)

const now = 100000
function fixture(account = 'default') {
  const order = [
    { id: 'work', name: 'Studio' },
    { id: account, name: 'Default' },
  ]
  const catalog = {
    online: true,
    signedIn: true,
    defaultModel: 'atlas',
    models: [{ id: 'atlas', efforts: ['medium', 'high'] }],
  }
  const accounts = order.map((a) => ({ ...a, ...structuredClone(catalog) }))
  const workers = ['owner', 'near', 'far'].map((id) => ({
    id,
    name: 'Sky',
    role: 'Engineer',
    chat: [],
    nextSettings: { model: 'atlas', effort: 'medium' },
  }))
  const [owner, near, far] = workers
  owner.accountId = 'work'
  if (account !== 'default') near.accountId = far.accountId = account
  far.cwd = '/isolated'
  const task = {
    id: 'guide',
    worker: owner.id,
    title: 'Review guide',
    files: 'docs/api.md',
    deps: [],
    at: 1,
    status: 'queued',
  }
  task.assignmentVersion = assignmentVersion(task)
  const p = {
    id: 'project',
    cwd: '/repo',
    branch: 'main',
    workers,
    tasks: [task],
    issues: [],
    messages: [],
    effortPolicy: 'medium',
    accountRecommendations: { revision: 1, order },
    usage: {
      limits: { concurrent: 2 },
      workers: workers.map((w) => ({ worker: w.id, active: false })),
      waits: [],
    },
  }
  const snapshot = { ...catalog, accounts, projects: [p] }
  for (const w of workers) w.missionVersion = missionVersion(p, w, snapshot)
  const advice = (time = now) => moveAdvice(p, task, snapshot, time)
  return { owner, near, far, p, task, snapshot, accounts, advice }
}

test('compares only other agents by approved account order and role preference, without changing assignments', () => {
  const { p, task, owner, near, far, accounts, advice, snapshot } = fixture()
  far.accountId = 'work'
  far.missionVersion = missionVersion(p, far, snapshot)
  const before = structuredClone(p)
  assert.equal(advice().suggestion.to, far)
  assert.deepEqual(p, before)
  p.accountRecommendations.rolePreferences = { worker: 'default' }
  const { suggestion, rows } = advice()
  assert.deepEqual(
    rows.map((row) => row.id),
    ['default', 'work'],
  )
  assert.equal(suggestion.to, near)
  assert.equal(suggestion.account, 'Default')
  for (const term of [/atlas/i, /medium/i, /quota.*unchecked/i, /permission.*unknown/i])
    assert.match(suggestion.reason, term)
  accounts[1].online = false
  assert.equal(advice().suggestion.to, far)
  accounts[1].online = true
  accounts[0].online = false
  owner.nextSettings = { model: 'atlas' }
  owner.effortHold = 'Reconnect'
  owner.missionVersion = missionVersion(p, owner, snapshot)
  assert.match(advice().rows.find((r) => r.id === 'work').detail, /offline/i)
  delete p.accountRecommendations.rolePreferences
  assert.equal(advice().suggestion.to, near)
  assert.equal(task.worker, 'owner')
  p.accountRecommendations.order.pop()
  assert.equal(advice()?.suggestion, undefined)
})

test('ordinary held or stopped tasks remain reviewable, but never during a live bind', () => {
  for (const status of ['waiting', 'failed', 'interrupted']) {
    const { task, owner, near, advice } = fixture()
    task.status = status
    if (status !== 'waiting')
      task.attempts = [{ id: 'last', worker: owner.id, status, startedAt: 1, endedAt: 2 }]
    assert.equal(advice().suggestion.to, near, status)
  }
  const { task, owner, advice } = fixture()
  owner.run = { task: task.id, key: 'connecting' }
  assert.equal(advice()?.suggestion, undefined)
})

test('no advice outside ordinary reassignment or without approved accounts', () => {
  for (const patch of [
    { status: 'working' },
    { status: 'completed' },
    { status: 'cancelled' },
    { planOnly: true },
    { checkRuns: [{ status: 'running' }] },
    { handoff: {} },
    { moveCommit: {} },
    { evidence: { kind: 'check' } },
    { evidence: { kind: 'handoff' } },
  ]) {
    const { task, advice } = fixture()
    Object.assign(task, patch)
    assert.equal(advice(), undefined, JSON.stringify(patch))
  }
  const { p, advice } = fixture()
  p.demo = true
  assert.equal(advice(), undefined)
  delete p.demo
  p.accountRecommendations.order = []
  assert.equal(advice(), undefined)
})

test('stale snapshots, ambiguous identities and mismatched account settings cannot suggest a recipient', () => {
  for (const change of [
    (f) => (f.p.activityStale = true),
    (f) => (f.p.storageHold = { id: 'retry' }),
    (f) => (f.snapshot.projects = [structuredClone(f.p)]),
    (f) => f.p.tasks.push({ ...f.task }),
    (f) => f.p.accountRecommendations.order.push({ ...f.p.accountRecommendations.order[1] }),
    (f) => (f.owner.threadAccountMismatch = true),
    (f) => (f.owner.archived = true),
    (f) => f.p.workers.push({ ...f.near }),
    (f) => f.accounts.push({ ...f.accounts[1] }),
    (f) => (f.accounts[1].name = 'Renamed'),
    (f) => (f.accounts[1].signedIn = false),
    (f) => (f.near.threadAccountMismatch = true),
    (f) => (f.near.missionVersion = undefined),
    (f) => (f.task.assignmentVersion = undefined),
    (f) => (f.near.lead = true),
    (f) => (f.near.nextSettings.model = 'other'),
    (f) => (f.near.effort = 'high'),
    (f) => (f.accounts[1].models = []),
  ]) {
    const f = fixture()
    f.far.archived = true
    change(f)
    assert.equal(f.advice()?.suggestion, undefined, String(change))
  }
  const { p, task, snapshot } = fixture()
  assert.equal(moveAdvice(p, { ...task }, snapshot, now)?.suggestion, undefined)
  assert.equal(moveAdvice(p, task, undefined, now)?.suggestion, undefined)
})

test('busy or held agents yield to a different same-name agent, respecting global limits', () => {
  for (const change of [
    (f) => (f.near.archived = true),
    (f) => (f.near.queuePaused = true),
    (f) => (f.near.effortHold = 'Unsupported effort'),
    (f) => (f.p.usage.workers[1].active = true),
    (f) => f.p.usage.waits.push({ worker: 'near', kind: 'turns' }),
    (f) => f.p.issues.push({ kind: 'permission', worker: 'near' }),
    (f) => f.p.messages.push({ state: 'sent', kind: 'message', to: 'near' }),
    (f) => f.p.tasks.push({ id: 'other', worker: 'near', status: 'queued', deps: [] }),
  ]) {
    const f = fixture()
    assert.equal(f.advice().suggestion.to, f.near)
    change(f)
    assert.equal(f.advice().suggestion.to, f.far, String(change))
  }
  const { p, snapshot, advice } = fixture()
  p.paused = true
  assert.equal(advice()?.suggestion, undefined)
  p.paused = false
  snapshot.workspaceCapacity = { limit: 1, occupied: 1, connecting: 0, revision: 1 }
  assert.equal(advice()?.suggestion, undefined)
  delete snapshot.workspaceCapacity
  p.usage.limits.concurrent = 1
  p.usage.workers[0].active = true
  assert.equal(advice()?.suggestion, undefined)
})

test('a child cannot move to the parent agent or rely on a missing parent', () => {
  const { task, p, far, advice } = fixture()
  task.parent = 'parent'
  task.assignmentVersion = assignmentVersion(task)
  assert.equal(advice()?.suggestion, undefined)
  p.tasks.push({ id: task.parent, worker: 'near', status: 'waiting', deps: [task.id] })
  const { suggestion, rows } = advice()
  assert.equal(suggestion.to, far)
  assert.deepEqual(
    rows[1].agents.map((a) => a.to.id),
    [far.id],
  )
})

test('active file overlap is checkout-specific, including worktree changes', () => {
  const { p, near, far, snapshot, advice } = fixture()
  snapshot.projects.push({ id: 'other', tasks: [{ checkRuns: [{ status: 'running', cwd: p.cwd }] }] })
  assert.equal(advice().suggestion.to, far)
  snapshot.projects.pop()
  p.tasks.push({ id: 'edit', worker: 'owner', status: 'working', files: 'docs', deps: [] })
  assert.equal(advice().suggestion.to, far)
  delete far.cwd
  assert.equal(advice()?.suggestion, undefined)
  assert.match(advice().rows.find((row) => row.id === 'default').detail, /overlap|files|scope/i)
  p.tasks.at(-1).status = 'completed'
  assert.equal(advice().suggestion.to, near)
})

test('review identity follows assignment, source, destination and approved account versions', () => {
  const { task, owner, near, p, advice } = fixture()
  let stamp = advice().suggestion.stamp
  assert.ok(stamp)
  assert.equal(advice(now + 1).suggestion.stamp, stamp)
  for (const change of [
    () => {
      task.title = 'Changed'
      task.assignmentVersion = assignmentVersion(task)
    },
    () => (owner.missionVersion = 'updated-owner'),
    () => (near.missionVersion = 'updated-recipient'),
    () => p.accountRecommendations.revision++,
  ]) {
    change()
    const next = advice().suggestion.stamp
    assert.notEqual(next, stamp, String(change))
    stamp = next
  }
})

test('observed quota expiry invalidates the suggestion at the exact reset time', async () => {
  // Quota observations live in tab memory, so isolate this account from other cases.
  const { accounts, near, advice } = fixture('quota-test')
  const until = now + 5000
  const report = (usedPercent) =>
    observeQuota(accounts[1], async () => ({
      status: 'ok',
      checkedAt: now,
      buckets: [{ label: 'Codex', windows: [{ usedPercent, resetsAt: until }] }],
    }))
  await report(100)
  assert.equal(advice()?.suggestion, undefined)
  await report(20)
  assert.equal(advice().until, until)
  assert.equal(advice(until - 1).suggestion.to, near)
  assert.ok(advice(until - 1).rows[1].agents[1].choice)
  const expired = advice(until)
  assert.equal(expired.suggestion, undefined)
  assert.deepEqual(expired.rows[1].agents, [])
})

test('same-name alternatives keep roster order and bind recommendation changes in both directions', () => {
  const { near, far, advice } = fixture()
  const { suggestion, rows } = advice()
  assert.deepEqual(rows[0].agents, [])
  const [first, other] = rows[1].agents
  assert.equal(first.to, near)
  assert.equal(first.choice, suggestion)
  assert.equal(other.to, far)
  assert.equal(other.choice.to, far)
  assert.notEqual(other.choice.stamp, first.choice.stamp)
  assert.equal(other.choice.stamp, advice(now + 1).rows[1].agents[1].choice.stamp)

  near.queuePaused = true
  const promoted = advice()
  assert.deepEqual(promoted.rows[1].agents[0], { to: near, wait: 'Agent queue paused' })
  assert.equal(promoted.suggestion, promoted.rows[1].agents[1].choice)
  assert.notEqual(promoted.suggestion.stamp, other.choice.stamp)
  near.queuePaused = false
  assert.notEqual(promoted.suggestion.stamp, advice().rows[1].agents[1].choice.stamp)
})

test('held matches explain their own waits without offering a hidden fallback', () => {
  const { p, near, far, accounts, advice } = fixture()
  p.tasks.push({ id: 'edit', worker: 'owner', status: 'working', files: 'docs', deps: [] })
  far.queuePaused = true
  const { rows, suggestion } = advice()
  assert.equal(suggestion, undefined)
  assert.deepEqual(rows[1].agents, [
    { to: near, wait: 'Files in use · overlap review' },
    { to: far, wait: 'Agent queue paused' },
  ])
  assert.equal(rows[1].detail, rows[1].agents[0].wait)
  far.queuePaused = false
  accounts[1].online = false
  assert.deepEqual(advice().rows[1].agents, [])
  accounts[1].online = true
  accounts.push({ ...accounts[1] })
  assert.deepEqual(advice().rows[1].agents, [])
})

test('choices across duplicate account names bind the exact profile and recipient version', () => {
  const { p, task, near, far, accounts, snapshot, advice } = fixture()
  accounts[0].name = p.accountRecommendations.order[0].name = 'Default'
  far.accountId = 'work'
  far.missionVersion = missionVersion(p, far, snapshot)
  near.chat.push({ text: 'private chat' })
  task.context = 'private instructions'
  task.assignmentVersion = assignmentVersion(task)
  const { suggestion, rows } = advice()
  assert.deepEqual(
    rows.map((r) => r.name),
    ['Default (work)', 'Default (default)'],
  )
  assert.equal(suggestion, rows[0].agents[0].choice)
  assert.equal(suggestion.account, rows[0].name)
  const alternate = rows[1].agents[0].choice
  assert.equal(alternate.account, rows[1].name)
  assert.equal(alternate.to, near)
  assert.doesNotMatch(alternate.stamp, /private|docs\/api/)
  near.missionVersion = 'changed'
  assert.notEqual(advice().rows[1].agents[0].choice.stamp, alternate.stamp)
  near.threadAccountMismatch = true
  assert.deepEqual(advice().rows[1].agents, [])
  p.workers.push({ ...far })
  assert.deepEqual(advice().rows, [])
})

test('current waits do not predict queue order or delivery after a move', () => {
  const { p, task, advice } = fixture()
  p.tasks.push({ id: 'later', worker: 'near', status: 'queued', deps: [] })
  p.messages.push({ id: 'ask', kind: 'question', state: 'sent', task: task.id, from: 'owner', to: 'far' })
  const { suggestion, rows } = advice()
  assert.equal(suggestion, undefined)
  assert.deepEqual(
    rows[1].agents.map((a) => a.wait),
    ['Has queued work', 'Has a pending message'],
  )
})
