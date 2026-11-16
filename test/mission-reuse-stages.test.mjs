import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const { outputFiles } = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('../src/missions', import.meta.url)),
    contents: `
      export { reuseStageLayout, acceptedLayout } from './reuseStages'
      export * from './process'
      export { instantiate, problem, readPlan } from './plan'
    `,
  },
  bundle: true,
  format: 'esm',
  write: false,
})
const {
  reuseStageLayout,
  acceptedLayout,
  startProcess,
  readProcesses,
  processProblem,
  instantiate,
  problem,
  readPlan,
} = await import('data:text/javascript,' + encodeURIComponent(outputFiles[0].text))

const ref = { project: 'alpha', mission: 'prior-run' }
const privateText = 'Private issue text'
const stage = (id) => ({ id, task: 'task:' + id })
function project() {
  const steps = ['verify', 'build', 'docs'].map(stage)
  const [verify, build, docs] = steps
  const task = ({ task: id, id: step }, fields) => ({
    id,
    step,
    mission: ref.mission,
    title: privateText,
    worker: 'old',
    context: privateText,
    files: privateText,
    expected: privateText,
    review: false,
    deps: [],
    status: 'completed',
    result: privateText,
    continuation: privateText,
    attempts: [{ result: privateText }],
    evidence: { kind: 'github', text: privateText },
    allowOverlap: true,
    ...fields,
  })
  return {
    id: ref.project,
    workers: [
      { id: 'old', archived: true },
      { id: 'new', name: 'old' },
    ],
    missions: [{ id: ref.mission, steps, goal: privateText, turnLimit: 99, digest: 'old-digest' }],
    tasks: [
      task(build, { review: true }),
      task(docs),
      task(verify, { deps: [docs.task, build.task], codeDeps: [build.task] }),
      { id: 'child', parent: build.task, title: privateText, deps: [] },
    ],
    issues: [
      { task: build.task, acceptance: { at: 10 }, permissions: { network: true }, title: privateText },
    ],
    messages: [{ task: build.task, text: privateText }],
  }
}

test('only the current internal graph and fresh review requirements survive in submitted order', () => {
  const p = project()
  const blank = { title: '', expected: '', files: '', context: '', worker: '' }
  for (const source of [
    {},
    { source: { github: { repo: 'old/linked' }, stepId: 'build' } },
    { proposal: { task: 'lead', id: 'original' }, proposalEdited: true },
  ]) {
    const selected = { ...p.missions[0], ...source }
    const snapshot = {
      ...p,
      missions: [{ id: 'other', goal: selected.goal, steps: [{ id: 'build', task: 'different' }] }, selected],
    }
    const before = structuredClone(snapshot)
    const preview = reuseStageLayout(snapshot, ref)
    assert.deepEqual(preview, {
      ok: true,
      workflow: {
        goal: '',
        steps: [
          { ...blank, id: 'stage-1', deps: ['stage-3', 'stage-2'], codeDeps: ['stage-2'], review: false },
          { ...blank, id: 'stage-2', deps: [], codeDeps: [], review: true },
          { ...blank, id: 'stage-3', deps: [], codeDeps: [], review: false },
        ],
      },
    })
    preview.workflow.steps[0].deps.length = 0
    assert.deepEqual(snapshot, before)
  }
  p.defaultReview = true
  assert.ok(reuseStageLayout(p, ref).workflow.steps.every((step) => step.review))
})

test('preview is deterministic and only explicit instantiation allocates fresh replay and stage IDs', () => {
  const p = project()
  const { workflow } = reuseStageLayout(p, ref)
  assert.deepEqual(reuseStageLayout(p, ref).workflow, workflow)
  const first = instantiate(workflow)
  const second = instantiate(workflow)
  const ids = (plan) => [plan.missionId, ...plan.steps.map((s) => s.id)]
  assert.equal(new Set([...ids(first), ...ids(second)]).size, 8)
  assert.ok(ids(first).every((id) => id !== ref.mission && !p.missions[0].steps.some((s) => s.id === id)))
  const [verify, build, docs] = first.steps
  assert.deepEqual(verify.deps, [docs.id, build.id])
  assert.deepEqual(verify.codeDeps, [build.id])
  assert.deepEqual(readPlan(JSON.stringify(first)), first)
  assert.ok(problem(first, p.workers))
  first.goal = 'New goal'
  verify.title = 'Verify totals'
  assert.equal(problem(first, p.workers).step, verify)
  assert.match(problem(first, p.workers).message, /active owner/i)
  // A later edit to a live edge must invalidate a previous layout preview.
  p.tasks[2].deps = ['task:build']
  assert.notDeepEqual(reuseStageLayout(p, ref).workflow, workflow)
})

function blocked(p, selection = ref) {
  const result = reuseStageLayout(p, selection)
  assert.equal(result.ok, false)
  assert.ok(result.reason)
  assert.equal('workflow' in result, false)
}

test('ambiguous records never borrow assignments across runs or projects', () => {
  blocked(project(), { ...ref, project: 'beta' })
  blocked(project(), { ...ref, mission: 'missing' })
  for (const change of [
    (p, m) => p.missions.push(m),
    (p, m) => p.missions.push({ id: 'other', steps: [m.steps[0]] }),
    (p, m) => (m.steps[1].id = m.steps[0].id),
    (p, m) => (m.steps[1].task = m.steps[0].task),
    (p, m) => (m.steps[0] = null),
    (p, m) => (m.steps = []),
    (p) => p.tasks.shift(),
    (p) => p.tasks.push({ ...p.tasks[0] }),
    (p) => delete p.tasks[0].mission,
    (p) => (p.tasks[0].step = 'verify'),
    (p) => (p.tasks[0].mission = 'other'),
    (p) => (p.tasks[0].parent = 'delegator'),
  ]) {
    const p = project()
    change(p, p.missions[0])
    blocked(p)
  }
})

