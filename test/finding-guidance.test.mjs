import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { guidanceRef, previewGuidance } from '../server/finding-guidance.mjs'
import { brief, briefReceipt } from '../server/project-brief.mjs'
import { updateNote } from '../server/project-notes.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const finding = {
  id: 'finding',
  text: 'Observed a duplicate payment',
  worker: 'qa',
  at: 20,
  source: 'chat-id',
  revision: 2,
}
const rule = { id: 'rule', text: 'Test cards', at: 10, decision: true }
const origin = { id: finding.id, revision: finding.revision, at: finding.at }
const text = 'Run payment tests in the sandbox'

function fixture() {
  const p = makeProject('Payments', '/fixture', 'main')
  p.notes = [{ ...finding }, { ...rule }]
  return p
}

function approval(p, target) {
  const { recent } = previewGuidance(p, target, text)
  return {
    project: p.id,
    type: 'note',
    key: id(),
    decision: true,
    text,
    ...(target && { id: target.id, expectedRevision: target.revision ?? 1 }),
    guidance: { source: guidanceRef(p.notes[0]), target: target && guidanceRef(target), recent },
  }
}

test('a reviewed finding creates a separate decision without changing or publishing its source', () => {
  const p = fixture()
  const action = approval(p)
  const prior = briefReceipt(p)
  const preview = previewGuidance(p, undefined, text)
  const result = updateNote(p, action, 25)
  assert.deepEqual(result.note, {
    id: action.key,
    decision: true,
    text,
    revision: 1,
    at: 25,
    guidanceSource: origin,
  })
  assert.match(result.detail, /finding · v2/)
  assert.deepEqual(brief(p).decisions, preview.decisions)
  assert.deepEqual(p.notes.slice(1), [finding, rule])
  assert.deepEqual(prior.decisions, [{ id: 'rule', revision: 1 }])
  assert.deepEqual(briefReceipt(p).decisions, [{ id: action.key, revision: 1 }, ...prior.decisions])
})

test('reject changed, removed, withdrawn, ambiguous or mismatched entries and changed visibility before any write', () => {
  for (const change of [
    (p) => p.notes[0].revision++,
    (p) => (p.notes[0].text = 'edited'),
    (p) => p.notes[0].at++,
    (p) => (p.notes[0].worker = 'another'),
    (p) => (p.notes[0].withdrawn = true),
    (p) => p.notes.shift(),
    (p) => p.notes.push({ ...finding }),
    (p) => (p.notes[1].withdrawn = true),
    (p) => (p.notes[1].revision = 2),
    (p) => (p.notes[1].text = 'different rule'),
    (p) => (p.notes[1].decision = false),
    (p) => p.notes.push({ ...rule }),
    (p) => p.notes.unshift({ ...rule, id: 'another' }),
  ]) {
    const p = fixture()
    const action = approval(p, p.notes[1])
    change(p)
    const saved = structuredClone(p)
    assert.throws(() => updateNote(p, action), /changed|unavailable/, String(change))
    assert.deepEqual(p, saved)
  }
  const p = fixture()
  const action = approval(p, rule)
  for (const patch of [
    { id: undefined },
    { id: 'finding' },
    { expectedRevision: 2 },
    { decision: false },
    { guidance: {} },
    { type: 'deleteNote' },
    { source: 'chat' },
    { text: rule.text },
  ]) {
    assert.throws(() => updateNote(p, { ...action, ...patch }), /Review the finding/)
  }
  assert.deepEqual(p.notes, [finding, rule])
})

test('revising an older decision leaves it outside the shared window and creation displaces the tenth', () => {
  const p = fixture()
  p.notes.splice(
    1,
    0,
    ...Array.from({ length: 10 }, (_, i) => ({ ...rule, id: 'd' + i, text: 'Check ' + i })),
  )
  const before = brief(p)
  const prior = previewGuidance(p, rule, text)
  assert.equal(prior.included, false)
  updateNote(p, approval(p, rule))
  assert.deepEqual(before, brief(p))
  assert.deepEqual(prior.decisions, brief(p).decisions)
  const added = previewGuidance(p, undefined, text)
  assert.equal(added.included, true)
  updateNote(p, approval(p))
  assert.deepEqual(brief(p).decisions, [text, ...before.decisions.slice(0, 9)])
  assert.deepEqual(added.decisions, brief(p).decisions)
})

