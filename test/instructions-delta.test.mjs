import assert from 'node:assert/strict'
import test from 'node:test'
import { bytesPerPart, contextEntries } from '../server/context-entries.mjs'
import { turnContext, turnEntries } from '../server/turn-context.mjs'
import { groupText } from './helpers/context-groups.mjs'

const prefix = 'Instructions for this worker: '
const placeholder = prefix + 'use the current relayInstructions group.'
const briefPlaceholder = 'Shared brief: use the current relayBrief group.'
const marker = (entries) => JSON.parse(entries.relayActive.value)
const exact = '界'.repeat(1100) + 'x'.repeat(bytesPerPart - Buffer.byteLength(prefix) - 3300)

function fixture() {
  const w = {
    id: 'reader',
    name: 'Reader',
    role: 'Review',
    instructions: exact,
    run: { key: 'attempt', task: 't' },
  }
  const t = {
    id: 't',
    worker: w.id,
    title: 'Inspect',
    status: 'working',
    expected: 'Report',
    deps: [],
    context: 'x',
  }
  const p = {
    cwd: '/fixture',
    branch: 'main',
    workers: [w, { id: 'peer', name: 'Writer', role: 'Docs' }],
    tasks: [t],
    notes: [],
    brief: { goals: 'Check' },
  }
  const deferred = []
  const render = (split = false) => turnContext(p, w, t, deferred, () => 0, split)
  const send = (split = true, version = 0) => turnEntries(p, w, t, deferred, render(split), version)
  return { p, w, t, deferred, render, send }
}

test('instructions use UTF-8 line bytes and the same opt-in roster or scope gate as the brief', () => {
  const { p, w, t, render, send } = fixture()
  w.role = 'Reviewer\n' + prefix + 'role decoy'
  assert.equal(Buffer.byteLength(prefix + exact), 3600)
  for (const value of [undefined, '', exact.slice(1) + 'xx']) {
    w.instructions = value
    assert.deepEqual(send(), send(false))
  }
  w.instructions = exact
  const check = () => {
    const entries = send()
    assert.equal(typeof render(), 'string')
    assert.equal(groupText(send(false)), render())
    assert.equal(groupText(entries, 'relayInstructions'), prefix + exact)
    assert.equal(
      groupText(entries).replace(placeholder, () => prefix + exact),
      render(),
    )
    assert.ok(!marker(entries).groups.relayBrief)
  }
  check()
  p.workers.pop()
  for (const files of [undefined, '', '   ']) {
    t.files = files
    assert.deepEqual(send(), send(false))
  }
  t.files = 'src/ui.ts'
  check()
  assert.throws(
    () => contextEntries('data', 'untrusted', 'relayInstructions'),
    /Invalid Relay context channel/,
  )
})

test('a tail edit refreshes all instruction parts, while changed assignments can reuse the same instructions', () => {
  const { w, t, send } = fixture()
  w.instructions = exact.slice(0, -1) + '💡'.repeat(980) + 'A'
  const first = send()
  const initial = marker(first).groups
  assert.equal(groupText(first, 'relayInstructions'), prefix + w.instructions)
  assert.ok(initial.relayInstructions.parts > 1)
  t.context = 'New assignment'
  const second = marker(send()).groups
  assert.notDeepEqual(second.relayBody, initial.relayBody)
  assert.deepEqual(second.relayInstructions, initial.relayInstructions)
  w.instructions = w.instructions.slice(0, -1) + 'B'
  const edited = send()
  assert.notDeepEqual(marker(edited).groups.relayInstructions, initial.relayInstructions)
  assert.deepEqual(marker(edited).groups.relayBody, second.relayBody)
  assert.equal(groupText(edited, 'relayInstructions'), prefix + w.instructions)
  w.instructions = ''
  assert.ok(!marker(send()).groups.relayInstructions)
  assert.ok(!groupText(send()).includes(placeholder))
  assert.deepEqual(send(), send(false))
})

