import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { catchUp } from '../src/attention/catchup.mjs'
import { reviewActivity } from '../src/overview/summary.mjs'

// The demo scheduler charges real mission allowances synchronously, without a provider.
function fixture(t) {
  let now = 100
  t.mock.method(Date, 'now', () => now)
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Beacon', null, 'main')
  p.demo = true
  p.workers = ['Lead', 'Release', 'Ops', 'Build', 'QA'].map((name) => ({ id: name, name, chat: [] }))
  db.save(p)
  const c = new Coordinator(db, new EventEmitter())
  const act = async (type, data) => {
    now++
    await c.action({ type, project: p.id, key: id(), ...data })
    return structuredClone(c.snapshot().projects[0])
  }
  const launch = (missionId = 'release', owners = ['Lead', 'Release', 'Ops']) =>
    act('launchMission', {
      missionId,
      goal: 'Ship rollout',
      turnLimit: 1,
      steps: owners.map((worker) => ({ id: worker, worker, title: 'Check ' + worker, deps: [] })),
    })
  const increase = (total, additional) =>
    act('usageMissionIncrease', { missionId: 'release', total, turnLimit: total, additional })
  const reopen = () => new Coordinator(db, new EventEmitter()).snapshot().projects[0]
  return { launch, increase, reopen, cancel: (id) => act('cancel', { id }) }
}

const usage = { kind: 'usage', id: 'budget:mission:release' }
const warnings = (p) => p.events.filter((e) => e.kind === 'warning')
const risks = (p) => catchUp([p]).filter((row) => row.kind === 'risk')
const historyById = (p) => new Map(reviewActivity([p]).map(({ e }) => [e.id, e]))

test('one live risk for two held stages clears after raising the limit, leaving reviewable history', async (t) => {
  const { launch, increase, reopen } = fixture(t)
  const held = await launch()
  assert.equal(held.usage.waits.length, 2)
  assert.deepEqual(
    catchUp([held]).map(({ kind, panel }) => [kind, panel]),
    [['risk', usage]],
  )
  const [warning] = warnings(held)
  const resumed = await increase(1, 3)
  assert.equal(resumed.usage.waits.length, 0)
  assert.equal(resumed.usage.missions[0].total, 3)
  assert.ok(resumed.tasks.every((task) => task.status === 'working'))
  assert.deepEqual(risks(resumed), [])

  const restored = reopen()
  assert.deepEqual(risks(restored), [])
  const past = historyById(restored).get(warning.id)
  assert.match(past.text, /^Past budget hold/)
  assert.equal(past.ref, warning.ref)
  assert.equal(past.detail, warning.detail)
  assert.deepEqual(warnings(restored), [warning])
  const updates = reviewActivity([resumed], warning.at)
  assert.ok(updates.every(({ e }) => e.at > warning.at))
  assert.ok(updates.some(({ e }) => e.kind === 'settings' && /from 1 to 4 turns/.test(e.text)))
})

test('a partial increase opens a fresh hold even though its task predates the review cutoff', async (t) => {
  const { launch, increase } = fixture(t)
  const held = await launch()
  const [prior] = warnings(held)
  const partial = await increase(1, 1)
  const [current] = warnings(partial)
  assert.equal(partial.usage.waits.length, 1)
  assert.equal(current.at, partial.events.find((e) => e.kind === 'settings').at)
  assert.equal(partial.issues[0].at, prior.at)
  const rows = catchUp([partial], prior.at)
  assert.deepEqual(
    rows.map(({ kind, panel, worker }) => [kind, panel, worker]),
    [['risk', usage, 'Ops']],
  )
  assert.deepEqual(catchUp([partial]), rows)
  assert.deepEqual(catchUp([partial], current.at), [])
  const history = historyById(partial)
  assert.match(history.get(prior.id).text, /^Past budget hold/)
  assert.equal(history.get(current.id).text, current.text)
  assert.deepEqual(risks(await increase(2, 2)), [])
})

