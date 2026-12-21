import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const { outputFiles } = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('..', import.meta.url)),
    contents: `
      export {mapPairs, messageProjection} from './src/office/mapPairs'
      export {missionScope} from './src/missions/scope'
    `,
  },
  format: 'esm',
  bundle: true,
  write: false,
})
const { mapPairs, messageProjection, missionScope } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
)

const project = () => ({
  id: 'app',
  workers: ['a', 'b', 'c', 'd'].map((id) => ({ id, name: id })),
  tasks: [],
  missions: [],
  issues: [],
  events: [],
  // The first two pairs tie on receipt rank and time. The first entry for
  // a/c is not its highest priority receipt.
  messages: [
    { id: 'old', from: 'c', to: 'a', state: 'acted', task: 'build' },
    { id: 'ready', from: 'b', to: 'a', task: 'build' },
    { id: 'review', from: 'a', to: 'c', kind: 'handoff', task: 'build' },
    { id: 'outside', from: 'b', to: 'c' },
    { id: 'ignored', from: 'a', to: 'd', dismissed: true },
  ].map((m) => ({ kind: 'message', at: 9, state: 'received', text: m.id, ...m })),
})

test('a message-only board reuses the same routes and receipt rows across layer switches', () => {
  const p = project()
  const all = mapPairs(p, 'All')
  assert.equal(all.length, 3)
  assert.equal(messageProjection(p, all), all)
})

test('mixed routes preserve exact message-only order, mission boundaries and original receipts', () => {
  const p = project()
  const update = { from: 'a', to: 'c', fromAccount: 'default', toAccount: 'default', defer: true }
  p.tasks = [
    {
      id: 'build',
      title: 'Build',
      worker: 'a',
      status: 'running',
      deps: [],
      completionUpdate: { ...update, mode: 'once', id: 'once' },
    },
    { id: 'check', title: 'Check', worker: 'b', status: 'waiting', deps: ['build'] },
  ]
  p.missions = [{ id: 'run', name: 'Run', at: 1, steps: p.tasks.map((t) => ({ task: t.id })) }]
  p.completionRules = [
    { id: 'paused', ...update, paused: true },
    { id: 'rule-only', ...update, to: 'd' },
  ]
  const scope = missionScope(p, 'run')
  assert.ok(scope)
  for (const run of [undefined, scope]) {
    const all = mapPairs(p, 'All', run)
    assert.equal(all[0].links[0].kind, 'dependency')
    assert.ok(all.some((row) => row.links.some((link) => link.kind === 'planned')))
    const before = structuredClone(all)
    const projected = messageProjection(p, all)
    assert.deepEqual(projected, mapPairs(p, 'Messages', run))
    assert.deepEqual(
      projected.map((row) => row.links[0].message.id),
      run ? ['review', 'ready'] : ['review', 'ready', 'outside'],
    )
    assert.deepEqual(all, before)
    for (const row of projected) {
      const original = all.find((item) => item.key === row.key)
      for (const link of row.links) assert.ok(original.links.includes(link))
    }
  }
})
