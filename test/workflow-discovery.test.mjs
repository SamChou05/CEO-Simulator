import assert from 'node:assert/strict'
import test from 'node:test'
import { discoverWorkflows, independentExamples } from '../server/workflow-discovery.mjs'

const tools = ['tool.started:command', 'tool.succeeded:command', 'tool.started:file', 'tool.succeeded:file']
function row(at, request, result, fields) {
  return {
    id: 'e' + at,
    provider: 'codex',
    operation: 'chat',
    project: 'studio',
    task: 'job' + at,
    at,
    request,
    result,
    steps: tools,
    outcome: 'completed',
    ...fields,
  }
}

const examples = [
  row(
    1,
    'Prepare the weekly engineering update from the latest release notes.',
    'Engineering update — 5 fixes.',
  ),
  row(
    2,
    'Draft this week’s engineering update from the release notes.',
    'Weekly engineering update — distributed tracing.',
    { provider: 'gemini', outcome: 'applied' },
  ),
]

test('discovers varied processes across providers even without tool traces', () => {
  const pairs = [
    examples,
    [
      row(1, 'Translate the Sequoia safety bulletin to Spanish', 'Aviso de seguridad: mantenga la distancia'),
      row(
        2,
        'Spanish translation of the Cypress safety bulletin, please',
        'Aviso de seguridad: revise las tuercas',
      ),
    ],
    [
      row(1, 'Check tax invoices for duplicate charges in March.', 'Duplicate charges on invoice #19.'),
      row(2, 'Find duplicate charges on April tax invoices.', 'Invoice #31 has duplicate charges.'),
    ],
    [
      row(
        1,
        'Extract specimen counts and habitat from the southern field log.',
        'Habitat: dunes. Specimen counts: 46.',
      ),
      row(
        2,
        'Read the northern field log. List habitat and specimen counts.',
        'Habitat: marsh. Specimen counts: 113.',
      ),
    ],
    [
      row(
        1,
        'Test the checkout parser against invalid dates and document edge cases.',
        'Invalid date rejected. Added parser tests for leap years.',
      ),
      row(
        2,
        'Cover invalid dates in the invoice parser and document edge cases.',
        'Parser tests now cover invalid dates and offsets.',
      ),
    ],
    [
      row(1, '整理上海客戶回饋，列出常見問題', '常見問題：運費高'),
      row(2, '整理台北客戶回饋，列出常見問題', '常見問題：付款失敗'),
    ],
  ]
  for (const [first, second] of pairs) {
    const groups = discoverWorkflows([
      { ...first, steps: [] },
      { ...second, provider: 'claude', steps: [] },
    ])
    assert.deepEqual(
      groups.map((group) => group.ids),
      [['e2', 'e1']],
      first.request,
    )
    assert.doesNotMatch(groups[0].reason, /steps|successful|approved|fixes|上海/i)
  }
})

test('ordered steps or repeated explicit feedback corroborate sparse results, never inferred approvals', () => {
  const first = row(1, 'Map import exceptions to source rows in Atlas.', 'Exceptions: 14 imports skipped.')
  const second = row(2, 'Map import exceptions to source rows in Horizon.', 'Two unresolved exceptions.')
  const [group] = discoverWorkflows([first, second])
  assert.match(group.reason, /steps/)
  const reversed = { ...second, steps: tools.toReversed() }
  assert.deepEqual(discoverWorkflows([first, reversed]), [])
  const feedback = 'Cite row numbers for Atlas'
  const corrected = [first, reversed].map((e) => ({ ...e, correction: feedback }))
  const [match] = discoverWorkflows(corrected)
  assert.match(match.reason, /correction/)
  assert.doesNotMatch(match.reason, /Atlas|numbers|successful|applied|steps/i)
  assert.deepEqual(
    discoverWorkflows([corrected[0], { ...corrected[1], correction: 'Do not cite row numbers' }]),
    [],
  )
  assert.deepEqual(discoverWorkflows([corrected[0], { ...reversed, result: feedback }]), [])
})

test('a looser paraphrase needs additional evidence from the process', () => {
  const a = row(
    1,
    'Generate corner cases for currency rounding in the billing module.',
    'Negative balances and fractional cents',
  )
  const b = row(
    2,
    'Come up with currency rounding edge cases for the donation form.',
    'Half cents, negative values, floating point precision.',
  )
  assert.equal(discoverWorkflows([a, b]).length, 1)
  assert.deepEqual(discoverWorkflows([a, { ...b, steps: ['request.sent', 'result.received'] }]), [])
})

