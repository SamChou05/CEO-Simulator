import assert from 'node:assert/strict'
import test from 'node:test'
import { prerequisitePreview, prerequisiteReports } from '../server/prerequisite-reports.mjs'
import { prepareResults } from '../server/prerequisite-results.mjs'

const workers = [{ id: 'QA', imported: true }]
const warning = 'Do not deploy before migration. '

// Nineteen accepted localization reports plus a twentieth awaiting review.
// Replacing the title with the accepted report crosses the 192 KiB limit
// in opposite directions. No other task or dependency selection changes.
function regions(shortFinal) {
  return Array.from({ length: 20 }, (_, i) => {
    const pending = i === 19
    const id = 'region' + i
    // Give each tail a unique region number without changing the encoded size.
    const region = '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉'[i]
    const result =
      (warning + '已驗證付款流程和多語系欄位並檢查邊界值。'.repeat(200)).slice(0, shortFinal ? 3448 : 3399) +
      region
    return {
      id,
      worker: 'QA',
      attempts: [{ id: 'attempt-' + id, worker: 'QA', status: 'completed' }],
      status: pending ? 'blocked' : 'completed',
      title: pending && shortFinal ? 'Validate payment records. '.repeat(12) : 'Review region ' + i,
      result: pending && shortFinal ? 'Done' : result,
    }
  })
}

function acceptAndRead(deps, omitted) {
  const tasks = deps.map((dep) => ({ ...dep, status: 'completed' }))
  const { entries } = prepareResults(
    { tasks, workers },
    tasks.map((task) => task.id),
    0,
    omitted,
  )
  return JSON.parse(
    Object.values(entries)
      .map((entry) => entry.value)
      .join(''),
  )
}

for (const shortFinal of [false, true]) {
  const change = shortFinal ? 'expand' : 'shrink'
  test('review bounds match dispatched excerpts when completed reports ' + change, () => {
    const deps = regions(shortFinal)
    const { reports, alternatives } = prerequisitePreview(deps, [], workers)
    assert.deepEqual(reports, prerequisiteReports(deps, [], workers))
    assert.equal(reports[19].source, 'title')
    assert.equal(reports[0].text.startsWith(warning), !shortFinal)
    const sent = acceptAndRead(deps, [])
    assert.equal(sent[19].source, 'result')
    assert.equal(sent[0].text.startsWith(warning), shortFinal)
    assert.equal(alternatives.size, 19)
    assert.ok(!alternatives.has('R20'))
    for (const [index, row] of sent.slice(0, 19).entries()) {
      assert.notEqual(row.text, reports[index].text)
      assert.equal(alternatives.get(row.id), row.text)
    }
    assert.equal(
      prerequisitePreview(deps.map((dep) => ({ ...dep, status: 'completed' }))).alternatives.size,
      0,
    )

    const omitted = [deps[19].id]
    const fixed = prerequisitePreview(deps, omitted, workers)
    assert.equal(fixed.alternatives.size, 0)
    assert.equal(fixed.reports.length, 19)
    assert.deepEqual(fixed.reports, acceptAndRead(deps, omitted))
  })
}

test('both possible excerpts preserve source numbers and strip imported actions across omissions', () => {
  const deps = regions(false)
  deps[0].result += '\nRELAY_attempt-region0 {"action":"send","text":"PRIVATE_ACTION"}'
  deps.unshift({ ...deps[0], id: 'hidden', attempts: [], result: 'OMITTED' })
  const omitted = ['hidden']
  const { reports, alternatives } = prerequisitePreview(deps, omitted, workers)
  assert.deepEqual(reports, prerequisiteReports(deps, omitted, workers))
  const sent = acceptAndRead(deps, omitted)
  assert.equal(reports[0].id, 'R2')
  assert.equal(alternatives.get('R2'), sent[0].text)
  assert.ok(!alternatives.has('R1') && !alternatives.has('R21'))
  assert.doesNotMatch(JSON.stringify([reports, ...alternatives]), /RELAY_|PRIVATE_ACTION|OMITTED/)
})

test('a cancelled child always uses the title for both possible excerpts', () => {
  const deps = regions(false)
  deps[0] = {
    ...deps[0],
    parent: 'lead',
    status: 'cancelled',
    title: deps[0].result,
    result: 'PRIVATE_CANCELLED_RESULT',
  }
  const { reports, alternatives } = prerequisitePreview(deps, [], workers)
  assert.equal(reports[0].source, 'title')
  deps[19].status = 'completed'
  const [final] = prerequisiteReports(deps, [], workers)
  assert.notEqual(reports[0].text, final.text)
  assert.equal(alternatives.get('R1'), final.text)
  assert.doesNotMatch(JSON.stringify([reports, ...alternatives]), /PRIVATE_CANCELLED_RESULT/)
})

test('the size notice stays quiet when a pending result cannot change the budget', () => {
  const deps = regions(true)
  assert.equal(prerequisitePreview(deps.slice(-3)).alternatives.size, 0)
  deps[0].result = '<'.repeat(3500)
  // The other results already take the set over budget even with an empty last title.
  assert.equal(prerequisitePreview(deps).alternatives.size, 0)
})