test('unsupported gates, cancelled inputs and bad edges fail closed instead of weakening the layout', () => {
  for (const fields of [
    { requireCheck: true },
    { decisionRefs: [{ id: 'policy', revision: 4 }] },
    { review: 'yes' },
    { status: 'cancelled' },
    { deps: ['outside'] },
    { deps: ['child'] },
    { deps: null },
    { deps: ['task:verify'] },
    { deps: ['task:docs', 'task:docs'] },
    { deps: ['task:build'] },
    { codeDeps: ['task:docs'] },
    { deps: ['task:docs'], codeDeps: ['task:docs', 'task:docs'] },
  ]) {
    const p = project()
    Object.assign(p.tasks[0], fields)
    blocked(p)
  }
  blocked({ ...project(), demo: true })
})

test('a full 50-stage join is preserved and an oversized run is never truncated', () => {
  const rows = Array.from({ length: 51 }, (_, i) => stage('x' + i))
  const make = (size) => {
    const steps = rows.slice(0, size)
    const inputs = steps.slice(1).map((s) => s.task)
    return {
      id: ref.project,
      missions: [{ id: ref.mission, steps }],
      tasks: steps.map(({ task, id }, i) => ({
        id: task,
        mission: ref.mission,
        step: id,
        deps: i ? [] : inputs,
        codeDeps: i ? [] : inputs,
      })),
    }
  }
  const { workflow } = reuseStageLayout(make(50), ref)
  assert.equal(workflow.steps.length, 50)
  const [join, ...roots] = workflow.steps
  assert.deepEqual(
    join.codeDeps,
    roots.map((s) => s.id),
  )
  assert.deepEqual(join.deps, join.codeDeps)
  blocked(make(51))
})

test('accepted process uses only sanitized graph, editable new goals and fresh requirements', () => {
  const p = project()
  const [builder, , verify] = p.tasks
  const attempt = builder.attempts[0]
  Object.assign(attempt, {
    id: 'old-attempt',
    worker: 'old',
    status: 'completed',
    accountId: 'old-account',
    turn: 'old-turn',
  })
  Object.assign(p.issues[0], {
    kind: 'review',
    worker: 'old',
    closed: 'Accept result',
    turn: attempt.turn,
    acceptance: { at: 100, attempt: attempt.id, finalCheck: 'old-check' },
  })
  p.missions[0].decisionRefs = [{ id: 'old-note', revision: 6 }]
  verify.requireCheck = true
  assert.equal(reuseStageLayout(p, ref).ok, false)
  const shape = acceptedLayout(p, ref)
  assert.deepEqual(shape, {
    decisions: true,
    stages: [
      { deps: ['stage-3', 'stage-2'], codeDeps: ['stage-2'], check: true, review: true, title: '' },
      { deps: [], codeDeps: [], check: true, review: true, title: '' },
      { deps: [], codeDeps: [], check: false, review: false, title: '' },
    ],
  })
  const saved = { id: crypto.randomUUID(), name: 'Test and fix', ...shape }
  saved.stages[0].title = 'Reproduce and verify'
  assert.deepEqual(readProcesses(JSON.stringify([saved])), [saved])
  for (const changed of [
    { ...saved, accountId: 'no' },
    { ...saved, name: 'token = "private-example"' },
    { ...saved, stages: [{ ...saved.stages[0], worker: 'old' }, ...saved.stages.slice(1)] },
    { ...saved, stages: [{ ...saved.stages[1], review: false }] },
    { ...saved, stages: [{ ...saved.stages[1], deps: ['stage-1'] }] },
  ])
    assert.equal(readProcesses(JSON.stringify([changed])), undefined)
  const draft = startProcess(saved)
  assert.equal(draft.steps[0].title, 'Reproduce and verify')
  assert.ok(draft.steps.every((s) => !s.worker && !s.files && !s.expected && !s.context))
  assert.doesNotMatch(JSON.stringify(draft), /private|old|approval|decision|turnLimit|source|account/i)
  assert.notEqual(startProcess(saved).steps[0].id, draft.steps[0].id)
  assert.match(processProblem(saved, draft), /turn limit/)
  draft.turnLimit = 6
  assert.match(processProblem(saved, draft), /decisions/)
  draft.decisionRefs = [{ id: 'new', revision: 1 }]
  assert.match(processProblem(saved, draft), /success criteria/)
  draft.steps[0].expected = draft.steps[1].expected = 'Run checks'
  assert.equal(processProblem(saved, draft), undefined)
  draft.steps[0].review = false
  assert.match(processProblem(saved, draft), /required stage or review/)
  verify.status = 'waiting'
  assert.equal(acceptedLayout(p, ref), undefined)
  verify.status = 'completed'
  p.issues[0].acceptance.attempt = 'other'
  assert.equal(acceptedLayout(p, ref), undefined)
  p.issues[0].acceptance.attempt = attempt.id
  p.tasks[0].deps = ['external']
  assert.equal(acceptedLayout(p, ref), undefined)
})
