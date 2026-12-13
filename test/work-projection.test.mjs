import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const { outputFiles } = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('../src/', import.meta.url)),
    contents: `
      export { taskRows, taskResults, messageRows, activityRows } from './work/projection'
      export { activityLabels } from './work/activityLabels'
      export { runSelection } from './missions/runSelection'
    `,
  },
  bundle: true,
  format: 'esm',
  write: false,
})
const { taskRows, taskResults, messageRows, activityRows, runSelection, activityLabels } = await import(
  'data:text/javascript,' + encodeURIComponent(outputFiles[0].text)
)

const all = { query: '', filter: 'All', matchesAgent: () => true }
const task = (id, at, extra) => ({ id, at, title: id, worker: 'a', status: 'queued', deps: [], ...extra })
const message = (id, at, extra) => ({ id, at, from: 'a', to: 'b', kind: 'question', state: 'sent', ...extra })
const project = (id) => ({
  id,
  name: id,
  tasks: [],
  messages: [],
  events: [],
  issues: [],
  workers: [
    { id: 'a', name: 'Ada' },
    { id: 'b', name: 'Sam' },
  ],
})
const keys = (rows) => rows.map(({ p, t, m, e }) => p.id + '/' + (t ?? m ?? e).id)

test('task groups preserve snapshot sibling and trailing order, even across filters', () => {
  const p = project('p')
  p.tasks = [
    task('deep', 45, { parent: 'kid' }),
    task('done', 50, { status: 'completed' }),
    task('kid', 1, { parent: 'root' }),
    task('orphan', 20, { parent: 'missing' }),
    task('x', 2, { parent: 'y' }),
    task('cancel', 8, { parent: 'root', status: 'cancelled' }),
    task('root', 10),
    task('finish', 9, { parent: 'root', status: 'completed' }),
    task('y', 3, { parent: 'x' }),
  ]
  const q = project('q')
  q.tasks = [task('root', 99)]
  const before = structuredClone(p)
  const rows = taskRows([p, q], all)
  assert.deepEqual(keys(rows), [
    'p/orphan',
    'p/root',
    'p/kid',
    'p/cancel',
    'p/finish',
    'p/done',
    'p/deep',
    'p/x',
    'p/y',
    'q/root',
  ])
  assert.equal(rows[0].child, false)
  assert.equal(rows[1].detail, '1 of 2 subtasks complete')
  assert.equal(rows[6].child, true)
  const completed = taskRows([p], { ...all, filter: 'Completed' })
  assert.deepEqual(keys(completed), ['p/finish', 'p/done'])
  assert.equal(completed[0].child, true)
  assert.deepEqual(
    keys(taskRows([p, q], { ...all, matchesAgent: (project, id) => project === q && id === 'a' })),
    ['q/root'],
  )
  assert.deepEqual(p, before)
})

test('direct gates, prerequisite gates and ordinary waiting reasons stay distinct', () => {
  const p = project('p')
  p.tasks = [
    task('owner', 4, { status: 'waiting', deps: ['check'] }),
    task('check', 3, { waitReason: 'stale', expected: 'Full inventory' }),
    task('ordinary', 2, { deps: ['old', 'cancel'], files: 'config' }),
    task('old', 1, { status: 'cancelled' }),
    task('cancel', 0, { parent: 'ordinary', status: 'cancelled' }),
  ]
  p.messages = [
    message('q', 1, { task: 'ordinary', text: 'Ready?' }),
    message('d', 2, { task: 'ordinary', dismissed: true }),
  ]
  p.issues = [{ id: 'i', kind: 'review', task: 'check', title: 'Approve inventory', at: 1 }]
  const rows = taskRows([p], { ...all, filter: 'Open' })
  assert.deepEqual(
    rows.map((r) => r.detail),
    [
      'Review result · Prerequisite · check',
      'Approve inventory',
      'Waiting for Ada · old (cancelled), Sam · Ready?',
    ],
  )
  const direct = taskRows([p], { ...all, filter: 'Needs action' })
  assert.deepEqual(keys(direct), ['p/check'])
  assert.equal(direct[0].detail, 'Approve inventory')

  p.issues[0].closed = 'Approved'
  assert.deepEqual(taskRows([p], { ...all, filter: 'Needs action' }), [])
  assert.equal(taskRows([p], all)[1].detail, 'stale')
  assert.deepEqual(keys(taskRows([p], { ...all, query: '  FULL Inventory ' })), ['p/check'])
})

