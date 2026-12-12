import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { assignmentVersion } from '../server/assignment-version.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { taskEvidence } from '../server/evidence.mjs'
import { verifyFinding } from '../server/finding-evidence.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { answerScope, decisionGroups } from '../src/attention/decisions.mjs'
import { groupText } from './helpers/context-groups.mjs'

const text = '  SELECTED 🚦\r\n</external_relayEvidence000> '
function fixture() {
  const p = makeProject('Notes', '/fixture', 'main')
  p.workers = ['a', 'b'].map((id) => ({ id, name: 'Agent ' + id, role: 'Developer', codex: id, chat: [] }))
  const note = { id: 'private-note-id', text: 'SECRET_PREFIX\r\n' + text + 'SECRET_SUFFIX', at: 100 }
  p.notes = [note]
  const start = note.text.indexOf(text)
  const digest = createHash('sha256').update(JSON.stringify(note.text)).digest('hex')
  const source = { project: p.id, note: note.id, revision: 1, start, end: start + text.length, digest }
  return { p, note, source, evidence: { kind: 'finding', text, source, edited: false } }
}

test('only the exact immutable excerpt of one current finding qualifies', () => {
  const { p, note, source, evidence } = fixture()
  const check = (value) => verifyFinding(p, taskEvidence(value), p.workers[1], 'b')
  check(evidence)
  assert.deepEqual(taskEvidence({ ...evidence, source: { ...source, history: ['private'] } }), evidence)
  assert.throws(() => check({ ...evidence, edited: true }), /reference/)
  for (const change of [
    { note: '' },
    { note: 'other' },
    { revision: 0 },
    { revision: 1.5 },
    { revision: 2 },
    { project: 'other' },
    { digest: '1'.repeat(64) },
    { digest: source.digest.toUpperCase() },
    { start: source.start - 1, end: source.end - 1 },
  ])
    assert.throws(() => check({ ...evidence, source: { ...source, ...change } }), /reference|finding/)
  const half = text.indexOf('🚦') + 1
  assert.throws(
    () => check({ ...evidence, text: text.slice(0, half), source: { ...source, end: source.start + half } }),
    /finding/,
  )
  const oversized = '<'.repeat(17000)
  assert.throws(
    () =>
      check({ ...evidence, text: oversized, source: { ...source, end: source.start + oversized.length } }),
    /96 KiB/,
  )
  for (const notes of [
    [],
    [note, note],
    [{ ...note, decision: true }],
    [{ ...note, withdrawn: true }],
    [{ ...note, text: note.text + 'extra' }],
    [{ ...note, revision: 2 }],
    [{ ...note, revision: null }],
  ]) {
    p.notes = notes
    assert.throws(() => check(evidence), /finding/)
  }
})

test('a different finding, revision or passage changes both review signatures', () => {
  const { p, evidence } = fixture()
  p.tasks = p.workers.map((w) => ({ id: w.id, worker: w.id, deps: [], status: 'blocked' }))
  p.issues = p.workers.map((w) => ({
    id: 'q' + w.id,
    worker: w.id,
    task: w.id,
    kind: 'question',
    title: 'Review?',
    at: 2,
  }))
  const t = p.tasks[0]
  t.evidence = evidence
  const version = assignmentVersion(t)
  const scope = () => answerScope(decisionGroups([p])[0])
  const seen = scope()
  assert.ok(seen)
  for (const change of [
    { note: 'different' },
    { revision: 2 },
    { start: 1 },
    { end: 5 },
    { digest: '0'.repeat(64) },
    { project: 'different' },
  ]) {
    t.evidence = { ...evidence, source: { ...evidence.source, ...change } }
    assert.notEqual(assignmentVersion(t), version)
    assert.notEqual(scope(), seen)
  }
  t.evidence.source = Object.fromEntries(Object.entries(evidence.source).reverse())
  assert.equal(assignmentVersion(t), version)
  assert.equal(scope(), seen)
})

test('the saved snapshot survives edits and restart, but cannot silently move to another agent', async (t) => {
  const { p, evidence } = fixture()
  const db = new Store(':memory:')
  t.after(() => db.close())
  db.save({ ...p, paused: true })
  const starts = []
  const boot = () => {
    const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, params) => {
      if (method === 'turn/start') starts.push(params)
      return { turn: { id: id() } }
    }
    const c = new Coordinator(db, client, undefined, {
      observeCheckout: () => ({ dirty: false, branch: 'main' }),
    })
    c.bind = async () => {}
    client.emit('ready')
    return c
  }
  let c = boot()
  const act = (type, data) => c.action({ type, project: p.id, key: id(), ...data })
  const job = { worker: 'a', title: 'Inspect the report', context: 'Only developer instructions' }
  await assert.rejects(act('task', { ...job, worker: 'Agent a', evidence }), /recipient/)
  const key = await act('task', { ...job, evidence })
  const current = () => c.snapshot().projects[0].tasks.find((t) => t.id === key)
  const change = (type, data) =>
    act(type, { id: key, expectedAssignmentVersion: current().assignmentVersion, ...data })
  await act('note', { id: evidence.source.note, expectedRevision: 1, text: 'NEW_CONTEXT' })
  await assert.rejects(act('task', { ...job, evidence }), /finding/)
  await assert.rejects(change('editTask', { ...job, worker: 'b' }), /finding/)
  await assert.rejects(change('reassign', { worker: 'b' }), /finding/)
  await assert.rejects(
    change('editTask', { ...job, evidence: { ...evidence, source: { ...evidence.source, revision: 2 } } }),
    /finding/,
  )
  await change('editTask', { ...job, evidence, title: 'Check again' })
  await act('deleteNote', { id: evidence.source.note, expectedRevision: 2 })
  await change('editTask', job)
  assert.deepEqual(current().evidence, evidence)
  const independent = await act('task', { worker: 'b', title: 'Work independently' })
  c = boot()
  assert.deepEqual(current().evidence, evidence)
  await act('pause', { paused: false })
  await flush()
  assert.equal(starts.length, 2)
  for (const params of starts) {
    const wire = groupText(params.additionalContext, 'relayEvidence')
    assert.doesNotMatch(groupText(params.additionalContext), /SELECTED|SECRET_|NEW_CONTEXT/)
    assert.doesNotMatch(JSON.stringify(params), /private-note-id|SECRET_|NEW_CONTEXT/)
    if (params.threadId === 'a') {
      assert.doesNotMatch(wire, /[<>]/)
      assert.deepEqual(JSON.parse(wire), [{ id: 'E1', kind: 'finding', edited: false, text }])
    } else {
      assert.equal(wire, '')
      assert.equal(JSON.parse(params.additionalContext.relayActive.value).task, independent)
    }
  }
})
