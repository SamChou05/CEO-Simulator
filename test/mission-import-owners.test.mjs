import assert from 'node:assert/strict'
import test from 'node:test'
import { importOwners, reviewOwners } from '../src/missions/importOwners.mjs'

const shared = { id: 'a', name: 'Sam', role: 'Build', chat: [{ text: 'private' }], instructions: 'private' }
const isolated = { id: 'b', name: 'Sam', role: 'Test', cwd: '/worktree', branch: 'feature' }
const project = { cwd: '/shared', branch: 'main', workers: [shared, isolated] }
const roster = importOwners(project)
const choices = new Map([
  ['build', roster[0]],
  ['test', roster[1]],
])

test('only unique active IDs are available, including distinct agents with the same name', () => {
  assert.deepEqual(roster, [
    { id: 'a', name: 'Sam', role: 'Build', cwd: '/shared', branch: 'main' },
    isolated,
  ])
  const reordered = { ...project, workers: [isolated, { ...shared, queuePaused: true, chat: [] }] }
  assert.equal(reviewOwners(choices, importOwners(reordered)), choices)
  for (const extra of [
    { ...shared, archived: true },
    { ...shared, name: 'Replacement' },
  ]) {
    const ambiguous = importOwners({ ...project, workers: [...project.workers, extra] })
    assert.deepEqual(ambiguous, [isolated])
    assert.match(reviewOwners(choices, ambiguous).get('build').warning, /unavailable/)
  }
})

test('a changed choice stays unresolved across restoration while independent choices survive', () => {
  for (const [patch, reason] of [
    [{ archived: true }, /unavailable/],
    [{ id: 'another' }, /unavailable/],
    [{ role: 'Design' }, /role/],
    [{ name: 'Pat' }, /name/],
    [{ cwd: '/different' }, /checkout/],
    [{ branch: 'reused' }, /checkout/],
  ]) {
    const active = importOwners({ ...project, workers: [shared, { ...isolated, ...patch }] })
    const flagged = reviewOwners(choices, active)
    assert.match(flagged.get('test').warning, reason)
    assert.equal(flagged.get('test').name, 'Sam')
    assert.equal(flagged.get('build'), choices.get('build'))
    assert.equal(reviewOwners(flagged, roster), flagged)
    assert.equal(choices.get('test').warning, undefined)
  }
})

test('shared checkout changes invalidate each affected stage without affecting an isolated worktree', () => {
  const both = new Map(choices).set('another', roster[0])
  for (const patch of [{ branch: 'release' }, { cwd: '/another' }]) {
    const reviewed = reviewOwners(both, importOwners({ ...project, ...patch }))
    for (const stage of ['build', 'another']) assert.match(reviewed.get(stage).warning, /checkout/)
    assert.equal(reviewed.get('test'), choices.get('test'))
  }
})