test('identical tools, response boilerplate, and corrections cannot establish intent', () => {
  const pairs = [
    ['Audit API release tags', 'Update press photos for the bookstore'],
    ['Provide key takeaways and sources about cricket', 'Provide key takeaways and sources about nutrition'],
    ['Hide the tax totals in the billing dashboard', 'Display the tax totals in the billing dashboard'],
    ['Turn on postal alerts for missed deliveries', 'Turn off postal alerts for missed deliveries'],
    ['Move records from cold storage to live database', 'Move records from live database to cold storage'],
    [
      'Include names but omit phones on the staff report',
      'Include phones but omit names on the staff report',
    ],
    ['Draft the emergency access policy for operations', 'Audit the emergency access policy for safety'],
    ['Extract current records into a CSV', 'Replace current records with a CSV'],
    [
      'Write a concise five bullet summary of the bridge inspection',
      'Write a concise five bullet summary of the opinion poll',
    ],
    ['Please run this task again today', 'Please run this task again next week'],
    ['Please make the monthly report for July', 'Make the monthly report for August'],
    ['Send the renewal notices to active accounts', 'Do not send the renewal notices to active accounts'],
    ['Enable supervisor access to pending invoices', 'Disable supervisor access to pending invoices'],
    ['Approve transfers for active union members', 'Reject transfers for active union members'],
    [
      'Keep original names in imported attendance register',
      'Remove original names in imported attendance register',
    ],
    ['Draft a note about the incident response plan', 'Publish a note about the incident response plan'],
    ['Archive the Atlas shipping proof', 'Unarchive the Cedar shipping proof'],
  ]
  for (const [a, b] of pairs) {
    const common = { correction: 'Show sources first.' }
    assert.deepEqual(
      discoverWorkflows([
        row(1, a, 'Final version for review: 1', common),
        row(2, b, 'Final version for review: 2', common),
      ]),
      [],
      a,
    )
  }
  assert.deepEqual(
    discoverWorkflows([examples[0], { ...examples[1], result: 'I cannot access that folder.' }]),
    [],
  )
})

test('manual and automatic selection require independent examples from a single project', () => {
  const [one, two] = examples
  assert.equal(independentExamples(examples), true)
  assert.equal(independentExamples([one]), false)
  assert.equal(
    independentExamples(Array.from({ length: 7 }, (_, i) => row(i, 'Ask ' + i, 'Reply ' + i))),
    false,
  )
  for (const fields of [
    { project: 'Studio' },
    { project: undefined },
    { task: one.task },
    { id: one.id },
    { request: one.request.toUpperCase() + '!!' },
    { result: one.result + '  ' },
    { result: '' },
    { outcome: 'failed' },
  ]) {
    const pair = [one, { ...two, ...fields }]
    assert.deepEqual(discoverWorkflows(pair), [])
    assert.equal(independentExamples(pair), false)
  }
  assert.equal(
    discoverWorkflows(examples.map((r) => ({ ...r, project: undefined, task: undefined }))).length,
    1,
  )
})

test('only the latest retry counts and copies cannot form a second suggestion', () => {
  const [a, b] = examples
  const rows = [
    a,
    b,
    { ...a, at: 4, id: 'retry' },
    { ...a, id: 'copyA', task: 'x' },
    { ...b, id: 'copyB', task: 'y' },
  ]
  assert.deepEqual(
    discoverWorkflows(rows).map((g) => g.ids),
    [['retry', 'copyB']],
  )
})

test('groups are bounded, deterministic and cannot bridge unrelated processes', () => {
  const one = row(1, 'Map sales pipeline stages to quarterly targets', 'Pipeline targets: 5')
  const two = row(
    2,
    'Map sales pipeline stages to quarterly targets and summarize equipment rental fees by location',
    'Pipeline targets: 17. Equipment fees: 850',
  )
  const three = row(3, 'Summarize equipment rental fees by location', 'Equipment fees: 190')
  assert.equal(discoverWorkflows([one, two]).length, 1)
  assert.equal(discoverWorkflows([two, three]).length, 1)
  assert.deepEqual(
    discoverWorkflows([one, two, three]).map((g) => g.ids),
    [['e3', 'e2']],
  )
  const rows = Array.from({ length: 100 }, (_, i) =>
    row(i, 'Compare the branch cash ledgers for cycle ' + i, 'Branch cash discrepancy: ' + i, {
      project: 'p' + (i % 10),
    }),
  )
  const groups = discoverWorkflows(rows)
  assert.deepEqual(discoverWorkflows(rows.toReversed()), groups)
  assert.equal(groups.length, 6)
  assert.deepEqual(groups[0].ids, ['e99', 'e89', 'e79', 'e69', 'e59', 'e49'])
  assert.ok(groups.every((group) => group.ids.length === 6))
})
