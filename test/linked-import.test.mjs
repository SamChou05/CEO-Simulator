import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/linked/planFiles.ts', import.meta.url))],
  bundle: true,
  format: 'esm',
  write: false,
})
const { parsePlanFiles, preparePlanImport, readPlanFiles } = await import(
  'data:text/javascript,' + encodeURIComponent(outputFiles[0].text)
)

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const input = (name, text) => ({ name, text })

test('maps CSV headers and preserves the exact quoted records and physical source lines', () => {
  const name = 'Launch.csv'
  const header = '"ID","Kind","NaMe","Description","Due Date","Owner","Status","Dependencies"'
  const planRow = 'p,PLAN,"Launch, phase 1","Quote: ""approved""\r\nNext line 🧭",2028-02-29,Ada,Ready,'
  const taskRow = 't,,"=1+1","<script>example</script>",,,,p'
  const file = input(name, [header, planRow, '', taskRow].join('\r\n') + '\r\n')
  const result = parsePlanFiles([file])
  const [plan, task] = result.items
  assert.equal(result.items.length, 2)
  assert.deepEqual(
    result.files.map(({ name, count }) => ({ name, count })),
    [{ name, count: 2 }],
  )
  assert.ok(result.files[0].columns.some(({ header, field }) => header.toLowerCase() === 'name' && field))
  assert.deepEqual(plan, {
    id: plan.id,
    revision: 1,
    kind: 'plan',
    title: 'Launch, phase 1',
    body: 'Quote: "approved"\r\nNext line 🧭',
    date: '2028-02-29',
    owner: 'Ada',
    status: 'Ready',
    links: [],
    source: { file: name, row: 2, text: planRow },
  })
  assert.match(plan.id, uuid)
  assert.match(task.id, uuid)
  assert.notEqual(task.id, plan.id)
  assert.deepEqual(task, {
    id: task.id,
    revision: 1,
    kind: 'task',
    title: '=1+1',
    body: '<script>example</script>',
    date: '',
    owner: '',
    status: '',
    links: [plan.id],
    source: { file: name, row: 5, text: taskRow },
  })
})

test('resolves forward and cross-file references to peer IDs within the import', () => {
  const [report, landing, email] = parsePlanFiles([
    input('Updates.csv', 'id,kind,title,depends_on\nreport,update,Publish status,"landing,email"'),
    input('Tasks.csv', 'id,title,depends_on\nlanding,Review landing page,\nemail,Send announcement,landing'),
  ]).items
  assert.equal(report.title, 'Publish status')
  assert.equal(report.kind, 'update')
  assert.deepEqual(report.links, [landing.id, email.id])
  assert.deepEqual(landing.links, [])
  assert.deepEqual(email.links, [landing.id])
  assert.equal(new Set([report.id, landing.id, email.id]).size, 3)
  assert.ok([report.id, landing.id, email.id].every((id) => uuid.test(id)))
})

test('rejects malformed CSV, invalid calendar dates, and ambiguous dependencies', () => {
  const invalid = [
    ['name,body\nUnclosed,"oops', /quot|csv/i],
    ['kind,body\ntask,No title', /title|header|column/i],
    ['title,date\nInvalid leap day,2027-02-29', /date/i],
    ['title,date\nNoncanonical date,2028-2-9', /date/i],
    ['title,kind\nUnknown kind,epic', /kind|plan|task|update/i],
    ['id,title,depends_on\na,Missing peer,b', /depend|reference|link/i],
    ['id,title,depends_on\na,Self link,a', /depend|reference|link/i],
  ]
  for (const [text, expected] of invalid) {
    assert.throws(() => parsePlanFiles([input('Invalid.csv', text)]), expected)
  }
  assert.throws(
    () => parsePlanFiles([input('One.csv', 'id,title\na,First'), input('Two.csv', 'id,title\na,Second')]),
    /duplicat|used more than once|unique|distinct/i,
  )
})

test('prepares unrecognized columns for explicit mapping and retains IDs across previews', () => {
  const name = 'Tracker export.csv'
  const header = '"Label from tracker","Journal column","Custom person field","Due Date"'
  const row = '"Publish launch plan","=1+1\r\nNotes stay literal",Ada,2028-02-29'
  const prepared = preparePlanImport([input(name, header + '\r\n' + row)])
  assert.deepEqual(prepared.mappings, [
    {
      name,
      columns: [
        { header: 'Label from tracker', match: null },
        { header: 'Journal column', match: null },
        { header: 'Custom person field', match: null },
        { header: 'Due Date', match: 'date' },
      ],
    },
  ])
  assert.throws(() => prepared.preview(), /title/i)

  const mapping = (...matches) => new Map([[name, matches]])
  const mapped = mapping('title', 'body', 'owner', 'date')
  const [first] = prepared.preview(mapped).items
  assert.deepEqual(prepared.preview(mapped).items, [first])
  assert.match(first.id, uuid)
  assert.equal(first.title, 'Publish launch plan')
  assert.equal(first.body, '=1+1\r\nNotes stay literal')
  assert.equal(first.owner, 'Ada')
  assert.equal(first.date, '2028-02-29')
  assert.deepEqual(first.source, { file: name, row: 2, text: row })

  const [remapped] = prepared.preview(mapping('title', null, 'status', 'date')).items
  assert.deepEqual(remapped, { ...first, body: '', owner: '', status: 'Ada' })
  assert.throws(
    () => prepared.preview(mapping('title', 'body', 'title', 'date')),
    /one|duplicat|distinct|unique/i,
  )
  assert.throws(() => prepared.preview(mapping('title', 'body', 'date', null)), /date/i)
})

