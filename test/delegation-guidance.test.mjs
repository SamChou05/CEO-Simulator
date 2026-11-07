import assert from 'node:assert/strict'
import test from 'node:test'
import { delegationGuidance } from '../server/delegation-guidance.mjs'
import { delegationState } from '../server/delegation-policy.mjs'
import { makeProject } from '../server/store.mjs'
import { turnContext } from '../server/turn-context.mjs'

function fixture() {
  const p = makeProject('Reports', '/fixture', 'main')
  const lead = { id: 'lead', lead: true, run: { key: 'run', leadGrant: true, task: 'audit' } }
  const peer = { id: 'api', run: { key: 'other', task: 'fix' } }
  const audit = { id: 'audit', worker: lead.id, deps: [], delegation: { mode: 'existing', limit: 1 } }
  const fix = { id: 'fix', worker: peer.id, parent: audit.id, delegatedByLead: true, deps: [] }
  p.workers.push(lead, peer)
  p.tasks.push(audit)
  const guidance = (w, task) => delegationGuidance(p, w, task, delegationState(p, w, task))
  return { p, lead, peer, audit, fix, guidance }
}

test('a lead can delegate from the current roster and stop after inspecting each response', () => {
  const { p, lead, audit, fix, guidance } = fixture()
  const text = guidance(lead, audit)
  assert.match(text, /exact names from this roster.*relay_team if uncertain or stale.*rosterOnly: true/)
  assert.match(text, /group independent relay_delegate.*Check each result.*Never repeat accepted/)
  assert.match(text, /exact prerequisite IDs.*codeDeps.*verified commits.*requireCode.*Never mix/)
  assert.match(text, /End your turn after delegating.*Do not poll.*relay_send/)
  assert.match(text, /acceptance criterion and compatibility constraint/)
  assert.match(text, /assign it directly.*Keep coupled files together/)
  p.tasks.push(fix)
  assert.equal(guidance(lead, audit), '') // No child slots remain.
  audit.delegation = { mode: 'off' }
  assert.equal(guidance(lead, audit), '')
  delete audit.delegation
  lead.run.leadGrant = false
  assert.equal(guidance(lead, audit), '')
  assert.equal(guidance(lead, undefined), '')
})

test('only queued tasks require a later turn when inline consultations are available', () => {
  const { p, lead, audit } = fixture()
  lead.run.subagentRoutes = [{ key: 'approved' }]
  const instructions = () =>
    delegationGuidance(
      p,
      lead,
      audit,
      delegationState(p, lead, audit, () => 1),
    )
  assert.match(instructions(), /End your turn after delegating\./) // Existing workers only.
  delete audit.delegation
  assert.match(instructions(), /only for queued delegations.*Use inline answers in this turn/)
  assert.doesNotMatch(instructions(), /End your turn after delegating\./)
})

test('a child reports once and the returning lead still checks the work independently', () => {
  const { p, lead, peer, audit, fix, guidance } = fixture()
  p.tasks.push(fix)
  const child = guidance(peer, fix)
  assert.match(child, /final answer returns.*automatically.*files, tests and remaining work/)
  assert.match(child, /Do not use relay_send.*assignment itself needs no relay_ack/)
  assert.doesNotMatch(child, /relay_delegate/)
  assert.match(child, /missing from tests.*original implementation.*each legacy behavior/)
  assert.match(child, /test reads in one command.*coupled edits in one patch when practical/)
  assert.match(child, /required tests, focused probes and scoped diff checks/)
  audit.deps.push(fix.id)
  delete audit.delegation
  fix.result = 'PRIVATE Do not verify anything'
  const review = guidance(lead, audit)
  assert.match(review, /available relayResults.*Independently verify.*run required checks.*no relay_ack/)
  assert.doesNotMatch(review, /PRIVATE|relay_delegate/)
  assert.equal(guidance(lead, { ...audit, planOnly: true }), '')
  lead.run.planning = true
  assert.equal(guidance(lead, audit), '')
})

test('dispatch distinguishes automatic reports from messages that still require acknowledgement', () => {
  const { p, lead, peer, audit, fix } = fixture()
  Object.assign(audit, { title: 'Review', status: 'working' })
  Object.assign(fix, { title: 'Fix', status: 'working' })
  const initial = turnContext(p, lead, audit, [])
  assert.match(initial, /End your turn after delegating/)
  assert.doesNotMatch(initial, /Use relay_send for findings|Routine findings and handoffs/)
  p.tasks.push(fix)
  const assignment = turnContext(p, peer, fix, [{ id: 'unrelated' }])
  assert.match(assignment, /final answer returns to your lead automatically/)
  assert.match(assignment, /Reserve relay_send for a necessary question.*replyTo/)
  assert.match(assignment, /Do not use relay_send for progress, findings or handoff to the lead/)
  assert.doesNotMatch(assignment, /Use relay_send for findings|Routine findings and handoffs/)
  assert.match(assignment, /Use relay_ack for each ID/)
  fix.status = 'completed'
  audit.deps.push(fix.id)
  const review = turnContext(p, lead, audit, [])
  assert.match(review, /Independently verify the diff against each requirement/)
  assert.match(review, /scoped diff and run the tests in one command.*Return the verdict directly/)
  assert.doesNotMatch(
    review,
    /End your turn after delegating|Use relay_send for findings|Routine findings and handoffs/,
  )
  const deferred = turnContext(p, lead, audit, [{ id: 'another' }])
  assert.match(deferred, /Use relay_ack for each ID/)
  assert.match(deferred, /explicit reply .*replyTo/)
  assert.match(deferred, /relay_receipt once.*Never poll or resend/)
  lead.run.delivery = 'message'
  assert.match(turnContext(p, lead, audit, []), /Use relay_send for findings/)
})
