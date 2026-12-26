// Exercise the live trial's grading offline, without any provider or production edits.
import assert from 'node:assert/strict'
import test from 'node:test'
import { codingCases, grade } from '../scripts/coding-cases.mjs'

// These controls are never copied to a live fixture.
function fixed({ name, source }) {
  if (name === 'solo')
    return source.replace('!ids.every(', '!Array.from(ids).every(').replace('id &&', 'id.trim() &&')
  return source
    .replace('export function short(s)', 'function previous(s)')
    .replace(
      'export function matchesPeerTitle',
      `export function short(s) {
  if (s.length <= 100) return s
  let end = 0
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s)) {
    if (end + segment.length > 99) break
    end += segment.length
  }
  return s.slice(0, end) + '…'
}

export function matchesPeerTitle`,
    )
    .replace('title === short(message)', 'title === previous(message) || title === short(message)')
}

for (const item of codingCases) {
  test(item.name + ' coding case rejects the original behavior and accepts a working fix', () => {
    for (const suite of [item.test, item.check]) {
      const before = grade(item.file, item.source, suite)
      const after = grade(item.file, fixed(item), suite)
      assert.ok(!before.ok && before.passed < before.tests)
      assert.equal(after.tests, before.tests)
      assert.ok(after.ok)
    }
  })
}

test('passing visible checks alone misses titles stored by the previous implementation', () => {
  const item = codingCases.find((c) => c.name === 'delegated')
  const incomplete = fixed(item).replace('title === previous(message) || ', '')
  assert.ok(grade(item.file, incomplete, item.test).ok)
  assert.deepEqual(grade(item.file, incomplete, item.check), { tests: 3, passed: 2, ok: false })
})
