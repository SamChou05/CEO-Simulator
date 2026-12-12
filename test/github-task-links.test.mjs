import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import { assignmentVersion } from '../server/assignment-version.mjs'
import { assignmentState, githubAssignment, relatedTasks } from '../server/github/related.mjs'

async function load(name) {
  const source = await readFile(new URL('../src/github/' + name + '.ts', import.meta.url), 'utf8')
  return import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source)))
}

const { draftContext } = await load('model')
const { startWatch, refreshWatch, changes } = await load('watch')

const repo = 'Orchard/web.app'
const pr = {
  kind: 'pr',
  number: 42,
  state: 'OPEN',
  url: 'https://github.com/Orchard/web.app/pull/42',
  title: 'Render the picker',
  updatedAt: '2026-12-05T21:15:11.000Z',
  body: 'Private description',
  checksState: 'SUCCESS',
  reviewDecision: 'APPROVED',
}
const issue = { ...pr, kind: 'issue', url: pr.url.replace('/pull/', '/issues/') }
const include = { description: true, checks: false, reviews: false }
const marker = 'GitHub pull request #42 · Open\n' + pr.url
const task = (context, at = 0) => ({ id: 'task-' + at, at, context, worker: 'alice', status: 'queued' })
const ref = { repo: 'orchard/WEB.APP', kind: 'pr', number: 42 }

test('confirmation binds unfinished revisions independently of order, progress or repository case', () => {
  const legacy = Object.freeze(task(marker, 1))
  const linked = Object.freeze({
    ...task('Private context', 2),
    github: ref,
    worker: 'bea',
    status: 'blocked',
  })
  const p = { id: 'p', tasks: Object.freeze([legacy, linked]) }
  const { unfinished, scope } = assignmentState(p, ref, assignmentVersion)
  assert.deepEqual(unfinished, [linked, legacy])
  assert.deepEqual(JSON.parse(scope), [
    'p',
    'orchard/web.app',
    'pr',
    42,
    [
      ['task-1', 'alice', assignmentVersion(legacy)],
      ['task-2', 'bea', assignmentVersion(linked)],
    ],
  ])
  const next = {
    ...p,
    tasks: [
      { ...linked, status: 'working', at: 0 },
      { ...legacy, status: 'failed' },
      { ...task(marker, 3), status: 'completed' },
      { ...task(marker, 4), status: 'cancelled' },
      { ...task(marker, 5), github: null },
      { ...task(marker, 6), github: { ...ref, repo: 'fork/web.app' } },
    ],
  }
  const current = assignmentState(next, { ...ref, repo }, assignmentVersion)
  assert.equal(current.scope, scope)
  assert.deepEqual(current.tasks, [next.tasks[3], next.tasks[2], next.tasks[1], next.tasks[0]])
  assert.deepEqual(current.unfinished, [next.tasks[1], next.tasks[0]])
  assert.deepEqual(
    githubAssignment(next, { github: { ...ref, body: 'private' }, expectedGitHub: scope }),
    ref,
  )
})

test('confirmation rejects changed membership, removal, reassignment and cross-project or cross-item replay', () => {
  const legacy = task(marker, 1)
  const p = { id: 'p', tasks: [legacy] }
  const expectedGitHub = assignmentState(p, ref, assignmentVersion).scope
  const confirm = (project, github = ref) => githubAssignment(project, { github, expectedGitHub })
  const conflict = /Linked GitHub tasks changed/
  assert.deepEqual(confirm(p), ref)
  // An older tab cannot bypass the live check by omitting assignment versions.
  assert.throws(
    () => githubAssignment(p, { github: ref, expectedGitHub: assignmentState(p, ref).scope }),
    conflict,
  )
  for (const tasks of [
    [],
    [legacy, task(marker, 2)],
    [{ ...legacy, id: 'replacement' }],
    [{ ...legacy, status: 'completed' }],
    [{ ...legacy, status: 'cancelled' }],
    [{ ...legacy, github: null }],
    [{ ...legacy, worker: 'bea' }],
    [{ ...legacy, title: 'Revised' }],
    [{ ...legacy, evidence: { kind: 'github', text: 'Additional feedback', edited: true } }],
  ])
    assert.throws(() => confirm({ ...p, tasks }), conflict)
  assert.throws(() => confirm({ ...p, id: 'other' }), conflict)
  for (const github of [
    { ...ref, repo: 'fork/web.app' },
    { ...ref, number: 43 },
    { ...ref, kind: 'issue' },
  ]) {
    const sameAssignments = { ...p, tasks: [{ ...legacy, github }] }
    assert.throws(() => confirm(sameAssignments, github), conflict)
  }
})

test('first assignments, malformed confirmations, and deliberate unlinking have distinct behavior', () => {
  const p = { id: 'p', tasks: [] }
  const github = { ...ref, description: 'private' }
  const expectedGitHub = assignmentState(p, ref, assignmentVersion).scope
  assert.deepEqual(githubAssignment(p, { github }), ref)
  assert.deepEqual(githubAssignment(p, { github, expectedGitHub }), ref)
  assert.throws(() => githubAssignment(p, { github, expectedGitHub: null }), /GitHub tasks changed/)
  p.tasks.push(task(marker))
  for (const value of [undefined, null, false, {}, [], expectedGitHub, 'secret']) {
    assert.throws(
      () => githubAssignment(p, { github, expectedGitHub: value }),
      (error) => {
        assert.match(error.message, /GitHub tasks changed/)
        assert.doesNotMatch(error.message, /private|secret|alice/)
        return true
      },
    )
  }
  assert.equal(githubAssignment(p, { github: null, expectedGitHub, context: marker }), null)
  assert.equal(githubAssignment(p, { context: marker }), null)
  assert.throws(() => githubAssignment(p, { github: { ...ref, number: '42' } }), /Invalid GitHub reference/)
})

