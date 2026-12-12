// Optional real CLI checks: node --test test/codex-planning.integration.mjs
import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { input } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { proposalSchema } from '../server/missions/proposals.mjs'
import { Store, id, makeProject } from '../server/store.mjs'
import { activeMarker } from './helpers/context-groups.mjs'
import { isolated, tool, until } from './helpers/codex-loopback.mjs'

async function reconnect(c) {
  const stopped = once(c, 'offline')
  c.close()
  await stopped
  await c.connect()
}

// Read effective settings from the CLI when each turn starts, including a
// second planning turn that inherits the first turn's settings.
function observe(c, threadId) {
  const turns = [],
    calls = [],
    answers = []
  let policy
  c.on('event', ({ method, params }) => {
    if (params?.threadId !== threadId) return
    if (method === 'thread/settings/updated') {
      const { sandboxPolicy, approvalPolicy, approvalsReviewer } = params.threadSettings
      policy = [sandboxPolicy.type, sandboxPolicy.networkAccess, approvalPolicy, approvalsReviewer]
    }
    if (method === 'turn/started') turns.push(policy)
    if (method !== 'item/completed') return
    const { item } = params
    if (item.type === 'dynamicToolCall') calls.push([item.tool, item.success])
    if (item.type === 'agentMessage' && item.phase === 'final_answer') answers.push(item.text)
  })
  return { turns, calls, answers }
}

const planning = ['readOnly', false, 'never', 'user']
const ordinary = ['workspaceWrite', false, 'on-request', 'user']

async function project(t, { c, root }, importId) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const instance = new Coordinator(db, c)
  const p = makeProject('Planning', root, 'main')
  instance.projects.push(p)
  const act = (type, data) => instance.action({ type, key: id(), project: p.id, ...data })
  const worker = await act('worker', { name: 'Lead', role: 'Owner', lead: true, importId })
  const [lead] = p.workers
  const assign = async (title, planOnly = false) => {
    const key = await act('task', { title, worker, planOnly })
    const task = p.tasks.find((x) => x.id === key)
    await until(() => !lead.run && !['queued', 'working'].includes(task.status), title)
    return task
  }
  const draft = {
    goal: 'Review a synthetic fixture',
    steps: [
      {
        id: 'one',
        worker,
        title: 'Original suggestion',
        context: '',
        expected: 'A summary',
        files: '',
        review: false,
        deps: [],
        codeDeps: [],
      },
    ],
  }
  return { act, assign, draft, lead, p }
}

test(
  'resumed lead can inspect the team but only the reviewed edit runs with restored permissions',
  { timeout: 20000 },
  async (t) => {
    const fixture = await isolated(t, (_, n) => {
      if (n === 1) return 'Existing history.'
      if (n === 2) return tool('relay_team', {})
      if (n === 3) return tool('relay_note', { text: 'Do not save this.' })
      if (n === 4)
        return tool('relay_delegate', {
          to: 'Extra',
          role: 'Reviewer',
          goal: 'Do not start',
          context: '',
          expected: 'Nothing',
        })
      if (n === 5) return JSON.stringify(draft)
      if (n === 6) return 'Reviewed summary.'
      throw new Error('Unexpected extra request')
    })
    const { c, requests } = fixture
    const { act, assign, draft, lead, p } = await project(t, fixture)
    await act('limits', { workerLimit: 2 })
    assert.equal((await assign('Establish history')).status, 'completed')
    const original = lead.codex
    await reconnect(c)

    const { turns, calls, answers } = observe(c, original)
    const task = await assign('Suggest a plan only', true)
    assert.equal(task.status, 'blocked', p.issues[0]?.reason)
    assert.ok(task.proposal?.id, p.issues[0]?.reason)
    assert.deepEqual(task.proposal.steps, draft.steps)
    assert.equal(task.proposal.attempt, task.attempts.at(-1).id)
    assert.equal(p.issues[0].proposalId, task.proposal.id)
    assert.equal(lead.codex, original)
    assert.deepEqual(turns, [planning])
    assert.deepEqual(answers, [JSON.stringify(draft)])
    assert.equal(requests.length, 5)
    const plan = activeMarker(requests[1].input)
    assert.equal(plan.mode, 'plan')
    assert.equal(plan.lead, true)
    assert.equal(plan.delegate, false)
    assert.equal(plan.mission, null)
    for (const body of requests.slice(1)) {
      assert.equal(body.text.format.type, 'json_schema')
      assert.equal(body.text.format.strict, true)
      assert.deepEqual(body.text.format.schema, proposalSchema)
    }
    assert.deepEqual(calls, [
      ['relay_team', true],
      ['relay_note', false],
      ['relay_delegate', false],
    ])
    assert.equal(p.notes.length, 0)
    assert.equal(p.workers.length, 1)
    assert.equal(p.tasks.length, 2)
    assert.equal(p.missions?.length ?? 0, 0)

    const title = 'Summarize the reviewed fixture'
    const missionId = id()
    await act('launchMission', {
      missionId,
      proposal: { task: task.id, id: task.proposal.id },
      goal: task.proposal.goal,
      steps: [{ ...task.proposal.steps[0], title }],
    })
    const execution = p.tasks.find((x) => x.mission === missionId)
    await until(() => execution.status === 'completed' || p.issues.some((i) => !i.closed), title)
    assert.equal(execution.status, 'completed', p.issues[0]?.reason)
    assert.equal(task.proposal.mission, missionId)
    assert.equal(lead.codex, original)
    assert.equal(requests.length, 6)
    assert.equal(requests[5].input.findLast((x) => x.role === 'user').content[0].text, title)
    assert.equal(requests[5].text?.format, undefined)
    const current = activeMarker(requests[5].input)
    assert.equal(current.mode, 'assignment')
    assert.equal(current.mission, missionId)
    assert.equal(current.step, 'one')
    assert.equal(current.task, execution.id)
    assert.equal(current.delegate, true)
    assert.deepEqual(turns, [planning, ordinary])
  },
)

