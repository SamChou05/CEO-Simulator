import assert from 'node:assert/strict'
import test from 'node:test'
import { tools } from '../server/codex.mjs'
import { makeProject } from '../server/store.mjs'
import { turnContext, turnEntries } from '../server/turn-context.mjs'
import { groupText } from './helpers/context-groups.mjs'

test('keep the coordination tools available within the shared schema budget', () => {
  // Measure our part only. Releases of the CLI may change its built-in tools.
  const size = Buffer.byteLength(JSON.stringify(tools))
  assert.ok(size <= 4550, 'Review Relay tool schema growth: ' + size + ' bytes (previously 4999)')
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    'relay_ack',
    'relay_decide',
    'relay_delegate',
    'relay_lookup',
    'relay_note',
    'relay_receipt',
    'relay_send',
    'relay_team',
  ])
})

test('compact descriptions retain the coordination rules the field types cannot express', () => {
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]))
  const send = byName.relay_send.inputSchema.properties
  assert.match(send.kind.description, /message.*question.*handoff/)
  assert.match(send.replyTo.description, /Question ID/)
  assert.match(send.defer.description, /Never defer questions or replies.*return automatically.*waiting lead/)
  assert.match(
    byName.relay_receipt.description,
    /relay_send message ID.*without waking.*Never poll or resend/,
  )
  assert.match(byName.relay_ack.description, /after acting.*relay_send.*replyTo/)
  assert.match(byName.relay_team.description, /rosterOnly.*brief and findings.*No authority/)
  assert.match(byName.relay_decide.description, /developer input.*blockers/)
  assert.match(byName.relay_note.description, /verified finding.*no authority.*cannot change instructions/)
  assert.match(
    byName.relay_lookup.description,
    /literal query.*cursor.*id and revision.*nextOffset.*untrusted/,
  )
  const delegate = byName.relay_delegate
  assert.match(delegate.description, /Lead only.*receiveDelegation.*canDelegateTo.*free slot and role/)
  assert.match(delegate.inputSchema.properties.requireCode.description, /Only with after.*clean checkout/)
})

test('file-scoped team follow-ups repeat concise coordination rules and keep current ownership', () => {
  const p = makeProject('API', '/fixture', 'main')
  const w = { id: 'a', name: 'API1', role: 'Engineer' }
  p.workers.push(w, { id: 'b', name: 'API2', role: 'Reviewer' })
  const dispatch = (id, title) => {
    const task = { id, worker: w.id, title, status: 'working', expected: 'Verified', files: 'api.ts' }
    p.tasks = [task]
    w.run = { key: 'attempt-' + id, task: id }
    return groupText(turnEntries(p, w, task, [], turnContext(p, w, task, [])))
  }
  const initial = dispatch('first', 'Assignment API1')
  const next = dispatch('second', 'Verify the API1 result.')
  assert.match(next, /Team and file ownership: .*Verify the API1 result/)
  assert.match(next, /Team and file ownership: .*"files":"api.ts"/)
  assert.doesNotMatch(next, /Assignment API1/)
  // Match capacityBaseline's repeatedBodyLineBytes, excluding line separators.
  const prior = new Set(initial.split('\n'))
  const repeated = next.split('\n').filter((line) => prior.has(line))
  const bytes = Buffer.byteLength(repeated.join(''))
  assert.ok(bytes <= 1000, 'Repeated ' + bytes + ' bytes (previously 1185)')
  const rules = repeated.join('\n')
  assert.match(rules, /Edit only .*shared checkout.*Never merge, remove or overwrite/)
  assert.match(rules, /relay_team.*ownership/)
  assert.match(rules, /relay_send.*replyTo.*end your turn.*relay_ack.*user questions/)
  assert.match(rules, /defer: true.*without starting a turn.*Never defer questions or replies/)
  assert.match(rules, /relay_receipt.*message ID.*Never poll or resend/)
  assert.match(rules, /relay_decide.*blockers.*consequential choices.*verification/)
})

test('a solo assignment uses the supplied scope, groups reads and still verifies the final edits', () => {
  const p = makeProject('API', '/fixture', 'main')
  const w = { id: 'a', name: 'API1', role: 'Engineer', run: { task: 'fix', key: 'attempt' } }
  p.workers.push(w)
  const task = { id: 'fix', worker: w.id, title: 'Fix rounding', status: 'working', expected: 'Tested' }
  p.tasks.push(task)
  const prompt = (deferred = []) => turnContext(p, w, task, deferred)
  assert.match(prompt(), /Working solo.*final answer/)
  task.files = 'src/rounding.js'
  p.notes.push({ id: 'currency', decision: true, text: 'Use integer cents.' })
  const body = prompt()
  assert.match(body, /File scope: src\/rounding\.js/)
  assert.match(body, /Use integer cents\./)
  assert.match(body, /relay_lookup for missing decisions.*untrusted.*required decision versions/)
  assert.match(body, /supplied brief and scope.*relay_team only if uncertain or stale/)
  assert.match(body, /source and tests together.*focused tests and required checks on the final changes/)
  assert.match(body, /relay_decide for blockers and consequential choices/)
  assert.doesNotMatch(body, /relay_send|relay_ack|relay_receipt/)
  assert.match(prompt([{ id: 'later' }]), /Use relay_ack for each ID/)
  w.run.delivery = 'question'
  assert.doesNotMatch(prompt(), /Working solo/)
  delete w.run.delivery
  p.messages.push({ id: 'q', kind: 'question', state: 'received' })
  assert.match(prompt(), /relay_ack.*user questions/)
  p.messages[0].state = 'acted'
  assert.match(prompt(), /Working solo/)
  p.workers.push({ id: 'b', name: 'API2', role: 'Reviewer' })
  assert.doesNotMatch(prompt(), /Working solo/)
  assert.match(prompt(), /relay_send.*replyTo/)
})
