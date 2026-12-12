import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { assignmentVersion } from '../server/assignment-version.mjs'
import { tools } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'

const text = 'The payment fixture uses a sandbox.'
const suggestedGuidance = 'PRIVATE_RULE_842: Always use the sandbox for payment tests.'
const suggestion = { text, suggestedGuidance }
const isolated = (value) => assert.doesNotMatch(JSON.stringify(value), /PRIVATE_RULE_842|suggestedGuidance/)

async function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Sandbox', '/fixture', 'main')
  project.workers = ['Writer', 'Reader'].map((name) => ({ id: name, name, codex: name, chat: [] }))
  db.save(project)
  const starts = []
  const replies = new Map()
  let client, c
  function boot() {
    client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.answer = (key, result) => replies.set(key, result)
    client.rpc = async (method, params) => {
      if (method !== 'turn/start') return {}
      starts.push(params)
      return { turn: { id: id() } }
    }
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
    c.bind = async () => {}
    client.emit('ready')
  }
  boot()
  const view = () => c.snapshot().projects[0]
  const act = async (type, data) => {
    await c.action({ type, project: project.id, key: id(), ...data })
    await flush()
  }
  await act('launchMission', {
    missionId: 'release',
    goal: 'Test payments',
    steps: [{ id: 'audit', worker: 'Writer', title: 'Check fixtures', deps: [] }],
  })
  async function call(threadId, tool, args, callId = id()) {
    const request = id()
    const turnId = view().workers.find((w) => w.id === threadId).run.turn
    client.emit('request', {
      id: request,
      method: 'item/tool/call',
      params: { threadId, turnId, callId, tool, arguments: args },
    })
    await flush()
    const result = replies.get(request)
    isolated(result)
    return result
  }
  async function restart(beforeBoot) {
    client.online = false
    client.emit('offline', 'Disconnected')
    beforeBoot?.()
    boot()
    await act('resume', { id: view().tasks[0].id })
  }
  return {
    db,
    starts,
    act,
    view,
    restart,
    save: (args) => call('Writer', 'relay_note', args, 'finding'),
    async read(tool, args) {
      const result = await call('Reader', tool, args)
      assert.ok(result.success)
      return JSON.parse(result.contentItems[0].text)
    },
  }
}

test('one finding carries the private suggestion through retries and restart without requesting a decision', async (t) => {
  const f = await fixture(t)
  const first = await f.save(suggestion)
  assert.ok(first.success)
  assert.deepEqual(await f.save({ suggestedGuidance, text }), first)
  assert.equal(f.starts.length, 1)
  assert.deepEqual(f.view().issues, [])
  const [note] = f.view().notes
  assert.equal(note.worker, 'Writer')
  assert.equal(note.suggestedGuidance, suggestedGuidance)
  assert.equal(note.decision, undefined)
  assert.deepEqual(JSON.parse(first.contentItems[0].text), { id: note.id })
  await f.restart()
  assert.deepEqual(await f.save(suggestion), first)
  for (const args of [
    { text },
    { ...suggestion, suggestedGuidance: 'Different' },
    { ...suggestion, text: 'Other' },
  ])
    assert.equal((await f.save(args)).success, false)
  const { notes, ...rest } = f.db.load()[0]
  assert.deepEqual(notes, [note])
  assert.equal(rest.workers[0].chat.find((row) => row.id === note.source).text, text)
  isolated([rest, f.starts, f.db.history(rest)])
})

test('teammates can find the evidence while guidance stays out of prompts, tools and mission exports', async (t) => {
  const f = await fixture(t)
  assert.ok((await f.save(suggestion)).success)
  await f.act('task', { worker: 'Reader', title: 'Review the test' })
  assert.equal(f.starts.length, 2)
  isolated(f.starts)
  const [note] = f.view().notes
  const team = await f.read('relay_team', {})
  assert.equal(team.findings[0].text, text)
  assert.deepEqual(team.brief.decisions, [])
  assert.deepEqual((await f.read('relay_lookup', { query: 'PRIVATE_RULE_842' })).matches, [])
  assert.equal((await f.read('relay_lookup', { query: 'sandbox' })).matches[0].id, note.id)
  assert.equal((await f.read('relay_lookup', { id: note.id, revision: 1 })).entry.text, text)
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL('../src/missions/buildMissionReport.ts', import.meta.url))],
    bundle: true,
    format: 'esm',
    write: false,
  })
  const { buildMissionReport, reportMarkdown } = await import(
    'data:text/javascript,' + encodeURIComponent(outputFiles[0].text)
  )
  const report = buildMissionReport(f.view(), 'release')
  assert.equal(report.stages.length, 1)
  isolated([report, reportMarkdown(report, { names: true })])
})

test('invalid guidance cannot save even a partial finding or consume a tool call ID', async (t) => {
  const schema = tools.find((tool) => tool.name === 'relay_note').inputSchema
  assert.deepEqual(schema.required, ['text'])
  assert.equal(schema.properties.suggestedGuidance.type, 'string')
  // The CLI can omit numeric bounds from the tool schema on the wire.
  assert.match(schema.properties.suggestedGuidance.description, /2000/)
  const f = await fixture(t)
  for (const value of ['', '   ', false, null, 1, {}, ['rule'], 'a\0b', '\ud800', 'x'.repeat(2001)])
    assert.equal((await f.save({ text, suggestedGuidance: value })).success, false)
  for (const args of [
    { ...suggestion, text: '' },
    { ...suggestion, decision: true },
    { ...suggestion, worker: 'Reader' },
  ])
    assert.equal((await f.save(args)).success, false)
  assert.deepEqual(f.view().notes, [])
  assert.ok((await f.save({ text, suggestedGuidance: 'x'.repeat(2000) })).success)
  assert.equal(f.view().notes.length, 1)
})

test('failed storage leaves no proposal, source or receipt and the same call can retry', async (t) => {
  const f = await fixture(t)
  const before = f.db.load()[0]
  f.db.db.exec(
    "CREATE TEMP TRIGGER abort_note BEFORE INSERT ON history BEGIN SELECT RAISE(ABORT, 'unavailable'); END",
  )
  assert.equal((await f.save(suggestion)).success, false)
  f.db.db.exec('DROP TRIGGER abort_note')
  assert.deepEqual(f.view().notes, [])
  assert.deepEqual(f.db.load()[0], before)
  assert.ok((await f.save(suggestion)).success)
  const saved = f.db.load()[0]
  assert.equal(saved.notes.length, 1)
  assert.equal(saved.notes[0].suggestedGuidance, suggestedGuidance)
  assert.equal(saved.workers[0].chat.filter((row) => row.text === text).length, 1)
})

test('an older receipt that ignored the proposed rule cannot confirm that rule after upgrade', async (t) => {
  const f = await fixture(t)
  assert.ok((await f.save({ text })).success)
  await f.restart(() => {
    // Prior versions hashed all fields even though they stored only text.
    const [p] = f.db.load()
    const scope = ['task', assignmentVersion(p.tasks[0])]
    const fields = [
      ['suggestedGuidance', suggestedGuidance],
      ['text', text],
    ]
    p.calls['tool:Writer:finding'].signature = createHash('sha256')
      .update(JSON.stringify(['Writer', 'relay_note', scope, fields]))
      .digest('hex')
    f.db.save(p)
  })
  assert.equal((await f.save(suggestion)).success, false)
  assert.equal(f.view().notes.length, 1)
  assert.equal(f.view().notes[0].suggestedGuidance, undefined)
})