test(
  'imported lead can decline a draft and cannot execute a fallback command in place of a plan',
  { timeout: 20000 },
  async (t) => {
    const command = JSON.stringify({ tool: 'relay_note', arguments: { text: 'Must never be saved' } })
    const fixture = await isolated(
      t,
      (_, n) => {
        if (n === 1) return 'Original conversation.'
        if (n === 2) return JSON.stringify(draft)
        if (n === 3) return 'RELAY_' + lead.run.key + ' ' + command
        if (n === 4) return 'Ordinary work after failure.'
        throw new Error('Unexpected extra request')
      },
      [],
    )
    const { c, threadId, requests } = fixture
    // Seed a real, persisted conversation without Relay's dynamic tools.
    const done = new Promise((resolve) => {
      function completed({ method, params }) {
        if (method !== 'turn/completed' || params.threadId !== threadId) return
        c.off('event', completed)
        resolve(params.turn)
      }
      c.on('event', completed)
    })
    await c.rpc('turn/start', { threadId, input: input('Synthetic history') })
    assert.equal((await done).status, 'completed')
    const { act, assign, draft, lead, p } = await project(t, fixture, threadId)
    assert.equal(lead.imported, true)
    await reconnect(c)
    const { turns, answers } = observe(c, threadId)
    const task = await assign('Prepare a proposed plan', true)
    assert.equal(task.status, 'blocked', p.issues[0]?.reason)
    assert.ok(task.proposal?.id)
    assert.deepEqual(task.proposal.steps, draft.steps)
    assert.ok(!requests[1].tools.some((x) => x.name?.startsWith('relay_')))
    await act('declineProposal', { task: task.id, id: task.proposal.id })
    assert.equal(task.status, 'cancelled')
    assert.ok(task.proposal.declinedAt)
    assert.equal(requests.length, 2)
    const invalid = await assign('Draft another plan', true)
    assert.equal(invalid.status, 'failed')
    assert.equal(invalid.proposal, undefined)
    assert.equal(answers.at(-1), 'RELAY_' + invalid.attempts.at(-1).id + ' ' + command)
    assert.equal(requests.length, 3)
    assert.equal(lead.codex, threadId)
    assert.equal(p.tasks.length, 2)
    assert.equal(p.notes.length, 0)
    assert.equal(p.missions?.length ?? 0, 0)

    // A failed turn drops Relay's loaded flag. The CLI can still have the
    // read-only thread in memory when the next assignment binds it again.
    await act('cancel', { id: invalid.id })
    assert.equal((await assign('Independent work')).status, 'completed')
    assert.deepEqual(turns, [planning, planning, ordinary])
    assert.equal(requests[3].text?.format, undefined)
  },
)