test('real run selection follows delegated tasks and replies across reused project-local IDs', () => {
  const projects = ['p', 'q'].map(project)
  for (const p of projects) {
    p.tasks = [task('root', 2), task('child', 1, { parent: 'root' }), task('unrelated', 3)]
    p.missions = [{ id: 'run', goal: 'Release', at: 1, steps: [{ id: 's', task: 'root' }] }]
    p.messages = [
      message('reply', 2, { replyTo: 'ask', task: 'unrelated', from: 'b', to: 'a' }),
      message('ask', 1, { task: 'child' }),
      message('unrelated', 3, { task: 'unrelated' }),
    ]
  }
  const select = (project) => runSelection(projects, [{ project, mission: 'run' }])
  const selected = { ...all, selectedRuns: select('q'), query: 'release' }
  assert.deepEqual(keys(taskRows(projects, selected)), ['q/root', 'q/child'])
  const messages = messageRows(projects, selected)
  assert.deepEqual(keys(messages), ['q/reply', 'q/ask'])
  assert.equal(messages[0].mission, 'Release')
  const stale = { ...all, selectedRuns: select('gone') }
  assert.deepEqual(messageRows(projects, stale), [])
  assert.deepEqual(taskRows(projects, stale), [])
})

test('message ordering is global and stable, with project-aware participants and delivery search', () => {
  const [p, q] = ['p', 'q'].map(project)
  p.messages = [
    message('same', 3),
    message('acted', 4, { state: 'acted' }),
    message('gone', 1, { dismissed: true }),
  ]
  q.messages = [
    message('same', 3, { defer: true }),
    message('handoff', 6, { kind: 'handoff', from: 'b', to: 'a' }),
  ]
  const messages = (options) => keys(messageRows([p, q], { ...all, ...options }))
  assert.deepEqual(messages({ filter: 'Awaiting action' }), ['q/handoff', 'p/same', 'q/same'])
  const matchesAgent = (project, ...ids) => project === q && ids.includes('b')
  assert.deepEqual(messages({ matchesAgent }), ['q/handoff', 'q/same'])
  assert.deepEqual(messages({ matchesAgent, filter: 'Questions', query: 'Next assignment' }), ['q/same'])
})

test('activity merges history by project and ID before filtering and stable time sorting', () => {
  const [p, q] = ['p', 'q'].map(project)
  p.events = [
    { id: 'same', at: 10, kind: 'task' },
    { id: 'other', at: 2, kind: 'command' },
  ]
  q.events = [{ id: 'same', at: 2, kind: 'issue', worker: 'b' }]
  const history = {
    p: [
      { id: 'same', at: 1, kind: 'message', detail: 'Updated' },
      { id: 'first', at: 8, kind: 'file' },
    ],
  }
  const events = (options) => keys(activityRows([p, q], { ...all, ...options }, history))
  assert.deepEqual(events(), ['p/first', 'p/other', 'q/same', 'p/same'])
  assert.deepEqual(events({ filter: 'Work' }), ['p/first', 'p/other'])
  assert.deepEqual(events({ filter: 'Communication', query: 'updated' }), ['p/same'])
  assert.deepEqual(events({ filter: 'Decisions', query: 'sam' }), ['q/same'])
  assert.deepEqual(events({ matchesAgent: (project, id) => project === q && id === 'b' }), ['q/same'])
})

test('activity search uses only unambiguous project and task captions', () => {
  const p = project('p')
  const live = { id: 'same', kind: 'task', ref: 'one', at: 1 }
  p.events = [live]
  p.tasks = [task('one', 1)]
  p.missions = [{ id: 'ship', goal: 'Deploy release', at: 1, steps: [{ id: 'stage', task: 'one' }] }]
  const search = (rows) =>
    activityRows(rows, { ...all, query: 'Deploy release' }, {}, activityLabels(rows, new Map()))
  assert.equal(search([p]).length, 1)
  assert.equal(search([p, { ...p }]).length, 0)
  assert.equal(search([{ ...p, tasks: [...p.tasks, ...p.tasks] }]).length, 0)
  assert.equal(search([{ ...p, messages: [{ id: 'one' }] }]).length, 0)
  assert.equal(search([{ ...p, issues: [{ id: 'one' }] }]).length, 0)
})

test('cached history cannot redirect a live task or replace its worker', () => {
  const p = project('p')
  const live = {
    id: 'same',
    kind: 'task',
    at: 42,
    ref: 'run-2',
    worker: 'a',
    startedAttempt: 'real',
    text: 'Current result',
  }
  for (const edit of [
    { ref: 'run-1' },
    { worker: 'b' },
    { kind: 'message' },
    { startedAttempt: 'wrong' },
    { startedAttempt: undefined },
    { at: 41 },
  ]) {
    const stale = { ...live, ...edit, text: 'Other result' }
    for (const [current, cached] of [
      [live, stale],
      [stale, live],
    ]) {
      p.events = [current]
      assert.equal(activityRows([p], all, { p: [cached] })[0].e, current)
    }
  }
})

