import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/agentLabel.ts', import.meta.url))],
  bundle: true,
  format: 'esm',
  write: false,
})
const { agentLabels, agentTag, displayRoster } = await import(
  'data:text/javascript,' + encodeURIComponent(outputFiles[0].text)
)

test('shared labels distinguish colliding suffixes, literal labels, case and whitespace across reorders', () => {
  const roster = [
    { id: 'owner-111111', name: 'Alex' },
    { id: 'helper-111111', name: 'alex' },
    { id: 'peer-333333', name: 'Alex' },
    { id: 'reserved', name: 'Alex · 333333' },
    { id: 'other', name: 'Alex · owner-111111' },
    { id: 'p-444444', name: 'René Dev' },
    { id: 'q-555555', name: 'Rene\u0301   Dev' },
  ]
  const labels = agentLabels(roster)
  assert.deepEqual(labels, agentLabels([...roster].reverse()))
  assert.equal(labels.get('owner-111111'), 'Alex · owner-111111 (2)')
  assert.equal(labels.get('helper-111111'), 'alex · helper-111111')
  assert.equal(labels.get('peer-333333'), 'Alex · peer-333333')
  assert.ok(!labels.has('reserved') && !labels.has('other'))
  assert.equal(labels.get('p-444444'), 'René Dev · 444444')
  assert.match(labels.get('q-555555'), / · 555555$/)
})

test('display names stay outside project records and respect the visible mission', () => {
  const workers = ['a', 'b', 'c', 'd'].map((id) => Object.freeze({ id, name: 'Alex', archived: id === 'c' }))
  const project = { workers }
  const view = (...ids) => displayRoster(project, { participants: new Set(ids) })
  assert.equal(view('a', 'c'), project)
  const display = view('a', 'b', 'c')
  assert.deepEqual(
    display.workers.map((w) => w.name),
    ['Alex · a', 'Alex · b', 'Alex', 'Alex'],
  )
  assert.equal(display.workers[2], workers[2])
  assert.equal(display.workers[3], workers[3])
  assert.deepEqual(
    display.workers.map((w) => w.id),
    workers.map((w) => w.id),
  )
  assert.ok(workers.every((w) => w.name === 'Alex'))
})

test('a mission cannot reuse another agent’s compact label when the colliding ID is hidden', () => {
  const workers = ['alpha-222222', 'beta-222222', 'helper'].map((id) => ({ id, name: 'Morgan' }))
  const all = displayRoster({ workers })
  for (const w of workers.slice(0, 2)) {
    const subset = displayRoster({ workers }, { participants: new Set([w.id, 'helper']) })
    const shown = subset.workers.find((x) => x.id === w.id)
    assert.equal(shown.name, 'Morgan · ' + w.id)
    assert.deepEqual(
      shown,
      all.workers.find((x) => x.id === w.id),
    )
  }
})

test('visible duplicates keep history labels across archived names and suffixes', () => {
  const workers = [
    { id: 'agent-111111', name: 'Morgan' },
    { id: 'agent-222222', name: 'Morgan' },
    { id: 'solo', name: 'Kai' },
    { id: 'reserved', name: 'Morgan · 111111', archived: true },
    { id: 'old-222222', name: 'Morgan', archived: true },
    { id: 'former', name: 'Kai', archived: true },
  ]
  const project = { workers }
  const history = agentLabels(workers)
  const both = { participants: new Set(workers.slice(0, 2).map((w) => w.id)) }
  for (const view of [displayRoster(project), displayRoster({ workers: [...workers].reverse() }, both)]) {
    for (const w of view.workers) {
      if (w.archived || w.id === 'solo') assert.ok(workers.includes(w))
      else {
        assert.equal(w.name, 'Morgan · ' + w.id)
        assert.equal(w.name, history.get(w.id))
        assert.deepEqual(w[agentTag], { name: 'Morgan', tag: w.id.slice(-6) })
      }
    }
  }
  assert.equal(displayRoster(project, { participants: new Set(['agent-111111', 'solo']) }), project)
  const demo = displayRoster({ ...project, demo: true })
  assert.equal(demo.workers[0].name, 'Morgan · 111111')
  assert.equal(demo.workers[0][agentTag], undefined)
})
