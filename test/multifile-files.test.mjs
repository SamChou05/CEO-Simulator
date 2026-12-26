import assert from 'node:assert/strict'
import test from 'node:test'
import { gradeFiles } from '../scripts/coding-cases.mjs'
import { trial } from '../scripts/multifile/files.mjs'

// Keep the offline reference solution out of the live coding checkout.
test('compact search requires edits to the excerpt formatter and the search caller', () => {
  const { files } = trial
  const fixed = {
    ...files,
    'excerpt.mjs': files['excerpt.mjs']
      .replace('const snippetLimit = 240', '')
      .replace(
        'length, truncated) {',
        'length, truncated = false, compact = false) {\n  const snippetLimit = compact ? 160 : 240',
      ),
    'search.mjs': files['search.mjs']
      .replace('matches, resume) {', 'matches, resume, compact) {')
      .replace('!next && truncated)', '!next && truncated, compact)')
      .replace('binding, cursor) {', 'binding, cursor, compact = false) {')
      .replace('pattern, matches, resume)\n', 'pattern, matches, resume, compact)\n'),
  }
  for (const suite of [trial.test, trial.check]) {
    const solved = gradeFiles(fixed, suite)
    assert.ok(solved.ok)
    for (const variant of [files, ...trial.edit.map((file) => ({ ...fixed, [file]: files[file] }))]) {
      const partial = gradeFiles(variant, suite)
      assert.equal(partial.tests, solved.tests)
      assert.ok(!partial.ok && partial.passed < partial.tests)
    }
  }
})
