import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const { outputFiles } = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('../src/', import.meta.url)),
    contents: `
      export { destination } from './model'
      export { activityLabels } from './work/activityLabels'
    `,
  },
  bundle: true,
  format: 'esm',
  write: false,
})
const { destination, activityLabels } = await import(
  'data:text/javascript,' + encodeURIComponent(outputFiles[0].text)
)

test('a historical start identifies the original worker and native turn after a move', () => {
  const e = { id: 'event', kind: 'task', at: 12, worker: 'old', ref: 'work', startedAttempt: 'first' }
  const first = {
    id: 'first',
    worker: 'old',
    accountId: 'studio',
    turn: 'turn',
    startedAt: 10,
    endedAt: 18,
    status: 'interrupted',
  }
  const next = { id: 'next', worker: 'new', turn: 'turn', startedAt: 19, endedAt: 25, status: 'completed' }
  const task = { id: 'work', title: 'Check API', worker: 'new', attempts: [first, next] }
  const p = {
    id: 'p',
    name: 'Atlas',
    events: [],
    messages: [],
    issues: [],
    tasks: [task],
    workers: [
      { id: 'old', name: 'QA', accountId: 'studio', archived: true },
      { id: 'new', name: 'QA' },
    ],
  }
  const label = (p, e) => activityLabels([p], new Map()).assignment(p, e)
  assert.equal(label(p, e), 'Task run 1')
  assert.deepEqual(destination(p, e), {
    kind: 'task',
    id: 'work',
    source: 'first',
    tab: 'attempt',
    worker: 'old',
    expectedRun: { turn: 'turn', accountId: 'studio' },
    startedEvent: { project: 'p', id: 'event', at: 12 },
  })
  const legacy = { ...e, startedAttempt: undefined, text: 'Started “Check API”' }
  assert.deepEqual(destination(p, legacy), { kind: 'task', id: 'work' })
  assert.ok(!label(p, legacy))

  for (const conflict of [
    { events: [e, e] },
    { events: [{ ...e, startedAttempt: 'next' }] },
    { events: [{ ...e, id: 'second-event' }] },
    { tasks: [task, task] },
    { workers: [...p.workers, p.workers[0]] },
    { workers: [p.workers[0]] },
    { workers: [p.workers[0], { ...p.workers[1], provider: 'claude' }] },
    { messages: [{ id: 'work' }] },
    { messages: [{ id: 'm', attempts: [first] }] },
    { activityStale: true },
  ]) {
    const damaged = { ...p, ...conflict }
    assert.ok(!label(damaged, e))
    assert.equal(destination(damaged, e).source, undefined)
  }
  for (const edit of [{ worker: 'new' }, { at: 20 }, { startedAttempt: 'next' }]) {
    assert.equal(destination(p, { ...e, ...edit }).source, undefined)
  }
})