test('recognizes headings, updates and checkbox tasks, with their original source ranges', () => {
  const name = 'Launch.md'
  const introduction = '# Product launch\r\nRegional rollout notes'
  const task = '- [ ] Prepare launch page'
  const done = '- [x] Get design sign-off'
  const update = '## Update: Readiness\r\nLegal approved the copy.'
  const { items } = parsePlanFiles([input(name, [introduction, task, done, update].join('\r\n'))])
  assert.deepEqual(
    items.map(({ kind, title }) => [kind, title]),
    [
      ['plan', 'Product launch'],
      ['task', 'Prepare launch page'],
      ['task', 'Get design sign-off'],
      ['update', 'Readiness'],
    ],
  )
  assert.equal(items[1].status, 'To do')
  assert.equal(items[2].status, 'Done')
  assert.deepEqual(
    items.map(({ source }) => source),
    [
      { file: name, row: 1, text: introduction },
      { file: name, row: 3, text: task },
      { file: name, row: 4, text: done },
      { file: name, row: 5, text: update },
    ],
  )
})

test('leaves fenced Markdown literal and resolves explicitly marked note dependencies', () => {
  const plan = [
    '# Launch plan',
    'ID: launch',
    'Owner: Maya',
    'Date: 2028-04-30',
    'Status: Ready',
    '',
    '```md',
    '## Example heading',
    '- [x] Literal checkbox',
    '```',
  ].join('\n')
  const task = 'Task: Publish campaign\nDepends on: launch'
  const { items } = parsePlanFiles([input('Plan.md', plan + '\n' + task)])
  assert.equal(items.length, 2)
  const [first, second] = items
  assert.equal(first.body, '```md\n## Example heading\n- [x] Literal checkbox\n```')
  assert.equal(first.owner, 'Maya')
  assert.equal(first.date, '2028-04-30')
  assert.equal(first.status, 'Ready')
  assert.deepEqual(first.source, { file: 'Plan.md', row: 1, text: plan })
  assert.equal(second.kind, 'task')
  assert.equal(second.title, 'Publish campaign')
  assert.deepEqual(second.links, [first.id])
  assert.deepEqual(second.source, { file: 'Plan.md', row: 11, text: task })
})

test('imports unstructured plain notes as one item with an exact body and source', () => {
  const name = 'Release notes.txt'
  const text = '\r\n  We approved the release.\r\n\r\n\tFollow up next week.  \r\n'
  const { items } = parsePlanFiles([input(name, text)])
  assert.equal(items.length, 1)
  assert.equal(items[0].kind, 'plan')
  assert.equal(items[0].title, 'Release notes')
  assert.equal(items[0].body, text)
  assert.deepEqual(items[0].source, { file: name, row: 1, text })
})

test('enforces the item count and field limits without silently dropping or clipping records', () => {
  const rows = Array.from({ length: 100 }, (_, i) => `Item ${i + 1}`).join('\n')
  assert.equal(parsePlanFiles([input('Limit.csv', `title\n${rows}`)]).items.length, 100)
  assert.throws(() => parsePlanFiles([input('Limit.csv', `title\n${rows}\nOne more`)]), /100/)

  const fields = {
    title: 'x'.repeat(160),
    body: '🧭'.repeat(8000),
    owner: '王'.repeat(100),
    status: 'x'.repeat(100),
  }
  const csv = (values) => input('Bounds.csv', 'title,body,owner,status\n' + Object.values(values).join(','))
  const [row] = parsePlanFiles([csv(fields)]).items
  for (const [key, value] of Object.entries(fields)) {
    assert.equal(row[key], value)
    assert.throws(() => parsePlanFiles([csv({ ...fields, [key]: value + 'x' })]), /160|16.?000|100/)
  }
})

test('reads supported local files exactly and rejects unsupported, invalid, and oversized input', async () => {
  const note = 'First line\r\nSecond line 👩🏽‍💻\r'
  const files = [
    new File([note], 'Notes.TXT', { type: 'application/octet-stream' }),
    new File(['# Launch\n'], 'Plan.MARKDOWN'),
    new File(['title\nLaunch'], 'Tasks.CSV'),
  ]
  assert.deepEqual(await readPlanFiles(files), [
    input('Notes.TXT', note),
    input('Plan.MARKDOWN', '# Launch\n'),
    input('Tasks.CSV', 'title\nLaunch'),
  ])
  await assert.rejects(readPlanFiles([new File(['x'], 'Unknown.pdf')]), /csv|markdown|text/i)
  await assert.rejects(readPlanFiles([new File([Uint8Array.of(0xc0, 0xaf)], 'Invalid.md')]), /UTF-8/i)
  assert.throws(() => parsePlanFiles([input('Invalid.txt', 'before\0after')]), /control|binary|character/i)

  const half = '🧭'.repeat(25_000)
  const exact = [new File([half], 'A.txt'), new File([half], 'B.txt')]
  const atLimit = await readPlanFiles(exact)
  assert.equal(
    atLimit.reduce((total, file) => total + file.text.length, 0),
    100_000,
  )
  await assert.rejects(readPlanFiles([...exact, new File(['x'], 'C.txt')]), /100.?000/i)
  assert.throws(() => parsePlanFiles([...atLimit, input('C.txt', 'x')]), /100.?000/i)
})
