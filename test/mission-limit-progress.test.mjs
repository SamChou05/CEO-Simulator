import assert from 'node:assert/strict'
import test from 'node:test'
import { usageSnapshot } from '../server/usage/index.mjs'
import { missionTurns } from '../src/missions/missionUsage.mjs'

const mission = {
  turnLimit: 5,
  steps: [{ task: 'mission:a:1' }, { task: 'mission:a:2' }, { task: 'mission:a:3' }],
}
const measure = (roots) => missionTurns({ usage: { roots } }, mission)

test('lifetime mission turns match the persisted ledger and the project snapshot', () => {
  const roots = {
    'task:mission:a:1': { turns: 0, peer: 0, total: 4 },
    'task:mission:a:2': { turns: 2, peer: 1, total: 3 },
    'message:mission:a:1': { turns: 2, peer: 2, total: 2 },
    'task:mission:b:1': { turns: 4, peer: 1, total: 9 },
  }
  const project = { workers: [], tasks: [], issues: [], messages: [], usage: { roots } }
  const snapshot = usageSnapshot(project)
  const before = structuredClone({ mission, project, snapshot })
  // A per-root reset leaves total intact. Never add peer counts or clamp at the cap.
  assert.equal(missionTurns(project, mission), 7)
  assert.equal(missionTurns({ usage: snapshot }, mission), 7)
  assert.deepEqual({ mission, project, snapshot }, before)
})

test('each mission task root counts only once across repeated references and rows', () => {
  const row = { root: 'task:mission:a:2', total: 3 }
  const repeated = { ...mission, steps: [...mission.steps, mission.steps[1]] }
  assert.equal(missionTurns({ usage: { roots: [row, { ...row }] } }, repeated), 3)
  assert.equal(measure([row, { ...row, total: 4 }]), undefined)
})

test('a sparse ledger starts at zero while unavailable or invalid totals remain unknown', () => {
  assert.equal(measure({}), 0)
  assert.equal(measure([]), 0)
  assert.equal(missionTurns({}, mission), undefined)
  assert.equal(measure(null), undefined)
  for (const total of [undefined, '3', -1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(measure({ 'task:mission:a:1': { total } }), undefined)
  }
  assert.equal(
    measure({ 'task:mission:a:1': { total: Number.MAX_SAFE_INTEGER }, 'task:mission:a:2': { total: 1 } }),
    undefined,
  )
})
