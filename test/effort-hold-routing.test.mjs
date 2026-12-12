import assert from 'node:assert/strict'
import test from 'node:test'
import { makeProject } from '../server/store.mjs'
import { presentProject } from '../server/workspace-tools.mjs'
import { workGate } from '../src/attention/workGate.mjs'
import { missionStalls } from '../src/missions/ProgressStalls.mjs'
import { decisionRows } from '../src/overview/summary.mjs'

for (const peer of [true, false]) {
  test(`one effort hold on a ${peer ? 'peer question' : 'queued task'} reaches both mission stages and clears on catalog refresh`, () => {
    const project = makeProject('Release', '/fixture', 'main')
    project.effortPolicy = 'high'
    project.model = 'shared'
    project.workers.push(
      { id: 'writer', name: 'Ari', role: 'Writer', chat: [] },
      { id: 'reviewer', name: 'Sky', role: 'Reviewer', chat: [], accountId: 'work' },
    )
    project.tasks.push(
      {
        id: 'draft',
        title: 'Draft notes',
        worker: peer ? 'writer' : 'reviewer',
        status: peer ? 'waiting' : 'queued',
        deps: [],
        at: 1,
      },
      { id: 'publish', title: 'Publish', worker: 'writer', status: 'waiting', deps: ['draft'], at: 2 },
    )
    project.missions = [
      {
        id: 'release',
        goal: 'Release notes',
        steps: project.tasks.map(({ id }) => ({ task: id })),
        at: 1,
      },
    ]
    if (peer)
      project.messages.push({
        id: 'check',
        from: 'writer',
        to: 'reviewer',
        task: 'draft',
        kind: 'question',
        text: 'Which version?',
        state: 'sent',
        at: 3,
      })

    function snapshot(efforts) {
      const accounts = [
        { id: 'default', models: [{ id: 'shared', efforts: ['high'] }] },
        { id: 'work', models: [{ id: 'shared', efforts }] },
      ]
      return presentProject(project, { accounts }, () => true, { limit: 0, occupied: 0 })
    }

    const p = snapshot(['low'])
    assert.equal(p.issues.length, 1)
    const [issue] = p.issues
    assert.equal(issue.kind, 'effort')
    assert.equal(issue.worker, 'reviewer')
    assert.equal(issue.message, peer ? 'check' : undefined)
    assert.equal(issue.task, peer ? undefined : 'draft')
    const [draft, publish] = p.tasks
    assert.deepEqual(workGate(p, draft), { issue, task: 'draft', direct: true })
    assert.deepEqual(workGate(p, publish), { issue, task: 'draft', direct: false })

    const panel = { kind: 'issue', id: issue.id }
    const { items, affected } = missionStalls(p, p.missions[0])
    assert.equal(affected, 2)
    assert.equal(items.length, 1)
    assert.deepEqual(items[0].stages, [1, 2])
    assert.deepEqual(items[0].panel, panel)
    const { decisions, interruptions } = decisionRows([p])
    assert.deepEqual(interruptions, [])
    assert.equal(decisions.length, 1)
    assert.deepEqual(decisions[0].panel, panel)
    assert.deepEqual(decisions[0].affected, [draft])
    assert.deepEqual(decisions[0].impact, [publish])

    const ready = snapshot(['low', 'high'])
    assert.deepEqual(ready.issues, [])
    for (const task of ready.tasks) assert.equal(workGate(ready, task), undefined)
    assert.deepEqual(missionStalls(ready, ready.missions[0]).items, [])
    assert.deepEqual(decisionRows([ready]), { decisions: [], interruptions: [] })
  })
}
