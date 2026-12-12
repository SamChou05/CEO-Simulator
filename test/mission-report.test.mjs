import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Markdown from 'react-markdown'

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/missions/buildMissionReport.ts', import.meta.url))],
  bundle: true,
  format: 'esm',
  write: false,
})
const { buildMissionReport, reportMarkdown, sameReport } = await import(
  'data:text/javascript,' + encodeURIComponent(outputFiles[0].text)
)

const secret = '/Users/private/token'
const github = { repo: 'Orbit/Frontend', kind: 'pr', number: 88 }
const version = 'c'.repeat(32)
const worker = 'private-agent'
const at = Date.UTC(2030, 3, 1)
function project(count = 2) {
  const steps = Array.from({ length: count }, (_, i) => ({ id: 's' + i, task: 'private-task-' + i }))
  const source = { stepId: 's0', github }
  const tasks = steps.map(({ id: step, task: id }, i) => ({
    id,
    step,
    mission: 'run',
    worker,
    title: secret,
    context: secret,
    expected: secret,
    files: secret,
    status: 'completed',
    assignmentVersion: version,
    deps: [],
    result: 'Note' + i + '\n' + secret,
    attempts: [
      {
        id: 'a' + i,
        worker,
        status: 'completed',
        turn: 'private-turn',
        cwd: secret,
        reason: secret,
        after: { revision: 'a'.repeat(40), branch: secret },
      },
    ],
  }))
  tasks[0].github = github
  return {
    id: 'private-project',
    name: secret,
    cwd: secret,
    missions: [{ id: 'run', at, steps, source, goal: secret }],
    tasks,
    issues: [],
    messages: [],
    workers: [{ id: worker, name: 'Ada', instructions: secret }],
  }
}

const preview = (p) => buildMissionReport(p, 'run')
const summary = (p, options) => reportMarkdown(preview(p), options)
const excerpt = (stage, end = 5, start = 0) => ({ stage, start, end })
const optedIn = { github: true, names: true, excerpts: [excerpt(1)] }

test('the default report uses stage numbers, stable owner aliases and bounded checkout observations', () => {
  const p = project(3)
  p.workers.push({ id: 'private-other', name: 'Bea' })
  const [first, second] = p.tasks
  second.worker = 'private-other'
  second.status = 'waiting'
  second.waitReason = secret
  second.attempts = []
  first.attempts.unshift({ id: 'old', worker, status: 'interrupted' })
  first.attempts.at(-1).checkRunId = 'private-check'
  const check = { worker, name: secret, source: secret, reason: secret }
  first.checkRuns = [
    { ...check, id: 'private-check', revision: 'b'.repeat(64), status: 'passed', code: 0 },
    { ...check, id: 'later', status: 'failed' },
  ]
  const before = structuredClone(p)
  const md = summary(p)
  assert.match(md, /stage 1[\s\S]*agent 1[\s\S]*stage 2[\s\S]*agent 2[\s\S]*stage 3[\s\S]*agent 1/i)
  assert.match(md, /attempt.*completed/i)
  assert.match(md, /attempt check.*passed/i)
  assert.match(md, /latest check.*failed/i)
  assert.match(md, /a{7,}/)
  assert.match(md, /b{7,}/)
  assert.match(md, /2 of 3 complete/i)
  assert.match(md, /waiting[\s\S]*prerequisite/i)
  assert.doesNotMatch(md, /private|Ada|Bea|Orbit|Note|interrupted|a{40}|b{64}/i)
  assert.match(summary(p, { names: true }), /Ada/)
  assert.deepEqual(p, before)
})

test('waits use fixed categories, never names, issue text, check output or unknown status strings', () => {
  const p = project()
  const task = p.tasks[1]
  task.status = 'blocked'
  p.issues.push({ id: 'gate', kind: 'permission', worker, task: task.id, title: secret, reason: secret })
  task.attempts[0].status = secret
  task.attempts[0].after.revision = secret
  task.checkRuns = [{ id: 'bad', status: secret, worker, revision: secret }]
  p.workers[0].name = '![private](https://private.invalid)'
  const md = summary(p, { names: true })
  assert.match(md, /permission/i)
  assert.doesNotMatch(md, /private/i)
})

test('an opted-in GitHub link uses only the unique recorded stage and matching explicit reference', () => {
  const p = project()
  for (const [kind, path] of [
    ['issue', 'issues'],
    ['pr', 'pull'],
  ]) {
    const ref = { ...github, kind }
    p.missions[0].source.github = ref
    p.tasks[0].github = ref
    assert.ok(summary(p, { github: true }).includes('https://github.com/Orbit/Frontend/' + path + '/88'))
  }
  for (const invalid of [null, undefined, { ...github, number: 89 }, { ...github, kind: 'issue' }]) {
    p.tasks[0].github = invalid
    assert.doesNotMatch(summary(p, { github: true }), /github\.com/i)
  }
  for (const repo of ['Orbit/..', 'Orbit/Repo?key=private', 'Orbit/Repo)\n[bad](file:///private)']) {
    p.missions[0].source.github = p.tasks[0].github = { ...github, repo }
    assert.doesNotMatch(summary(p, { github: true }), /github\.com|private/i)
  }
})

test('ambiguous assignments cannot supply a source link or result across mission boundaries', () => {
  assert.equal(preview(project(51)), undefined)
  for (const damage of [
    (p, m) => p.missions.push({ ...m }),
    (p, m) => p.missions.push({ ...m, id: 'other' }),
    (p, m) => (m.steps[1].id = m.steps[0].id),
    (p, m) => (m.steps[1].task = m.steps[0].task),
    (p) => p.tasks.push({ ...p.tasks[0] }),
    (p) => (p.tasks[0].mission = 'other'),
    (p) => (p.tasks[0].step = 's1'),
    (p) => (p.tasks[0].parent = 'other'),
  ]) {
    const p = project()
    damage(p, p.missions[0])
    const report = preview(p)
    if (report) assert.doesNotMatch(reportMarkdown(report, optedIn), /Note0|github\.com/)
  }
})