test('approval updates future dispatch only, keeps the prior attempt receipt and binds retries to the reviewed finding', async (t) => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const seed = fixture()
  seed.notes[0].suggestedGuidance = 'Private suggested rule'
  seed.workers = ['qa', 'dev'].map((name) => ({
    id: name,
    name,
    role: 'Engineer',
    codex: 'thread-' + name,
    chat: [],
  }))
  store.save(seed)
  const starts = []
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    rpc: async (method, params) => {
      if (method === 'turn/start') {
        starts.push(JSON.stringify(params.additionalContext))
        return { turn: { id: 'turn' + starts.length } }
      }
      return {}
    },
  })
  const c = new Coordinator(store, client, undefined, { observeCheckout: async () => ({ dirty: false }) })
  c.bind = async () => {}
  const task = async (worker) => {
    await c.action({ project: seed.id, type: 'task', key: id(), title: 'Check UI', worker })
    await flush()
  }
  await task('qa')
  assert.equal(starts.length, 1)
  assert.match(starts[0], /Test cards/)
  assert.doesNotMatch(starts[0], /Private suggested rule/)
  const pinned = await c.action({
    project: seed.id,
    type: 'task',
    key: id(),
    title: 'Check the older rule',
    worker: 'qa',
    decisionRefs: [{ id: rule.id, revision: 1 }],
  })
  const action = approval(seed, rule)
  assert.equal(await c.action(action), rule.id)
  assert.equal(await c.action(action), rule.id)
  const another = structuredClone(action)
  another.guidance.source.revision++
  await assert.rejects(c.action(another), /different action/)
  await flush()
  assert.equal(starts.length, 1)
  const queued = c.snapshot().projects.find((p) => p.id === seed.id)
  assert.equal(queued.tasks.find((t) => t.id === pinned).status, 'waiting')
  assert.equal(
    queued.issues.filter((i) => i.task === pinned && !i.closed && i.kind === 'decision change').length,
    1,
  )
  await task('dev')
  assert.equal(starts.length, 2)
  assert.match(starts[1], /Run payment tests in the sandbox/)
  assert.doesNotMatch(starts[1], /Test cards|duplicate payment|chat-id|Private suggested rule|guidanceSource/)
  const [stored] = store.load()
  const receipt = (worker) =>
    stored.tasks.find((t) => t.worker === worker && t.id !== pinned).attempts[0].brief.decisions
  assert.deepEqual(receipt('qa'), [{ id: rule.id, revision: 1 }])
  assert.deepEqual(receipt('dev'), [{ id: rule.id, revision: 2 }])
  assert.deepEqual(stored.notes[1].history, [{ revision: 1, text: rule.text, at: rule.at }])
  assert.deepEqual(stored.notes[0], finding)
  assert.deepEqual(stored.notes[1].guidanceSource, origin)
  assert.equal(stored.messages.length, 0)
})

const suggestion = 'Private suggestion from QA'
function decline(p) {
  const source = guidanceRef(p.notes[0])
  return {
    project: p.id,
    type: 'note',
    key: id(),
    id: source.id,
    expectedRevision: source.revision,
    guidance: { decline: true, source },
  }
}

test('the exact pending rule is required to approve, decline, edit or delete its finding', () => {
  const p = fixture()
  p.notes[0].suggestedGuidance = suggestion
  const edit = {
    type: 'note',
    id: finding.id,
    expectedRevision: 2,
    text: 'New finding',
    expectedSuggestion: suggestion,
  }
  const remove = { ...edit, type: 'deleteNote' }
  const actions = [approval(p), approval(p, rule), decline(p), edit, remove]
  for (const change of [
    { suggestedGuidance: 'Replacement' },
    { suggestedGuidance: undefined },
    { revision: 3 },
    { withdrawn: true },
  ]) {
    const stale = structuredClone(p)
    Object.assign(stale.notes[0], change)
    for (const action of actions)
      assert.throws(() => updateNote(stale, action), /changed|withdrawn|unavailable/)
    assert.deepEqual(stale.notes, [{ ...finding, suggestedGuidance: suggestion, ...change }, rule])
  }
  for (const action of [edit, remove]) {
    const state = structuredClone(p)
    updateNote(state, action)
    assert.ok(!state.notes.some((n) => n.suggestedGuidance))
    assert.deepEqual(brief(p), brief(state))
    assert.throws(() => updateNote(state, decline(p)), /changed|unavailable/)
  }
  const request = decline(p)
  for (const patch of [
    { text: 'Change finding' },
    { decision: true },
    { id: rule.id },
    { expectedRevision: 1 },
    { type: 'deleteNote' },
  ]) {
    assert.throws(() => updateNote(p, { ...request, ...patch }), /Review/)
  }
  assert.equal(p.notes[0].suggestedGuidance, suggestion)
})

