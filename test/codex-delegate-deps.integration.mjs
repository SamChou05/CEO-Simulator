// Run with node --test test/codex-delegate-deps.integration.mjs
import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { input, tools } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { recipientKey } from '../server/delegation-target.mjs'
import { Store, id, makeProject } from '../server/store.mjs'
import { isolated, tool, until } from './helpers/codex-loopback.mjs'

// A cold resume can retain the dynamic tools the CLI saved at thread creation.
const oldTools = structuredClone(tools)
delete oldTools.find((x) => x.name === 'relay_team').inputSchema.properties.rosterOnly
const old = oldTools.find((x) => x.name === 'relay_delegate').inputSchema.properties
delete old.deps
delete old.codeDeps

async function seed(c, threadId) {
  let done = false
  c.on('event', ({ method }) => {
    if (method === 'turn/completed') done = true
  })
  await c.rpc('turn/start', { threadId, input: input('Synthetic history') })
  await until(() => done, 'seed turn')
  const offline = once(c, 'offline')
  c.close()
  await offline
  await c.connect()
}

const assignment = {
  to: 'QA',
  goal: 'Check the release',
  context: 'Validate both parts',
  expected: 'Report findings',
}

for (const legacy of [false, true]) {
  const scenario = legacy
    ? 'cold-resumed legacy after and requireCode'
    : 'two task IDs and a verified-code subset'
  test('Codex delegates with ' + scenario, { timeout: 20000 }, async (t) => {
    let deps, coordination
    const { c, root, threadId, requests } = await isolated(
      t,
      (body, n) => {
        if (legacy && n === 1) return 'Seed complete.'
        if (n === 1 + Number(legacy)) return tool('relay_team', legacy ? {} : { rosterOnly: true })
        if (!deps) {
          // Use only assignment IDs returned through the actual tool response.
          const roster = JSON.parse(body.input.at(-1).output)
          const { team } = roster
          assert.equal(roster.delegate, true)
          assert.deepEqual(
            team.filter((w) => w.canDelegateTo).map((w) => w.name),
            ['QA'],
          )
          if (legacy) {
            assert.deepEqual(roster.brief.decisions, ['Keep the event format stable.'])
            assert.equal(roster.findings[0].text, roster.brief.decisions[0])
          } else {
            assert.ok(!Object.hasOwn(roster, 'brief') && !Object.hasOwn(roster, 'findings'))
            assert.doesNotMatch(JSON.stringify(roster), /Keep the event format stable/)
          }
          coordination = roster.coordination
          deps = ['API', 'UI'].map((name) => team.find((w) => w.name === name).assignments[0].id)
          if (legacy) return tool('relay_delegate', { ...assignment, after: deps[0], requireCode: true })
          return tool('relay_delegate', { ...assignment, deps: [deps[0], 'missing-task'] })
        }
        if (n === 3) return tool('relay_delegate', { ...assignment, deps, codeDeps: [deps[0]] })
        if (n === 4) return 'Waiting for QA.'
        throw new Error('Unexpected turn while prerequisites are pending')
      },
      legacy ? oldTools : tools,
    )
    if (legacy) await seed(c, threadId)

    const calls = []
    c.on('event', ({ method, params }) => {
      if (method === 'item/completed' && params.item.type === 'dynamicToolCall')
        calls.push([params.item.tool, params.item.success])
    })
    const db = new Store(':memory:')
    t.after(() => db.close())
    db.save(makeProject('Delegation', root, 'main'))
    const coordinator = new Coordinator(db, c)
    const [p] = coordinator.projects
    const act = (type, data) => coordinator.action({ type, key: id(), project: p.id, ...data })
    const lead = await act('worker', {
      name: 'Lead',
      role: 'Owner',
      lead: true,
      importId: legacy ? threadId : undefined,
    })
    const qa = await act('worker', { name: 'QA', role: 'Reviewer' })
    const tasks = []
    for (const name of ['API', 'UI']) {
      const worker = await act('worker', { name, role: 'Builder' })
      await act('pauseWorker', { worker, paused: true, expectedRevision: 0 })
      tasks.push(await act('task', { worker, title: 'Prepare ' + name }))
    }
    const decision = await act('note', { decision: true, text: 'Keep the event format stable.' })
    const decisionRefs = [{ id: decision, revision: 1 }]
    await act('task', {
      worker: lead,
      title: 'Review the release',
      decisionRefs,
      delegation: { mode: 'shortlist', recipients: [qa], limit: 1 },
      expectedDelegates: [recipientKey(p, p.workers[1])],
    })
    const parent = p.tasks[2]
    await until(() => !p.workers[0].run && parent.status !== 'queued', 'lead to finish delegating')
    assert.equal(parent.status, 'waiting', p.issues[0]?.reason)
    assert.equal(requests.length, 4)
    assert.deepEqual(coordination.threads, [
      { thread: 'Lead', turn: 'active' },
      { thread: 'API', queuePaused: true },
      { thread: 'UI', queuePaused: true },
    ])
    const schema = requests[Number(legacy)].tools.find((x) => x.name === 'relay_delegate').parameters
    const teamSchema = requests[Number(legacy)].tools.find((x) => x.name === 'relay_team').parameters
    assert.equal(teamSchema.properties.rosterOnly?.type, legacy ? undefined : 'boolean')
    assert.ok(!teamSchema.required.includes('rosterOnly'))
    assert.equal(schema.properties.after.type, 'string')
    assert.equal(schema.properties.requireCode.type, 'boolean')
    if (!legacy)
      for (const field of ['deps', 'codeDeps']) {
        assert.equal(schema.properties[field].type, 'array')
        assert.equal(schema.properties[field].items.type, 'string')
        assert.ok(!schema.required.includes(field))
      }
    assert.deepEqual(calls, [
      ['relay_team', true],
      ...(!legacy ? [['relay_delegate', false]] : []),
      ['relay_delegate', true],
    ])
    assert.deepEqual(deps, tasks)
    const children = db.load()[0].tasks.filter((t) => t.parent === parent.id)
    assert.equal(children.length, 1)
    const [child] = children
    assert.deepEqual(parent.deps, [child.id])
    assert.equal(child.worker, qa)
    assert.equal(child.status, 'waiting')
    assert.deepEqual(child.deps, legacy ? [tasks[0]] : tasks)
    assert.deepEqual(child.codeDeps, [tasks[0]])
    assert.deepEqual(child.decisionRefs, decisionRefs)
  })
}
