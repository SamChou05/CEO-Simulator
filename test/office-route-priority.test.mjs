import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const { outputFiles } = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('..', import.meta.url)),
    contents: `export * from './src/office/connections'
               export { missionScope } from './src/missions/scope'`,
  },
  format: 'esm',
  bundle: true,
  write: false,
})
const { connections, waitHint, waitingForCode, missionScope } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
)
const task = (id, worker, deps = [], status = 'waiting') => ({
  id,
  worker,
  title: deps.length ? 'Run smoke tests' : 'Build endpoint',
  deps,
  status,
})
const project = (...tasks) => ({
  id: 'catalog',
  workers: ['Ada', 'Ben', 'Cleo', 'Dai'].map((name) => ({ id: name, name })),
  tasks,
  issues: [],
  messages: [],
})
const links = (p, mission, hidden = []) =>
  connections(p, hidden, missionScope(p, mission)).flatMap((pair) => pair.links)
const issue = (id, kind, task) => ({
  id,
  kind,
  task: task.id,
  worker: task.worker,
  title: 'Review ' + task.id,
  at: 1,
})

test('connection labels follow the dependent stage and the actual message origin across repeated runs', () => {
  const p = project(
    ...['first', 'second', 'manual'].flatMap((prefix) => [
      task(prefix + '-api', 'Ada'),
      task(prefix + '-smoke', 'Ben', [prefix + '-api']),
    ]),
  )
  p.tasks.push({ ...task('delegate', 'Cleo'), parent: 'first-smoke' })
  p.missions = ['second', 'first'].map((id) => ({
    id,
    goal: 'Member pricing',
    at: 1,
    steps: [{ task: id + '-api' }, { task: id + '-smoke' }],
  }))
  const note = { from: 'Ada', to: 'Ben', state: 'sent', kind: 'message', text: 'Notes' }
  p.messages = [
    { ...note, id: 'q', kind: 'question', task: 'first-api' },
    { ...note, id: 'answer', from: 'Ben', to: 'Ada', task: 'second-smoke', replyTo: 'q' },
    { ...note, id: 'deferred', defer: true },
    { ...note, id: 'standalone', task: 'first-api', usageRoot: 'message:standalone' },
    { ...note, id: 'handoff', kind: 'handoff', task: 'manual-api', usageRoot: 'task:second-smoke' },
  ]
  const all = links(p)
  const caption = (id) => all.find((link) => link.target.id === id).state
  assert.match(caption('first-smoke'), /Run 1 · Member pricing · Stage 2/)
  assert.match(caption('second-smoke'), /Run 2 · Member pricing · Stage 2/)
  assert.match(caption('manual-smoke'), /Outside missions/)
  assert.match(caption('delegate'), /Run 1 · Member pricing/)
  assert.match(caption('answer'), /Run 1 · Member pricing · Stage 1/)
  assert.match(caption('handoff'), /Run 2 · Member pricing · Stage 2/)
  assert.match(caption('deferred'), /Next assignment · Outside missions/)
  assert.match(caption('standalone'), /Outside missions/)
  assert.deepEqual(
    links(p, 'first').map((x) => x.target.id),
    ['first-smoke', 'q', 'answer', 'delegate'],
  )
  assert.deepEqual(
    links(p, 'second', ['handoff']).map((x) => x.target.id),
    ['second-smoke'],
  )
})

test('an upstream permission wins the wait shortcut without hijacking sibling route clicks', () => {
  const root = task('root', 'Ben', ['near', 'later'])
  const near = task('near', 'Ada', [], 'working')
  const later = task('later', 'Cleo', ['deep'])
  const deep = task('deep', 'Dai', [], 'blocked')
  const p = project(root, near, later, deep)
  p.issues = [issue('access', 'permission', deep)]
  const route = (worker) => links(p).find((link) => link.a === worker && link.b === 'Ben')
  assert.deepEqual(waitHint(p, root).target, { kind: 'issue', id: 'access' })
  assert.equal(
    waitHint(p, root).text,
    'Waiting for Ada + Cleo · Prerequisite · Build endpoint · Review permission for Dai · Review deep',
  )
  assert.equal(route('Cleo').priority, 0)
  assert.deepEqual(route('Cleo').target, { kind: 'issue', id: 'access' })
  assert.deepEqual(route('Ada').target, { kind: 'task', id: 'root' })
  p.issues.unshift(issue('hold', 'decision change', root))
  assert.match(waitHint(p, root).text, /Review decision/)
  assert.deepEqual(waitHint(p, root).target, { kind: 'task', id: 'root' })
  p.issues.forEach((request) => (request.closed = 'Done'))
  assert.deepEqual(waitHint(p, root).target, { kind: 'task', id: 'near' })
  near.status = 'queued'
  p.issues.push(issue('budget:task:near', 'budget', near))
  p.usage = { waits: [{ kind: 'turns', task: 'near', worker: 'Ada', root: 'task:near' }] }
  assert.deepEqual(waitHint(p, root).target, { kind: 'usage', id: 'budget:task:near' })
  assert.deepEqual(route('Ada').target, { kind: 'usage', id: 'budget:task:near' })
})

