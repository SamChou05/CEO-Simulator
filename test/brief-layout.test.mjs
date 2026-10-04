import assert from 'node:assert/strict'
import test from 'node:test'
import { briefLayoutForTurn, confirmedBriefLayout } from '../server/brief-layout.mjs'
import { prepareTurn, turnContext } from '../server/turn-context.mjs'
import { groupText } from './helpers/context-groups.mjs'

function team(bytes = 1800) {
  const lead = { id: 'lead', codex: 'captain', name: 'Lead', role: 'Manager', lead: true }
  const peer = { id: 'peer', codex: 'helper', name: 'Peer', role: 'Tester' }
  const task = (id, w) => ({ id, worker: w.id, title: id, deps: [], attempts: [], status: 'waiting' })
  const parent = task('parent', lead)
  const child = {
    ...task('child', peer),
    parent: parent.id,
    delegatedByLead: true,
    delegationOrigin: { from: lead.id, to: peer.id },
  }
  const p = {
    id: 'project',
    workers: [lead, peer],
    tasks: [parent, child],
    notes: [],
    brief: { goals: '' },
    cwd: '/fixture',
    branch: 'main',
  }
  const context = (w, t, medium = false) => turnContext(p, w, t, [], () => 0, { teamBrief: medium })
  const shared = context(peer, child)
    .split('\n')
    .find((line) => line.startsWith('Shared brief:'))
  p.brief.goals = '界'.repeat(400) + 'x'.repeat(bytes - Buffer.byteLength(shared) - 1200)
  let n = 0
  const hints = new Map()
  function start(t, text, version = 0, ack = true) {
    const w = p.workers.find((w) => w.id === t.worker)
    const run = (w.run = { key: 'a' + ++n, task: t.id, leadGrant: !!w.lead && !t.parent })
    const attempt = { id: run.key, startedAt: n * 2, worker: w.id, accountId: w.accountId, status: 'working' }
    t.attempts.push(attempt)
    t.status = 'working'
    t.context = text
    const proposal = context(w, t, true)
    const { instructions, hint } = briefLayoutForTurn(p, w, t, proposal, version, hints.get(w))
    const {
      additionalContext: entries,
      delegatedReports,
      confirmReports,
    } = prepareTurn(p, w, t, [], instructions, version)
    const split = !!JSON.parse(entries.relayActive.value).groups.relayBrief
    const body = groupText(entries, 'relayBody', version)
    const raw = split
      ? body.replace('Shared brief: use the current relayBrief group.', () =>
          groupText(entries, 'relayBrief', version),
        )
      : body
    assert.equal(
      raw,
      turnContext(p, w, t, [], () => 0),
    )
    hints.delete(w)
    if (ack) {
      hints.set(w, confirmedBriefLayout(hint, entries))
      run.turn = attempt.turn = 'turn' + n
      if (delegatedReports && confirmReports(attempt)) attempt.delegatedReports = delegatedReports
    }
    t.status = attempt.status = ack ? 'completed' : 'interrupted'
    attempt.endedAt = n * 2 + 1
    t.result = 'Result of ' + t.id
    delete w.run
    return split
  }
  function dispatch() {
    const t = task('captain' + n, lead)
    p.tasks.push(t)
    return start(t, t.id)
  }
  return { p, lead, peer, child, parent, start, dispatch, hints }
}

test('medium helper briefs use encoded bytes, two confirmed starts and changing body', () => {
  for (const bytes of [1535, 1536, 3599, 3600]) {
    const { start, child } = team(bytes)
    assert.deepEqual(
      ['a', 'a', 'a', 'b', 'b'].map((x) => start(child, x)),
      [bytes >= 3600, bytes >= 3600, bytes >= 3600, bytes >= 1536, bytes >= 1536],
    )
  }
})

