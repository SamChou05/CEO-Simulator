import assert from 'node:assert/strict'
import test from 'node:test'
import { isolated } from './helpers/codex-loopback.mjs'
import { weeklyReport, offlineOutput, correction, fresh } from './helpers/weekly-report.mjs'

test('scheduled weekly report uses only fresh inputs and approved preferences with the loopback CLI', async (t) => {
  const { root, requests } = await isolated(t, () =>
    JSON.stringify({ title: 'Third report', output: offlineOutput }),
  )
  await weeklyReport({ offlineHome: root })
  assert.equal(requests.length, 1)
  const { inputs, routine } = JSON.parse(
    requests[0].input.findLast((row) => row.role === 'user').content[0].text,
  )
  assert.deepEqual(inputs, fresh)
  assert.ok(routine.instructions.endsWith(correction))
  assert.doesNotMatch(JSON.stringify(requests[0]), /EXCLUDED/)
})