test('cancelled or missing prerequisites lead to repair and never signal a checkout wait', () => {
  const pre = task('pre', 'Ada', [], 'cancelled')
  const other = task('other', 'Cleo', [], 'working')
  const dependent = {
    ...task('smoke', 'Ben', ['other', 'pre']),
    waitReason: 'Previous hold',
    codeDeps: ['pre'],
  }
  const p = project(dependent, pre, other)
  const repair = { kind: 'task', id: 'smoke', tab: 'edit' }
  assert.equal(waitingForCode(p, dependent), false)
  assert.match(waitHint(p, dependent).text, /Prerequisite cancelled/)
  assert.deepEqual(waitHint(p, dependent).target, repair)
  const route = () => links(p).find((link) => link.a === 'Ada')
  assert.deepEqual(route().target, repair)
  assert.match(route().state, /Prerequisite cancelled/)
  assert.doesNotMatch(route().heading, /waiting on|needs code/)
  pre.parent = dependent.id
  assert.equal(route(), undefined)
  // A cancelled delegate can report an outcome, but can't supply required code.
  assert.deepEqual(waitHint(p, dependent).target, repair)
  dependent.codeDeps = []
  assert.deepEqual(waitHint(p, dependent).target, { kind: 'task', id: 'other' })
  dependent.codeDeps = ['pre']
  delete pre.parent
  pre.status = 'working'
  assert.equal(waitingForCode(p, dependent), false)
  assert.equal(route().state, 'Dependency')
  pre.status = other.status = 'completed'
  assert.equal(waitingForCode(p, dependent), true)
  assert.equal(route().state, 'Waiting for code')
  delete dependent.codeDeps
  assert.equal(waitingForCode(p, dependent), false)
  assert.equal(route(), undefined)
  dependent.deps.push('gone')
  assert.match(waitHint(p, dependent).text, /Prerequisite missing/)
  assert.deepEqual(waitHint(p, dependent).target, repair)
})

test('ambiguous claims do not add stage numbers to an unrelated Office link', () => {
  const p = project(task('api', 'Ada'), task('smoke', 'Ben', ['api']))
  p.missions = ['a', 'b'].map((id) => ({ id, goal: 'Repeat', at: 1, steps: [{ task: 'smoke' }] }))
  const [route] = links(p)
  assert.doesNotMatch(route.state, /Repeat|Stage/)
})

test('an unanswered question identifies its recipient during an exchange hold and returns to its own receipt', () => {
  const sender = task('sender', 'Ada')
  const p = project(sender)
  const question = {
    id: 'ask',
    task: 'sender',
    from: 'Ada',
    to: 'Dai',
    kind: 'question',
    text: 'Keep expiration?',
    state: 'sent',
  }
  p.messages = [question]
  p.issues = [
    { id: 'hold', worker: 'Dai', kind: 'exchange', title: 'Check this exchange', deliveries: ['ask'] },
  ]
  const hint = () => waitHint(p, sender)
  assert.equal(hint().text, 'Waiting for Dai · Review exchange · Check this exchange')
  assert.deepEqual(hint().target, { kind: 'issue', id: 'hold' })
  p.issues = []
  assert.equal(hint().text, 'Waiting for Dai · Awaiting delivery · Keep expiration?')
  assert.deepEqual(hint().target, { kind: 'message', id: 'ask' })
  question.receivedAt = 100
  assert.equal(hint().text, 'Waiting for Dai · Retry pending · Keep expiration?')
  assert.equal(links(p)[0].state, 'Question · Retry pending')
  question.failed = true
  assert.match(hint().text, /Delivery failed/)
  question.dismissed = true
  assert.equal(hint(), undefined)
})