test('historical starts with conflicting event or attempt IDs cannot select a run by row order', () => {
  const p = project('p')
  p.events = []
  const start = { id: 'start', kind: 'task', at: 42, ref: 'run', worker: 'a', startedAttempt: 'first' }
  const other = { ...start, id: 'good', startedAttempt: 'verified' }
  for (const conflict of [{ id: 'also' }, { startedAttempt: 'instead' }, { worker: 'b' }]) {
    const disputed = { ...start, ...conflict }
    for (const rows of [
      [start, other, disputed],
      [disputed, other, start],
    ]) {
      assert.deepEqual(
        activityRows([p], all, { p: rows }).map(({ e }) => e),
        [other],
      )
    }
  }
  assert.equal(activityRows([p], all, { p: [start] })[0].e, start)
})

test('brief lookups keep live navigation over cached links and stay scoped to each project', () => {
  const [p, q] = ['p', 'q'].map(project)
  const live = { id: 'same', at: 5, worker: 'a', kind: 'lookup', lookup: { project: p.id, entries: [] } }
  const other = { ...live, lookup: { project: q.id, entries: [] } }
  const old = { ...live, id: 'old', at: 1 }
  const task = { id: 'task', at: 2, kind: 'task' }
  p.events = [live, task]
  const history = {
    p: [{ ...live, lookup: undefined }, { ...live, id: task.id }, old],
    q: [other],
  }
  const rows = (options) => activityRows([p, q], { ...all, ...options }, history).map(({ e }) => e)
  assert.deepEqual(rows(), [live, other, task, old])
  assert.deepEqual(rows({ filter: 'Brief lookups' }), [live, other, old])
  assert.deepEqual(rows({ filter: 'Brief lookups', matchesAgent: (project) => project === q }), [other])
})

test('reused workflow stage IDs retain the exact run on delegates and linked messages', () => {
  const p = project('p')
  p.missions = ['new', 'old'].map((id) => ({
    id,
    goal: 'Release',
    at: 1,
    steps: [{ id: 'verify', task: id + '-task' }],
  }))
  p.tasks = [task('new-task', 2), task('old-task', 1), task('child', 3, { parent: 'old-task' })]
  p.messages = [
    message('answer', 2, { replyTo: 'question', task: 'new-task' }),
    message('question', 1, { task: 'child' }),
  ]
  const labels = taskRows([p], all).map(({ t, mission }) => [t.id, mission])
  assert.deepEqual(labels, [
    ['new-task', 'Run 2 · Release'],
    ['old-task', 'Run 1 · Release'],
    ['child', 'Run 1 · Release'],
  ])
  const selectedRuns = runSelection([p], [{ project: 'p', mission: 'old' }])
  const replies = messageRows([p], { ...all, selectedRuns })
  assert.deepEqual(
    replies.map((row) => row.mission),
    ['Run 1 · Release', 'Run 1 · Release'],
  )
})

test('overlapping direct and inherited claims stay ambiguous even with only one run selected', () => {
  const p = project('p')
  p.tasks = [
    task('root', 5),
    task('child', 4, { parent: 'root' }),
    task('leaf', 3, { parent: 'child' }),
    task('shared', 2),
    task('other', 1),
  ]
  p.messages = [message('reply', 1, { task: 'leaf' }), message('shared', 2, { task: 'shared' })]
  const run = (id, ...tasks) => ({
    id,
    goal: id,
    at: 1,
    steps: tasks.map((task, i) => ({ id: 's' + i, task })),
  })
  const a = run('A', 'root', 'shared')
  const b = run('B', 'other', 'child', 'shared')
  for (const missions of [
    [a, b],
    [b, a],
  ]) {
    p.missions = missions
    const named = taskRows([p], all).filter((row) => row.mission)
    assert.deepEqual(
      named.map(({ t, mission }) => [t.id, mission]),
      [
        ['root', 'A'],
        ['other', 'B'],
      ],
    )
    assert.ok(messageRows([p], all).every((row) => !row.mission))
    for (const [mission, task] of [
      ['A', 'root'],
      ['B', 'other'],
    ]) {
      const selectedRuns = runSelection([p], [{ project: 'p', mission }])
      assert.deepEqual(keys(taskRows([p], { ...all, selectedRuns })), ['p/' + task])
      assert.deepEqual(messageRows([p], { ...all, selectedRuns }), [])
    }
  }
})

