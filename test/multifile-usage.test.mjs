import assert from 'node:assert/strict'
import test from 'node:test'
import { gradeFiles } from '../scripts/coding-cases.mjs'
import { trial } from '../scripts/multifile/usage.mjs'

// These controls are only used by the offline test. The optional call keeps
// a missing validator from hiding the receipt assertions in a partial fix.
const [validator, receipts] = trial.edit
const fixed = {
  [validator]:
    trial.files[validator] +
    `
export function elapsedMs(a, b) {
  if (Number.isSafeInteger(a) && a > 0 && Number.isSafeInteger(b) && b >= a) return b - a
}
`,
  [receipts]:
    "import * as validation from './validation.mjs'\n" +
    trial.files[receipts].replace('  return {\n    id: m.id,', '  const result = {\n    id: m.id,').replace(
      /}\s*$/,
      `
  const delivery = validation.elapsedMs?.(result.sentAt, result.receivedAt)
  const handling = validation.elapsedMs?.(result.receivedAt, result.actedAt)
  if (delivery !== undefined) result.deliveryMs = delivery
  if (handling !== undefined) result.handlingMs = handling
  return result
}
`,
    ),
}

test('receipt latency needs changes to both modules in each suite', () => {
  for (const suite of [trial.test, trial.check]) {
    const complete = gradeFiles(fixed, suite)
    assert.ok(complete.ok)
    for (const partial of [{}, ...trial.edit.map((file) => ({ [file]: fixed[file] }))]) {
      const result = gradeFiles({ ...trial.files, ...partial }, suite)
      assert.equal(result.tests, complete.tests)
      assert.ok(!result.ok && result.passed < result.tests)
    }
  }
})