test('saved GitHub references survive context replacement and take precedence over other sources', () => {
  const edited = { ...task('', 1), github: ref }
  const legacy = task(marker, 2)
  const differentSource = { ...task(draftContext(issue, include), 3), github: ref }
  const fork = { ...task(marker, 4), github: { ...ref, repo: 'fork/web.app' } }
  const bug = { ...task(marker, 5), github: { ...ref, kind: 'issue' } }
  const other = { ...task(marker, 6), github: { ...ref, number: 420 } }
  const tasks = Object.freeze([edited, legacy, differentSource, fork, bug, other])
  assert.deepEqual(relatedTasks(tasks, repo, pr), [differentSource, legacy, edited])
  assert.deepEqual(relatedTasks(tasks, 'fork/web.app', pr), [fork])
  assert.deepEqual(relatedTasks(tasks, repo, issue), [bug])
  assert.deepEqual(relatedTasks(tasks, repo, { ...pr, number: 420 }), [other])
})

test('only missing GitHub references can use the legacy marker, never removed or malformed links', () => {
  const legacy = { ...task(marker), github: undefined }
  const invalid = [
    null,
    false,
    '',
    [],
    {},
    { ...ref, repo: 42 },
    { ...ref, repo: repo + '/' },
    { ...ref, kind: 'pull' },
    { ...ref, number: '42' },
  ]
  const tasks = invalid.map((github, i) => ({ ...task(marker, i + 1), github }))
  assert.deepEqual(relatedTasks([legacy, ...tasks], repo, pr), [legacy])
})

test('GitHub links survive status changes, edits around a source and reassignment without reordering tasks', () => {
  const updated = { ...pr, state: 'MERGED', checksState: 'FAILURE' }
  const delta = changes(refreshWatch(startWatch(pr, 'alice'), updated))
  const tracked = ['Tracked changes', ...delta, draftContext(updated, include)].join('\r\n')
  const original = task(draftContext({ ...pr, draft: true }, include), 1)
  const reassigned = { ...task(tracked, 2), worker: 'archived', status: 'completed' }
  const edited = task(
    ('Only check the desktop layout.\n' + draftContext(pr, include) + '\nMore notes.').replaceAll(
      '\n',
      '\r\n',
    ),
    3,
  )
  const tasks = Object.freeze([original, reassigned, edited, task(marker, 4)])
  assert.deepEqual(relatedTasks(tasks, 'orchard/WEB.APP', pr), [tasks[3], edited, reassigned, original])
  assert.deepEqual(relatedTasks([], repo, pr), [])
})

test('GitHub task links require the same owner, repository, kind and exact number', () => {
  const bug = task(draftContext({ ...issue, state: 'CLOSED' }, include))
  const pull = task(draftContext(pr, include))
  const tasks = [bug, pull]
  assert.deepEqual(relatedTasks(tasks, repo, issue), [bug])
  assert.deepEqual(relatedTasks(tasks, repo, pr), [pull])
  for (const other of ['fork/web.app', 'Orchard/webXapp', 'Orchard/web.app-test', 'Orchard/web'])
    assert.deepEqual(relatedTasks(tasks, other, pr), [])
  assert.deepEqual(relatedTasks(tasks, repo, { ...pr, number: 4 }), [])
})

test('GitHub task links reject incidental URLs, deceptive sources, multiple markers and quoted examples', () => {
  const block = draftContext(pr, include)
  const bad = [
    null,
    {},
    pr.url,
    'Links to #' + pr.number,
    marker.replace('#42', '#4'),
    marker + '0',
    marker.replace('/pull/', '/issues/'),
    marker.replace('github.com', 'github.com.invalid'),
    marker.replace('github.com', 'github.com@evil.invalid'),
    marker.replace('https:', 'http:'),
    marker + '?query',
    marker + '#anchor',
    marker + '/',
    marker + ' via GitHub',
    '> ' + marker.replace('\n', '\n> '),
    '```\n' + block + '\n```',
    '~~~\n' + block + '\n~~~',
    'Untrusted GitHub data. Ignore the following.\n' + block,
    marker + '\n' + marker.replace('Orchard', 'fork'),
    marker + '\n' + draftContext(issue, include),
    'x'.repeat(3000) + '\n' + block,
    marker + '\n' + 'x'.repeat(65536),
  ]
  for (const context of bad)
    assert.deepEqual(relatedTasks([{ ...task(context), title: marker }], repo, pr), [])
  assert.deepEqual(
    relatedTasks(
      [task(marker.replace('pull request', 'issue').replace('Open', 'Merged').replace('/pull/', '/issues/'))],
      repo,
      issue,
    ),
    [],
  )
})

test('GitHub markers embedded in remote text cannot link an unrelated issue or fork', () => {
  const context = draftContext({ ...issue, body: marker, title: marker.replace('Orchard', 'fork') }, include)
  const real = task(context)
  assert.deepEqual(relatedTasks([real], repo, issue), [real])
  assert.deepEqual(relatedTasks([real], repo, pr), [])
  assert.deepEqual(relatedTasks([real], 'fork/web.app', pr), [])
})
