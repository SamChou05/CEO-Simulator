// Frozen copies of server/*.mjs at 0d9dd94. A later fix in production must
// neither change the measured workload nor break the negative controls.
// Only the source and visible test belong in the model's temporary checkout.
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

function codingCase(name, file, title, visible, independent) {
  const tests = (body) =>
    "import assert from 'node:assert/strict'\nimport test from 'node:test'\n" + body.trim() + '\n'
  return {
    name,
    file,
    title,
    source: readFileSync(new URL('./coding-fixtures/' + file + '.txt', import.meta.url), 'utf8'),
    test: tests(visible),
    check: tests(independent),
  }
}

export const codingCases = [
  codingCase(
    'solo',
    'group-report.mjs',
    'Fix deliveryReport so sparse recipient arrays and blank or whitespace-only IDs cannot pass validation. Keep exact ID matching, ordering, existing limits and return shape.',
    `
import { deliveryReport } from './group-report.mjs'

test('a missing recipient cannot authorize a different recipient', () => {
  const ids = ['one', , 'three']
  assert.equal(deliveryReport({ resolved: ['one', 'other'], remaining: ['three'] }, ids), undefined)
})

test('whitespace alone is not an ID', () => {
  assert.equal(deliveryReport({ resolved: ['one'], remaining: ['  '] }, ['one', '  ']), undefined)
})

test('partial success preserves the reviewed order', () => {
  const report = { resolved: ['one'], remaining: ['two'], error: 'Paused' }
  assert.deepEqual(deliveryReport(report, ['one', 'two']), report)
})
`,
    `
import { deliveryReport } from './group-report.mjs'

test('reject missing slots on either side, even at the ends', () => {
  const ids = ['a', 'b', 'c']
  for (const i of [0, 1, 2]) {
    const sparse = ids.slice()
    delete sparse[i]
    const resolved = ids.slice(0, 1)
    const remaining = ids.slice(1)
    assert.equal(deliveryReport({resolved, remaining}, sparse), undefined)
    if (i === 0) delete resolved[0]
    else delete remaining[i - 1]
    assert.equal(deliveryReport({resolved, remaining}, ids), undefined)
    assert.equal(deliveryReport({resolved, remaining}, sparse), undefined)
  }
})

test('reject invalid identifiers, duplicate IDs, reordering and malformed errors', () => {
  for (const id of ['', '\\t\\u00a0\\n', 'a', false, 3, null])
    assert.equal(deliveryReport({resolved: [], remaining: ['a', id]}, ['a', id]), undefined)
  assert.equal(deliveryReport({resolved: ['b'], remaining: ['a']}, ['a', 'b']), undefined)
  assert.equal(deliveryReport({resolved: ['a'], remaining: ['b'], error: 1}, ['a', 'b']), undefined)
  assert.equal(deliveryReport({resolved: ['a'], remaining: ['b']}, [' a ', 'b']), undefined)
})

test('accept exact nonblank IDs without mutation or normalization, including the size boundaries', () => {
  for (const count of [1, 2, 25, 26]) {
    const ids = Object.freeze(Array.from({length: count}, (_, i) => ' id ' + i + ' '))
    const resolved = Object.freeze(ids.slice())
    const report = Object.freeze({ resolved, remaining: Object.freeze([]) })
    const expected = count === 2 || count === 25 ? { ...report, error: undefined } : undefined
    assert.deepEqual(deliveryReport(report, ids), expected)
  }
})
`,
  ),
  codingCase(
    'delegated',
    'question-title.mjs',
    'Make short preserve whole grapheme clusters. For strings over 100 UTF-16 units use the longest whole-cluster prefix fitting 99 units plus …, otherwise return the input unchanged. Keep matchesPeerTitle compatible with both prior surrogate-safe and raw 99-unit truncation for long messages.',
    `
import { short, matchesPeerTitle } from './question-title.mjs'

test('a title never ends in half an accented letter', () => {
  const prefix = 'x'.repeat(98)
  const message = prefix + 'e\\u0301 ending'
  assert.equal(short(message), prefix + '…')
  assert.ok(matchesPeerTitle(prefix + '…', message))
  assert.ok(matchesPeerTitle(prefix + 'e…', message))
})

test('preserve an entire emoji or omit it', () => {
  const prefix = 'a'.repeat(96)
  assert.equal(short(prefix + '👩‍💻 review'), prefix + '…')
  assert.equal(short('a'.repeat(94) + '👩‍💻 review'), 'a'.repeat(94) + '👩‍💻…')
})
`,
    `
import { short, matchesPeerTitle, plainQuestion, decisionText } from './question-title.mjs'

test('whole flags, modifiers, combining marks and line breaks straddling the cutoff', () => {
  for (const cluster of ['🇨🇦', '👍🏽', 'a\\u0301\\u0323', '\\r\\n', '👨‍👩‍👧']) {
    for (let i = 1; i < cluster.length; ++i) {
      const prefix = 'm'.repeat(99 - i)
      const message = prefix + cluster + ' more'
      assert.equal(short(message), prefix + '…')
      assert.ok(matchesPeerTitle(prefix + '…', message))
    }
  }
})

test('both legacy title formats still match exactly', () => {
  const prefix = 'x'.repeat(96)
  const message = prefix + '👍🏽 approved'
  for (const end of [98, 99]) assert.ok(matchesPeerTitle(message.slice(0, end) + '…', message))
  assert.equal(matchesPeerTitle(prefix.slice(1) + '…', message), false)
  assert.equal(matchesPeerTitle('short…', 'short'), false)
})

test('unchanged short titles, long single clusters and ordinary questions', () => {
  const exact = 'y'.repeat(96) + '🇨🇦'
  assert.equal(short(exact), exact)
  assert.equal(short('z'.repeat(101)), 'z'.repeat(99) + '…')
  assert.equal(short('a' + '\\u0301'.repeat(110)), '…')
  assert.equal(plainQuestion({kind:'question', title:' Next? '}), 'Next?')
  assert.equal(decisionText('Next?', 'Yes.'), 'Next? Yes.')
})
`,
  ),
]

// Run each suite alone with a fresh copy of the final module. Never execute
// scripts from the model's checkout or give the test runner account credentials.
export function grade(file, code, suite) {
  return gradeFiles({ [file]: code }, suite)
}

export function gradeFiles(files, suite) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'relay-grade-')))
  try {
    for (const [file, code] of Object.entries(files)) {
      assert.match(file, /^[a-z0-9-]+\.mjs$/)
      writeFileSync(join(dir, file), code)
    }
    writeFileSync(join(dir, 'check.test.mjs'), suite)
    const result = spawnSync(
      process.execPath,
      [
        '--permission',
        '--allow-fs-read=' + dir,
        '--experimental-test-isolation=none',
        '--test',
        '--test-reporter=tap',
        'check.test.mjs',
      ],
      {
        cwd: dir,
        env: { HOME: dir },
        timeout: 10000,
        encoding: 'utf8',
      },
    )
    assert.ifError(result.error)
    const output = result.stdout
    if (result.status !== 0) assert.match(output, /ERR_ASSERTION/, 'Test runner failed outside an assertion')
    const tests = Number(output.match(/^# tests (\d+)$/m)?.[1])
    const passed = Number(output.match(/^# pass (\d+)$/m)?.[1])
    assert.ok(tests > 0 && Number.isInteger(passed))
    return { tests, passed, ok: result.status === 0 && passed === tests }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