test('accepted sources follow only their exact decision version through later updates and withdrawal', () => {
  const p = fixture()
  p.notes[0].suggestedGuidance = suggestion
  const first = approval(p)
  const { note } = updateNote(p, first)
  assert.deepEqual(note.guidanceSource, origin)
  assert.deepEqual(p.notes[1], finding)
  const second = { id: 'second', text: 'Other finding', at: 44, suggestedGuidance: 'Other rule' }
  p.notes.unshift(second)
  updateNote(p, { ...approval(p, note), text: 'Combined rule' })
  assert.deepEqual(note.history[0].guidanceSource, origin)
  assert.deepEqual(note.guidanceSource, { id: 'second', revision: 1, at: 44 })
  updateNote(p, { type: 'note', id: note.id, text: 'Manual update', expectedRevision: 2 })
  assert.equal(note.guidanceSource, undefined)
  assert.deepEqual(note.history[1].guidanceSource, { id: 'second', revision: 1, at: 44 })
  updateNote(p, { type: 'deleteNote', id: note.id, expectedRevision: 3 })
  assert.equal(note.history[2].guidanceSource, undefined)
  assert.deepEqual(note.history[0].guidanceSource, origin)
  assert.doesNotMatch(JSON.stringify(note), /suggestedGuidance|Other finding|Other rule|chat-id/)
})

for (const mode of ['create', 'update', 'decline'])
  test(mode + ' commits the review once with its receipt and survives restart', async (t) => {
    const store = new Store(':memory:')
    t.after(() => store.close())
    const p = fixture()
    p.notes[0].suggestedGuidance = suggestion
    store.save(p)
    const request = mode === 'decline' ? decline(p) : approval(p, mode === 'update' ? rule : undefined)
    const competing = mode === 'decline' ? approval(p) : decline(p)
    const client = new EventEmitter()
    const c = new Coordinator(store, client)
    const current = c.projects.find((row) => row.id === p.id)
    const before = structuredClone(current)
    const original = store.save.bind(store)
    store.save = () => {
      throw Error('Synthetic save failure')
    }
    await assert.rejects(c.action(request), /Synthetic save failure/)
    assert.deepEqual(current, before)
    store.save = original
    const result = await c.action(request)
    assert.equal(result, mode === 'create' ? request.key : request.id)
    assert.deepEqual(
      current.notes.find((n) => n.id === finding.id),
      finding,
    )
    assert.equal(current.messages.length, 0)
    assert.equal(current.tasks.length, 0)
    if (mode === 'decline') assert.deepEqual(brief(current), brief(p))
    else assert.deepEqual(current.notes.find((n) => n.id === result).guidanceSource, origin)
    const [stored] = store.load()
    assert.deepEqual(stored.notes, current.notes)
    assert.ok(stored.calls['action:' + request.key].actionRequest)
    assert.doesNotMatch(JSON.stringify(stored), /Private suggestion from QA/)
    const restarted = new Coordinator(store, new EventEmitter())
    assert.equal(await restarted.action(request), result)
    const mismatch = structuredClone(request)
    mismatch.guidance.source.suggestedGuidance = 'Changed suggestion'
    await assert.rejects(restarted.action(mismatch), /different action/)
    await assert.rejects(restarted.action(competing), /changed|unavailable/)
    assert.deepEqual(store.load()[0].notes, stored.notes)
  })