test('cancelling the latest held task keeps the new hold visible for its sibling', async (t) => {
  const { launch, increase, cancel } = fixture(t)
  const [prior] = warnings(await launch('release', ['Lead', 'Release', 'Ops', 'QA']))
  const [warning] = warnings(await increase(1, 1))
  const p = await cancel(warning.ref)
  assert.deepEqual(warnings(p), [warning, prior])
  const legacy = structuredClone(p)
  for (const e of legacy.events) delete e.usage
  for (const snapshot of [p, legacy]) {
    assert.deepEqual(
      catchUp([snapshot], prior.at).map(({ kind, panel, worker }) => [kind, panel, worker]),
      [['risk', usage, 'QA']],
    )
    assert.ok(reviewActivity([snapshot]).some(({ e }) => /from 1 to 2 turns/.test(e.text)))
  }
})

test('usage metadata survives changed wording and prevents retired roots from claiming a live stage', async (t) => {
  const { launch, increase } = fixture(t)
  const [prior] = warnings(await launch())
  const p = await increase(1, 1)
  const [current] = warnings(p)
  const change = p.events.find((e) => e.kind === 'settings')
  const retired = {
    ...current,
    id: 'retired',
    at: current.at + 1,
    usage: { action: 'hold', root: 'mission:retired' },
  }
  p.events.unshift(retired, { ...retired, id: 'missing-root', usage: { action: 'hold' } })
  current.text = 'Review allowance'
  current.detail = 'Waiting for another turn.'
  change.text = 'Added a turn'
  assert.deepEqual(
    catchUp([p], prior.at).map((r) => [r.at, r.panel]),
    [[current.at, usage]],
  )
  const history = historyById(p)
  assert.equal(history.get(current.id).text, current.text)
  assert.equal(history.get(change.id).text, change.text)
  assert.match(history.get('retired').text, /^Past budget hold/)
  assert.match(history.get('missing-root').text, /^Past budget hold/)
})

test('a same-named parallel mission and unrelated warnings survive another mission’s release', async (t) => {
  const { launch, increase } = fixture(t)
  await launch()
  await launch('parallel', ['Build', 'QA'])
  const p = await increase(1, 3)
  const [active, resolved] = warnings(p)
  // Same task and worker, independent warning with no budget metadata.
  const generic = {
    id: 'other',
    kind: 'warning',
    worker: resolved.worker,
    ref: resolved.ref,
    at: resolved.at,
    text: 'Overlapping work',
    detail: 'Inspect checkout',
  }
  p.events.unshift(generic, { id: 'settings', kind: 'settings', at: generic.at, text: 'Changed theme' })
  const rows = catchUp([p])
  assert.equal(rows.length, 2)
  assert.ok(rows.every((row) => row.kind === 'risk'))
  assert.ok(rows.some((row) => row.panel.id === 'budget:mission:parallel' && row.worker === 'QA'))
  assert.ok(rows.some((row) => row.title === generic.text && row.panel.source === generic.id))
  const history = historyById(p)
  assert.equal(history.get(active.id).text, active.text)
  assert.match(history.get(resolved.id).text, /^Past budget hold/)
  assert.equal(history.get(generic.id).text, generic.text)
  assert.ok(!history.has('settings'))
})

test('a message hold reopens independently across projects and never counts a capacity wait', () => {
  const reason = 'Automatic peer turns reached their limit for this budget.'
  const wait = { worker: 'qa', message: 'reply', root: 'message:chain', kind: 'peer', reason }
  const warning = {
    id: 'again',
    at: 12,
    worker: 'qa',
    kind: 'warning',
    ref: 'reply',
    text: 'Budget decision needed in Usage',
    detail: reason,
  }
  const renewal = {
    id: 'renew',
    at: 12,
    kind: 'settings',
    text: 'Renewed the turn budget for one message chain',
  }
  const project = {
    id: 'reopened',
    workers: [],
    tasks: [],
    notes: [],
    messages: [],
    issues: [],
    usage: { waits: [wait] },
    events: [warning, renewal, { ...warning, id: 'earlier' }],
  }
  const other = { ...project, id: 'capacity', usage: { waits: [{ ...wait, kind: 'capacity' }] } }
  assert.deepEqual(
    catchUp([other, project]).map(({ project, panel }) => [project.id, panel]),
    [['reopened', { kind: 'usage', id: 'budget:message:chain' }]],
  )
  assert.equal(historyById(project).get('again').text, warning.text)
  assert.match(historyById(project).get('earlier').text, /^Past budget hold/)
  assert.match(historyById(other).get('again').text, /^Past budget hold/)
  assert.equal(historyById(other).get('renew').text, renewal.text)
})
