import assert from 'node:assert/strict'
import test from 'node:test'
import { tools } from '../server/codex.mjs'
import { makeProject } from '../server/store.mjs'
import { turnContext, turnEntries } from '../server/turn-context.mjs'
import { groupText } from './helpers/context-groups.mjs'

test('keep the coordination tools available within the shared schema budget', () => {
  // Measure our part only. Releases of the CLI may change its built-in tools.
  const size = Buffer.byteLength(JSON.stringify(tools))
  assert.ok(size <= 5200, 'Review Relay tool schema growth: ' + size + ' bytes (previously 6171)')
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

test('file-scoped follow-ups repeat concise coordination rules and keep current ownership', () => {
  const p = makeProject('API', '/fixture', 'main')
  const w = { id: 'a', name: 'API1', role: 'Engineer' }
  p.workers.push(w)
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