// Inject one contradictory notification into a real, acknowledged planning
// turn. The CLI itself keeps its sandbox, and the fixture never writes a patch.
for (const [description, overrides] of [
  ['approvals re-enabled', { approvalPolicy: 'on-request' }],
  ['network access enabled', { sandboxPolicy: { type: 'readOnly', networkAccess: true } }],
  ['file change completed', null],
]) {
  test('planning must withhold a proposal after reporting ' + description, { timeout: 15000 }, async (t) => {
    let settings,
      injected = false
    const fixture = await isolated(t, async (_, n) => {
      assert.equal(n, 1)
      await until(() => settings && lead.run?.turn, 'acknowledged planning turn and settings')
      assert.equal(settings.threadSettings.approvalPolicy, 'never')
      assert.deepEqual(settings.threadSettings.sandboxPolicy, { type: 'readOnly', networkAccess: false })
      if (overrides) {
        c.emit('event', {
          method: 'thread/settings/updated',
          params: {
            ...settings,
            threadSettings: { ...settings.threadSettings, ...overrides },
          },
        })
      } else {
        c.emit('event', {
          method: 'item/completed',
          params: {
            threadId: lead.codex,
            turnId: lead.run.turn,
            item: {
              id: id(),
              type: 'fileChange',
              status: 'completed',
              changes: [{ path: fixture.root + '/example.txt', kind: { type: 'add' }, diff: '+fixture' }],
            },
          },
        })
      }
      injected = true
      return JSON.stringify(draft)
    })
    const { c } = fixture
    const { assign, draft, lead, p } = await project(t, fixture)
    c.on('event', ({ method, params }) => {
      if (method === 'thread/settings/updated' && params.threadId === lead.codex) settings = params
    })
    const task = await assign('Propose a plan only', true)
    assert.ok(injected, 'The fixture must exercise an active planning turn')
    assert.ok(!task.proposal, 'Contradictory planning events must prevent a launchable draft')
    assert.ok(!p.issues.some((i) => !i.closed && i.task === task.id && i.proposalId))
  })
}

test(
  'a suggested specialist stays out of the team and runs only the approved stage after explicit launch',
  { timeout: 20000 },
  async (t) => {
    const fixture = await isolated(t, (_, n) => {
      if (n === 1) return JSON.stringify(draft)
      if (n === 2) return 'Keyboard navigation verified.'
      throw new Error('Unexpected specialist turn')
    })
    const { act, assign, draft, lead, p } = await project(t, fixture)
    const { requests } = fixture
    draft.specialist = {
      stage: 'one',
      name: 'Lina',
      role: 'Accessibility specialist',
      instructions: 'Suggested instruction, not approved.',
      reason: 'An independent keyboard audit is needed.',
    }
    const task = await assign('Plan a keyboard audit', true)
    assert.equal(task.status, 'blocked', p.issues[0]?.reason)
    const original = task.proposal
    assert.deepEqual(original.specialist, draft.specialist)
    assert.equal(requests.length, 1)
    assert.deepEqual(requests[0].text.format.schema, proposalSchema)
    assert.equal(activeMarker(requests[0].input).mode, 'plan')
    assert.equal(p.workers.length, 1)
    assert.equal(p.tasks.length, 1)

    const review = {
      name: 'Lin',
      role: draft.specialist.role,
      instructions: 'Report the tab order.',
      specialistFor: { task: task.id, proposal: original.id, stage: 'one' },
    }
    const approved = await act('worker', review)
    assert.equal(await act('worker', review), approved)
    assert.equal(p.workers.length, 2)
    assert.equal(p.tasks.length, 1)
    assert.equal(original.steps[0].worker, lead.id)
    const specialist = p.workers.find((w) => w.id === approved)
    assert.ok(lead.lead && !specialist.lead)
    assert.ok(!specialist.codex)
    assert.equal(requests.length, 1)
    const missionId = id()
    const title = 'Audit keyboard navigation'
    await act('launchMission', {
      missionId,
      proposal: { task: task.id, id: original.id },
      goal: original.goal,
      steps: [{ ...original.steps[0], title, worker: approved }],
    })
    const stage = p.tasks.find((row) => row.mission === missionId)
    await until(() => stage.status === 'completed' || p.issues.some((i) => !i.closed), title)
    assert.equal(stage.status, 'completed', p.issues.find((i) => !i.closed)?.reason)
    assert.equal(stage.worker, approved)
    assert.equal(stage.attempts.length, 1)
    assert.notEqual(specialist.codex, lead.codex)
    assert.equal(requests.length, 2)
    const { input } = requests[1]
    assert.equal(activeMarker(input).task, stage.id)
    assert.equal(input.findLast((x) => x.role === 'user').content[0].text, title)
    assert.match(JSON.stringify(input), /Report the tab order/)
    assert.doesNotMatch(JSON.stringify(input), /Suggested instruction, not approved/)
  },
)