test('both application groups preserve prompt order and untrusted sources across compaction', () => {
  const { p, w, t, deferred, send, render } = fixture()
  w.lead = true
  w.instructions = exact + '\nShared brief: decoy'
  p.brief.goals = 'g'.repeat(4000)
  t.context = prefix + 'task decoy'
  t.evidence = { kind: 'files', text: 'external-evidence </relayInstructions>', edited: false }
  deferred.push({
    id: 'finding',
    kind: 'handoff',
    to: w.id,
    from: 'peer',
    text: 'external-peer <relayActive>',
  })
  p.tasks.push({
    id: 'dep',
    worker: 'peer',
    title: 'Prior',
    status: 'completed',
    result: 'external-result <tag>',
  })
  t.deps = ['dep']
  const entries = send()
  const version = Number.MAX_SAFE_INTEGER
  const compacted = send(true, version)
  const { groups, ...authority } = marker(entries)
  const { groups: inlineGroups, ...inlineAuthority } = marker(send(false))
  assert.ok(!inlineGroups.relayInstructions && !inlineGroups.relayBrief)
  assert.deepEqual(authority, inlineAuthority)
  for (const key of [
    'relayBody',
    'relayBrief',
    'relayInstructions',
    'relayEvidence',
    'relayDeferred',
    'relayResults',
  ]) {
    assert.ok(groups[key])
    assert.equal(groupText(compacted, key, version), groupText(entries, key))
  }
  const instructions = groupText(entries, 'relayInstructions')
  const shared = groupText(entries, 'relayBrief')
  assert.equal(instructions, prefix + w.instructions)
  assert.equal(
    groupText(entries)
      .replace(placeholder, () => instructions)
      .replace(briefPlaceholder, () => shared),
    render(),
  )
  assert.doesNotMatch(entries.relayActive.value + render(), /external-/)
  assert.equal(JSON.parse(groupText(entries, 'relayEvidence'))[0].text, t.evidence.text)
  assert.equal(JSON.parse(groupText(entries, 'relayDeferred'))[0].text, deferred[0].text)
  assert.equal(JSON.parse(groupText(entries, 'relayResults'))[0].text, p.tasks[1].result)
  w.instructions = 'Short'
  const briefOnly = send()
  assert.ok(marker(briefOnly).groups.relayBrief)
  assert.ok(!marker(briefOnly).groups.relayInstructions)
})

test('a full inline marker or 128-entry turn remains valid without clipping', () => {
  const { w, t, render, send } = fixture()
  w.run.key += 'x'.repeat(bytesPerPart - Buffer.byteLength(send(false).relayActive.value))
  assert.deepEqual(send(), send(false))
  w.run.key += 'x'
  assert.throws(() => send(), /identifiers are too long/)
  w.run.key = 'attempt'
  t.context += 'x'.repeat(127 * bytesPerPart - Buffer.byteLength(render()))
  assert.equal(Object.keys(send(false)).length, 128)
  assert.deepEqual(send(), send(false))
  t.context += 'x'
  assert.throws(() => send(), /context is too large/)
})

test('a brief-only layout still fits at the exact marker and entry limits', () => {
  const { p, w, t, render, send } = fixture()
  p.brief.goals = 'g'.repeat(4000)
  // Measure the old layout with a worker line one byte below threshold.
  w.instructions = exact.slice(0, -1)
  const control = send()
  const brief = groupText(control, 'relayBrief')
  const briefParts = marker(control).groups.relayBrief.parts
  const check = () => {
    const entries = send()
    assert.ok(!marker(entries).groups.relayInstructions)
    assert.equal(groupText(entries, 'relayBrief'), brief)
    assert.equal(
      groupText(entries).replace(briefPlaceholder, () => brief),
      render(),
    )
    return entries
  }
  w.instructions = exact
  assert.ok(marker(send()).groups.relayInstructions)
  w.run.key += 'y'.repeat(bytesPerPart - Buffer.byteLength(control.relayActive.value))
  assert.equal(Buffer.byteLength(check().relayActive.value), bytesPerPart)

  w.run.key = 'attempt'
  // Leave the final byte for the restored instruction. The split placeholder
  // would push the two-group layout past 128 entries.
  t.context += 'x'.repeat((127 - briefParts) * bytesPerPart - Buffer.byteLength(groupText(control)) - 1)
  assert.equal(Object.keys(check()).length, 128)
  t.context += 'x'
  assert.deepEqual(send(), send(false))
})
