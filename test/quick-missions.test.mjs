import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const entryPoints = [fileURLToPath(new URL('../src/quickMissions.ts', import.meta.url))]
const { outputFiles } = await build({ entryPoints, bundle: true, format: 'esm', write: false })
const { quickMissions } = await import('data:text/javascript,' + encodeURIComponent(outputFiles[0].text))

const now = Date.parse('2026-11-09T17:00:00Z')
const goal = 'Release '.repeat(10) + 'neutrino' + ' checklist'.repeat(4)
const searchable = ({ title, detail, context, source }) => [title, detail, context, source].join(' ')

function project() {
  const stage = (id, task) => ({ id, task })
  return {
    id: 'p',
    name: 'Orbit',
    workers: [
      { id: 'a', name: 'Mina', instructions: 'private instructions' },
      { id: 'b', name: 'Bruno' },
      { id: 'c', name: 'Private former owner' },
    ],
    missions: [
      { id: 'run', at: now, goal, steps: [stage('one', 't1'), stage('two', 't2')] },
      { id: 'older', at: now - 1, goal, steps: [stage('one', 'old')] },
    ],
    tasks: [
      { id: 't1', title: 'Sketch blueprint', status: 'completed', worker: 'a', result: 'private result' },
      {
        id: 't2',
        title: 'Verify metrics',
        status: 'working',
        worker: 'b',
        context: 'private context',
        expected: 'private output',
        files: 'private paths',
        attempts: [{ worker: 'c', reason: 'private failure' }],
        evidence: { kind: 'files', text: 'private evidence' },
      },
      { id: 'old', title: 'Previous stage', status: 'completed', worker: 'c' },
      { id: 'child', parent: 't2', title: 'Private child', status: 'queued', worker: 'a' },
    ],
  }
}

test('run labels stay distinct while search retains the full goal and current stage metadata', () => {
  const p = project()
  const rows = quickMissions(p, ['orbit', 'blueprint'], now)
  assert.equal(rows.length, 2)
  const run = rows.find((r) => r.panel.id === 'run')
  assert.deepEqual(run.panel, { kind: 'missions', id: 'run' })
  assert.match(run.title, /^Run 2 · Release/)
  assert.match(rows.find((r) => r.panel.id === 'older').title, /^Run 1 · Release/)
  assert.doesNotMatch(run.title, /neutrino/)
  const hidden = quickMissions(p, ['neutrino'], now)[0]
  assert.match(hidden.context, /Goal · ….*neutrino/)
  assert.match(run.detail, /Orbit/)
  assert.match(run.detail, /1\/2 completed/)
  const terms = [goal, 'Sketch blueprint', 'Verify metrics', 'Mina', 'Bruno', 'completed', 'working']
  for (const term of terms) assert.ok(run.source.includes(term), term)
  assert.doesNotMatch(searchable(run), /private|previous stage/i)
  assert.match(run.context, /Sketch blueprint/)
  assert.match(quickMissions(p, [''], now).find((r) => r.panel.id === 'run').context, /Verify metrics/)
})

test('only a current owner’s open issue applies, and a paused queue affects pending work', () => {
  const p = project()
  p.issues = [{ task: 't2', worker: 'b', kind: 'permission', title: 'Private approval' }]
  const current = () => quickMissions(p, [''], now).find((r) => r.panel.id === 'run')
  assert.equal(current().state, 'Permission')
  assert.equal(current().priority, 0)
  assert.match(current().source, /needs attention/)
  assert.doesNotMatch(searchable(current()), /private/i)
  p.tasks[1].worker = 'a'
  p.workers[0].queuePaused = true
  const updated = current()
  assert.equal(updated.state, 'Working')
  assert.notEqual(updated.priority, 0)
  assert.doesNotMatch(searchable(updated), /Bruno|permission|paused/i)
  p.tasks[1].status = 'queued'
  assert.equal(current().state, 'Paused')
  p.tasks[1].status = 'completed'
  assert.equal(current().state, 'Completed')
})

test('missing and cancelled stages stay in the total and ambiguous run IDs cannot be opened', () => {
  const p = project()
  p.missions[0].steps.push({ id: 'three', task: 'missing' })
  p.tasks[1].status = 'cancelled'
  p.missions.push({ ...p.missions[1], goal: 'Different goal' })
  const rows = quickMissions(p, [], now)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].panel.id, 'run')
  assert.match(rows[0].detail, /1\/3 completed/)
  assert.match(rows[0].detail, /1 cancelled/)
  assert.match(rows[0].source, /cancelled/)
})

test('only unambiguous due reviews open by revision, without consulting local workflow data', (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  let reads = 0
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: () => ++reads })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else delete globalThis.localStorage
  })
  const p = project()
  const due = {
    id: 'run',
    revision: 7,
    state: 'active',
    rule: { frequency: 'weekly', start: '2026-11-09', time: '09:00', timeZone: 'America/Los_Angeles' },
    next: { date: '2026-11-09', instant: now, repeated: false },
    templateId: 'private-template',
    fingerprint: 'c0ffee' + 'a'.repeat(58),
  }
  p.missionSchedules = [
    due,
    { ...due, id: 'paused', state: 'paused' },
    { ...due, id: 'done', state: 'completed' },
    { ...due, id: 'unknown', next: null },
    { ...due, id: 'invalid', next: { ...due.next, instant: null } },
    { ...due, id: 'dup' },
    { ...due, id: 'dup', state: 'paused' },
    ...[0, -1, '2', 1.5, Infinity].map((revision, i) => ({ ...due, id: 'invalid' + i, revision })),
  ]
  const reviews = (time) => quickMissions(p, [], time).filter((row) => row.panel.tab === 'scheduled')
  assert.deepEqual(reviews(now - 1), [])
  const rows = quickMissions(p, ['unrelated'], now)
  assert.equal(rows.length, 3)
  assert.equal(new Set(rows.map((row) => row.key)).size, 3)
  const review = rows.find((row) => row.panel.tab === 'scheduled')
  assert.deepEqual(review.panel, { kind: 'missions', tab: 'scheduled', id: 'run', scheduleRevision: 7 })
  assert.match(searchable(review), /Orbit/)
  assert.doesNotMatch(searchable(review), /private|c0ffee|neutrino/i)
  due.revision++
  assert.equal(reviews(now + 1)[0].panel.scheduleRevision, 8)
  p.demo = true
  assert.deepEqual(reviews(now), [])
  assert.equal(reads, 0)
})