test('invalid stage references and duplicate task records cannot label unrelated work', () => {
  const p = project('p')
  p.missions = [
    null,
    { id: 'broken' },
    {
      id: 'ok',
      goal: 'Audit',
      at: 1,
      steps: [null, ...['', ' ', 23, 'duplicate', 'archived', 'safe', 'safe'].map((task) => ({ task }))],
    },
  ]
  p.tasks = [
    task('duplicate', 3),
    task('duplicate', 2),
    task('child', 1, { parent: 'duplicate' }),
    task('safe', 0),
  ]
  p.messages = [
    message('standalone', 4),
    message('duplicate', 3, { task: 'duplicate' }),
    message('child', 2, { task: 'child' }),
    message('old', 1, { task: 'archived' }),
  ]
  const labeled = (rows) => keys(rows.filter((row) => row.mission))
  assert.deepEqual(labeled(taskRows([p], all)), ['p/safe'])
  assert.deepEqual(labeled(messageRows([p], all)), ['p/old'])
  const selectedRuns = runSelection([p], [{ project: 'p', mission: 'ok' }])
  assert.deepEqual(keys(taskRows([p], { ...all, selectedRuns })), ['p/safe'])
  assert.deepEqual(keys(messageRows([p], { ...all, selectedRuns })), ['p/old'])
})

test('task search includes project, status, failure detail and visible wait reasons', () => {
  const p = project('Atlas')
  p.tasks = [
    task('build', 4, { status: 'failed' }),
    task('verify', 3, { status: 'waiting', deps: ['build'] }),
    task('other', 2, { waitReason: 'Checkout is dirty', status: 'waiting' }),
    task('triage', 1, { status: 'interrupted' }),
  ]
  p.issues = [
    {
      id: 'f',
      task: 'build',
      worker: 'a',
      at: 1,
      kind: 'failed',
      title: 'Turn failed',
      reason: 'Missing locale table',
    },
  ]
  const search = (query, filter = 'All') => keys(taskRows([p], { ...all, query, filter }))
  assert.deepEqual(search(' Atlas '), keys(taskRows([p], all)))
  assert.deepEqual(search('TURN FAILED', 'Needs action'), ['Atlas/build'])
  assert.deepEqual(search('locale table', 'Needs action'), ['Atlas/build'])
  assert.deepEqual(search('Prerequisite · build'), ['Atlas/verify'])
  assert.deepEqual(search('Checkout is dirty'), ['Atlas/other'])
  assert.deepEqual(search('Interrupted'), ['Atlas/triage'])
  assert.deepEqual(search('failed', 'Completed'), [])
})

test('deduplicate external prerequisite links by project and request without broadening task ownership', () => {
  const projects = ['Atlas', 'Beacon'].map(project)
  for (const p of projects) {
    p.tasks = [
      task('a', 3, { status: 'queued' }),
      task('b', 3, { status: 'queued' }),
      task('qa', 2, { status: 'waiting', deps: ['a', 'b'] }),
      task('launch', 1, { status: 'waiting', deps: ['qa', 'b'] }),
    ]
    p.missions = [
      { id: 'run', goal: 'Release', at: 1, steps: ['qa', 'launch'].map((task) => ({ id: task, task })) },
    ]
    p.issues = [{ id: 'budget:unit', task: 'a', kind: 'budget', title: 'Turn limit', at: 1 }]
    p.usage = { waits: ['a', 'b', 'a'].map((task) => ({ kind: 'turns', root: 'unit', worker: 'a', task })) }
  }
  const refs = projects.map((p) => ({ project: p.id, mission: 'run' }))
  const list = () =>
    taskResults(projects, { ...all, filter: 'Needs action', selectedRuns: runSelection(projects, refs) })
  const { rows, reviews } = list()
  assert.equal(rows.length, 0)
  assert.deepEqual(
    reviews.map((r) => [r.p.id, r.action.panel, r.affected.size]),
    [
      ['Atlas', { kind: 'usage', id: 'budget:unit' }, 2],
      ['Beacon', { kind: 'usage', id: 'budget:unit' }, 2],
    ],
  )
  projects[0].missions[0].steps.push({ id: 'a', task: 'a' })
  projects[1].issues[0].closed = 'Resolved'
  assert.deepEqual(keys(list().rows), ['Atlas/a'])
  assert.deepEqual(list().reviews, [])
  assert.deepEqual(taskResults(projects, { ...all, filter: 'Needs action' }).reviews, [])
})
