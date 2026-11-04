import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

const source = await readFile(new URL('../src/usage/modelHistory.ts', import.meta.url), 'utf8')
const { modelHistory, selectRuns } = await import(
  'data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source))
)
const now = 10 * 86_400_000
const run = (id, tokens) => ({
  id,
  turn: 'turn-' + id,
  worker: 'reviewer',
  status: 'completed',
  startedAt: now,
  settings: { model: 'Alpha', effort: 'high' },
  meter: { tokens },
})
const peer = (id, ...attempts) => ({ id, from: 'writer', to: 'reviewer', text: id, attempts })

test('only confirmed dedicated peer runs count, even inside a task budget or on retry', () => {
  const project = {
    tasks: [
      {
        id: 'same',
        title: 'Review',
        attempts: [
          { ...run('resume', 800), deliveries: ['reply', 'reply2'], deferred: ['attached'] },
          run('duplicate', 400),
        ],
      },
    ],
    messages: [
      { ...peer('reply'), resume: 'same', attempt: 'resume' },
      { ...peer('reply2'), resume: 'same', attempt: 'resume' },
      { ...peer('attached'), attempt: 'resume', defer: true },
      { ...peer('steered'), attempt: 'resume' },
      { ...peer('same', run('first', 50), run('retry', 0)), task: 'same', usageRoot: 'task:same' },
      { ...peer('separate', run('requested', 100)), separateDeliveryAt: now },
      { ...peer('on-behalf', run('manual', 300)), createdByUser: true },
      { ...peer('human', run('direct', 200)), from: undefined },
      peer('ambiguous', run('duplicate', 400)),
      peer('unconfirmed', { ...run('lost', 500), turn: undefined }),
    ],
  }
  const { runs, peerRuns, confirmed, unconfirmed, ambiguous } = modelHistory(project, true)
  assert.deepEqual([confirmed, peerRuns, unconfirmed, ambiguous], [6, 2, 1, 2])
  assert.equal(modelHistory(project).peerRuns, peerRuns)
  const filter = (origin) => selectRuns(runs, { origin, days: 0, order: 'tokens' }, now)
  const ids = (origin) => filter(origin).matches.map(({ attempt }) => attempt.id)
  assert.deepEqual(ids('task'), ['resume'])
  assert.deepEqual(ids('peer'), ['first', 'retry'])
  assert.deepEqual(ids('requested'), ['requested'])
  assert.deepEqual(ids('message'), ['manual', 'direct'])
  assert.deepEqual(filter('peer').summary, { runs: 2, tokens: 50, partial: false })
  assert.equal(filter('peer').reported, 2)
  assert.equal(filter().summary.tokens, 1450)
})

test('filtered coverage uses whole matching runs across pages and keeps missing readings unknown', () => {
  const attempts = [
    ...Array.from({ length: 7 }, (_, i) => run(String(i), i)),
    run('unknown'),
    { ...run('partial', 4), meter: { tokens: 4, partial: true } },
    { ...run('old', 600), startedAt: now - 86_400_001 },
    { ...run('beta', 900), settings: { model: 'Beta' } },
    { ...run('invalid', -1), settings: { model: 'Alpha', effort: 'low' } },
  ]
  const { runs } = modelHistory({ tasks: [], messages: [peer('request', ...attempts)] }, true)
  const filter = (effort) =>
    selectRuns(runs, { origin: 'peer', model: 'model:Alpha', effort, days: 1, order: 'tokens' }, now)
  const { summary, reported, matches } = filter('high')
  assert.deepEqual(summary, { runs: 9, tokens: 25, partial: true })
  assert.equal(reported, 8)
  assert.equal(matches.at(-1).attempt.id, 'unknown')
  assert.equal(filter('low').summary.tokens, undefined)
  assert.equal(filter('low').reported, 0)
})