test('only consecutive starts on this thread, account, epoch and exact brief count', () => {
  const { p, start, child, peer, hints } = team()
  start(child, 'a')
  start(child, 'b', 0, false)
  assert.equal(hints.get(peer), undefined)
  for (const reset of [
    () => {},
    () => (p.brief.goals += '!'),
    () => (peer.codex = 'new'),
    () => (peer.accountId = 'work'),
  ]) {
    reset()
    assert.deepEqual(
      ['a', 'b', 'c'].map((x) => start(child, x)),
      [false, false, true],
    )
  }
  assert.deepEqual(
    ['d', 'e', 'f'].map((x) => start(child, x, 1)),
    [false, false, true],
  )
  assert.ok(Object.isFrozen(hints.get(peer)))
  assert.ok(!JSON.stringify(hints.get(peer)).includes('界'))
})

test('inline fallback at the entry cap clears history without losing current instructions', () => {
  const { start, child, peer, hints } = team()
  for (const x of ['a', 'b', 'c']) start(child, x)
  assert.ok(hints.get(peer).active)
  assert.equal(start(child, 'x'.repeat(126 * 3600 - 1400)), false)
  assert.equal(hints.get(peer), undefined)
  assert.deepEqual(
    ['d', 'e', 'f'].map((x) => start(child, x)),
    [false, false, true],
  )
})

test('promotion cannot use helper history to split the first captain review', () => {
  const { lead, peer, child, parent, start } = team()
  start(child, 'a')
  start(child, 'b')
  lead.lead = false
  peer.lead = true
  parent.worker = peer.id
  parent.deps = [child.id]
  child.worker = lead.id
  child.delegationOrigin = { from: peer.id, to: lead.id }
  assert.equal(start(parent, 'review'), false)
})

test('an inline review cannot enable carry, and a manual review cannot activate a split', () => {
  for (const automatic of [true, false]) {
    const { dispatch, child, parent, start } = team()
    child.delegatedByLead = automatic
    assert.equal(dispatch(), false)
    if (!automatic) assert.equal(dispatch(), false)
    start(child, 'work')
    parent.deps = [child.id]
    assert.equal(start(parent, 'review'), false)
    assert.equal(parent.attempts.at(-1).delegatedReports[0].task, child.id)
    assert.equal(dispatch(), false)
  }
})

test('carry an active split once after a successful review of a real automatic child report', () => {
  for (const [label, change] of Object.entries({
    success: () => {},
    recovered: (a) => (a.recoveredAt = 99),
    failed: (a) => (a.status = 'failed'),
    manualOnly: (a) => a.delegatedReports.shift(),
    wrongReceipt: (a) => (a.delegatedReports[0].attempt = 'earlier'),
    reassigned: (_, child) => (child.delegationOrigin.reassigned = true),
    ambiguous: (_, child, p) => p.tasks.push(structuredClone(child)),
  })) {
    const { p, child, parent, start, dispatch } = team()
    assert.equal(dispatch(), false)
    assert.equal(dispatch(), false)
    assert.equal(dispatch(), false)
    const manual = { ...structuredClone(child), id: 'manual', delegatedByLead: false }
    p.tasks.push(manual)
    start(child, 'automatic')
    start(manual, 'manual')
    parent.deps = [child.id, manual.id]
    assert.equal(start(parent, 'review'), true)
    const attempt = parent.attempts.at(-1)
    assert.deepEqual(
      attempt.delegatedReports.map((r) => r.task),
      [child.id, manual.id],
    )
    change(attempt, child, p)
    p.tasks = structuredClone(p.tasks)
    assert.equal(dispatch(), label === 'success', label)
    assert.equal(dispatch(), false)
  }
})

test('unverified or ambiguous automatic child identities never activate a split', () => {
  for (const change of [
    ({ child }) => (child.delegationOrigin.reassigned = true),
    ({ child }) => (child.delegationOrigin.from = 'other'),
    ({ child }) => (child.delegatedByLead = false),
    ({ p, parent }) => p.tasks.push(structuredClone(parent)),
    ({ p, lead }) => p.workers.push(structuredClone(lead)),
  ]) {
    const f = team()
    f.start(f.child, 'a')
    f.start(f.child, 'b')
    change(f)
    assert.equal(f.start(f.child, 'c'), false)
    assert.equal(f.hints.get(f.peer), undefined)
  }
})
