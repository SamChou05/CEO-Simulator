import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { parseWorkflow, serializeWorkflow } from '../src/missions/workflowJson.mjs'

const { outputFiles } = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('../src/missions', import.meta.url)),
    contents: `
      export { instantiate, readPlan, readTemplates } from './plan'
      export { standalonePlan } from './ReuseLayout'
      export { reuseStageLayout } from './reuseStages'
      export { readScheduledPlan, scheduledPlan } from './scheduledDraft'
      export { resolveScheduleSource } from './scheduleSource'
      export { buildMissionReport, reportMarkdown, sameReport } from './buildMissionReport'
    `,
  },
  bundle: true,
  format: 'esm',
  write: false,
  jsx: 'automatic',
  loader: { '.css': 'empty' },
  define: { 'process.env.NODE_ENV': '"production"' },
})
const m = await import('data:text/javascript,' + encodeURIComponent(outputFiles[0].text))
const decisionRefs = [{ id: 'private-id', revision: 4 }]
const step = {
  id: 'build',
  title: 'Build',
  worker: 'agent',
  context: '',
  expected: '',
  files: '',
  deps: [],
  codeDeps: [],
  review: true,
}
const plain = { missionId: 'new', goal: 'Release', steps: [step], turnLimit: 3 }
const pinned = { ...plain, decisionRefs }
const id = '11111111-2222-4333-8444-555555555555'

test('only manual drafts restore exact reviewed versions without changing launch identity', () => {
  const read = (plan) => m.readPlan(JSON.stringify(plan), true)
  assert.deepEqual(read(pinned), pinned)
  assert.deepEqual(read({ ...plain, decisionRefs: [] }), plain)
  assert.deepEqual(m.readPlan(JSON.stringify(plain)), plain)
  assert.equal(m.readPlan(JSON.stringify(pinned)), undefined)
  assert.equal(read({ ...pinned, source: { stepId: step.id } }), undefined)
  assert.equal(read({ ...plain, steps: [{ ...step, decisionRefs }] }), undefined)
  for (const refs of [
    null,
    {},
    [null],
    [{ id: '   ', revision: 1 }],
    [...decisionRefs, ...decisionRefs],
    [{ ...decisionRefs[0], text: 'private' }],
    ...[undefined, -1, 0, 1.5, '1', 2 ** 53].map((revision) => [{ id: 'a', revision }]),
  ]) {
    assert.equal(read({ ...plain, decisionRefs: refs }), undefined)
  }
})

test('workflow JSON, templates and scheduled reviews cannot erase or smuggle pins', async () => {
  const portable = JSON.parse(serializeWorkflow(plain, []))
  assert.equal(parseWorkflow(JSON.stringify(portable)).workflow.goal, plain.goal)
  for (const inject of [
    (x) => ({ ...x, decisionRefs }),
    (x) => ({ ...x, steps: [{ ...x.steps[0], decisionRefs }] }),
  ]) {
    const draft = inject(plain)
    assert.throws(() => serializeWorkflow(draft, []), /decision/i)
    assert.throws(() => parseWorkflow(JSON.stringify(inject(portable))), /decisionRefs/)
    assert.throws(() => m.instantiate(draft), /decision/i)
    assert.throws(() => m.standalonePlan(draft), /decision/i)
    const template = { ...draft, id, name: 'Release' }
    const raw = JSON.stringify([template])
    assert.deepEqual(m.readTemplates(raw), [])
    assert.equal((await m.resolveScheduleSource('project', raw, id)).status, 'invalid')
    assert.throws(() => m.scheduledPlan(template), /decision/i)
    assert.equal(m.readScheduledPlan(JSON.stringify({ ...draft, missionId: 'scheduled_' + id })), undefined)
  }
})

test('removing individual task requirements cannot erase launch history or expose it in a reusable layout', () => {
  const run = { id: 'run', steps: [{ id: 'stage', task: 'task' }] }
  const project = {
    id: 'project',
    missions: [run],
    workers: [],
    issues: [],
    messages: [],
    tasks: [{ id: 'task', mission: run.id, step: 'stage', deps: [], status: 'completed', decisionRefs: [] }],
    notes: [{ id: 'private-id', decision: true, revision: 4, text: 'Private note' }],
  }
  const ref = { project: project.id, mission: run.id }
  const before = m.buildMissionReport(project, run.id)
  assert.equal(m.reuseStageLayout(project, ref).ok, true)
  run.decisionRefs = decisionRefs
  const layout = m.reuseStageLayout(project, ref)
  assert.equal(layout.ok, false)
  assert.match(layout.reason, /required decisions/)
  const report = m.buildMissionReport(project, run.id)
  assert.equal(m.sameReport(before, report), false)
  const markdown = m.reportMarkdown(report)
  assert.match(markdown, /1 decision required on every stage at launch/)
  assert.doesNotMatch(markdown, /private|v4/i)
})