test('snapshot comparison ignores chat but detects changed assignments, results, owners and source', () => {
  const original = preview(project())
  const p = project()
  p.workers[0].chat = [{ text: secret }]
  assert.equal(sameReport(original, preview(p)), true)
  for (const change of [
    (p) => (p.id = 'other'),
    (p) => (p.tasks[0].result += 'new'),
    (p) => (p.tasks[0].assignmentVersion = 'd'.repeat(32)),
    (p) => (p.tasks[0].attempts[0].id = 'new'),
    (p) => (p.tasks[0].status = 'failed'),
    (p) => (p.workers[0].name = 'New name'),
    (p) => (p.tasks[0].github = null),
  ]) {
    const next = project()
    change(next)
    assert.equal(sameReport(original, preview(next)), false, String(change))
  }
})

test('only the completed result of the accepted attempt is eligible when review was required', () => {
  const p = project()
  p.tasks[0].review = true
  const issue = {
    id: 'review',
    kind: 'review',
    task: p.tasks[0].id,
    worker,
    closed: 'Accept result',
    acceptance: { attempt: 'a0', at, decisions: [] },
  }
  p.issues.push(issue)
  assert.match(summary(p, optedIn), /Note0/)
  for (const change of [
    (p) => (p.demo = true),
    (p) => (p.issues[0].acceptance.attempt = 'old'),
    (p) => (p.issues[0].closed = undefined),
    (p) => (p.issues[0].closed = 'Needs revision'),
    (p) => (p.issues[0].result = 'Different response'),
    (p) => (p.issues[0].acceptance.revision = 'b'.repeat(40)),
    (p) => p.issues.push({ ...p.issues[0] }),
    (p) => p.tasks[0].attempts.unshift(null),
    (p) => (p.tasks[0].attempts[0].turn = undefined),
    (p) => (p.tasks[0].status = 'waiting'),
    (p) => (p.tasks[0].assignmentVersion = undefined),
  ]) {
    const next = structuredClone(p)
    change(next)
    assert.doesNotMatch(summary(next, optedIn), /Note0/)
  }
})

test('selection offsets follow the textarea and hostile excerpts remain literal Markdown code', () => {
  const p = project()
  const selection = '🧭\n~~~\n```\n# Attack\n![bad](https://never.invalid)\n<script>\u202e'
  p.tasks[0].result = 'private\r\n' + selection + secret
  const md = summary(p, { excerpts: [excerpt(1, 8 + selection.length, 8)] })
  assert.match(md, /🧭/)
  assert.doesNotMatch(md, /private|\u202e|\r/i)
  const html = renderToStaticMarkup(createElement(Markdown, null, md))
  assert.match(html, /<code[^>]*>[\s\S]*Attack[\s\S]*<\/code>/)
  assert.doesNotMatch(html, /<img|<script|<h1>Attack|<a /)
})

test('excerpt limits reject partial emoji, excess length, duplicate stages and a fifth result', () => {
  const p = project(5)
  p.tasks[0].result = 'Note0🧭' + 'x'.repeat(620)
  assert.ok(summary(p, { excerpts: [excerpt(1, 600)] }).includes('x'.repeat(593)))
  for (const range of [excerpt(1, 6), excerpt(1, 601), excerpt(1, 90, -1), excerpt(1, 9.5)]) {
    assert.doesNotMatch(summary(p, { excerpts: [range] }), /Note0|\ufffd/)
  }
  p.tasks[0].result = 'x'.repeat(32_767) + '🧭tail'
  assert.doesNotMatch(summary(p, { excerpts: [excerpt(1, 32_768, 32_767)] }), /\ufffd/)
  p.tasks[0].result = 'x'.repeat(32_768) + 'tail'
  assert.doesNotMatch(summary(p, { excerpts: [excerpt(1, 32_772, 32_768)] }), /tail/)
  for (const stages of [
    [1, 1],
    [1, 2, 3, 4, 5],
  ]) {
    const excerpts = stages.map((i) => excerpt(i))
    assert.throws(() => summary(p, { excerpts }), /stage/i)
  }
})

test('internal waits cite stage numbers, without exposing a prerequisite title or a peer prompt', () => {
  const p = project()
  const [first, second] = p.tasks
  first.status = 'working'
  second.status = 'waiting'
  second.deps = [first.id]
  assert.match(summary(p), /Waiting for stage 1/)
  p.issues.push({ id: 'q', kind: 'question', worker, task: first.id, title: secret, reason: secret })
  const md = summary(p)
  assert.match(md, /Prerequisite stage 1 · Waiting for an answer/)
  assert.doesNotMatch(md, /private/)
})

test('a full mission stays bounded and excludes schedule metadata and oversized private labels', () => {
  const p = project(50)
  const huge = '/private/'.repeat(5000)
  p.missions[0].schedule = { id: huge, revision: 2, first: huge, through: huge }
  p.workers[0].name = huge
  for (const t of p.tasks) {
    t.title = huge
    t.result = '~'.repeat(600) + huge
  }
  const md = summary(p, { names: true, excerpts: [1, 2, 3, 50].map((n) => excerpt(n, 600)) })
  assert.match(md, /50 of 50 complete/)
  assert.match(md, /Selected result excerpts/)
  assert.doesNotMatch(md, /private|schedule/i)
  assert.ok(Buffer.byteLength(md) < 65_536)
})
