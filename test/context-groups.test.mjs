import assert from 'node:assert/strict'
import test from 'node:test'
import { contextEntries } from '../server/context-entries.mjs'
import { turnContext, turnEntries } from '../server/turn-context.mjs'
import { groupText } from './helpers/context-groups.mjs'

test('a new attempt selects unchanged groups without copying names, goals or references into the marker', () => {
  const name = 'Reader ' + '界'.repeat(3500)
  const w = {
    id: 'reader',
    name,
    role: 'Reviewer',
    cwd: '/fixture/checkout',
    branch: 'draft',
    run: { key: 'first' },
    goal: { revision: 4, text: 'Current focus' },
  }
  const sender = { id: 's', name: 'Peer ' + '🪭'.repeat(1500) }
  const evidence = { kind: 'files', text: 'SOURCE_ONLY ' + 'x'.repeat(97900), edited: false }
  const task = {
    id: 'task',
    deps: [],
    title: 'Review',
    worker: w.id,
    status: 'working',
    expected: 'Summary',
    evidence,
  }
  const p = { workers: [w, sender], tasks: [task], notes: [], cwd: '/fixture', branch: 'main' }
  const peers = [{ id: 'finding', to: w.id, from: sender.id, kind: 'handoff', text: '<'.repeat(16384) }]
  const instructions = turnContext(p, w, task, peers, () => 0)
  const initial = turnEntries(p, w, task, peers, instructions)
  const marker = JSON.parse(initial.relayActive.value)
  assert.equal(marker.checkout, 'isolated')
  assert.equal(marker.attempt, 'first')
  assert.deepEqual(marker.goal, { revision: 4, state: 'active' })
  assert.doesNotMatch(initial.relayActive.value, /Reader|Peer|Current focus|SOURCE_ONLY|finding/)
  assert.equal(groupText(initial), instructions)
  assert.deepEqual(JSON.parse(groupText(initial, 'relayEvidence')), [{ id: 'E1', ...evidence }])
  assert.equal(JSON.parse(groupText(initial, 'relayDeferred'))[0].text, peers[0].text)
  for (const [key, entry] of Object.entries(initial)) {
    assert.match(key, /^[A-Za-z0-9]{1,49}$/)
    assert.ok(Buffer.byteLength(entry.value) <= 3600)
  }
  w.run.key = 'second'
  const repeated = turnEntries(p, w, task, peers, instructions)
  const next = JSON.parse(repeated.relayActive.value)
  assert.equal(next.attempt, 'second')
  assert.deepEqual(next.groups, marker.groups)
  assert.deepEqual(
    Object.keys(initial).filter((k) => initial[k].value !== repeated[k].value),
    ['relayActive'],
  )

  const version = Number.MAX_SAFE_INTEGER
  const refreshed = turnEntries(p, w, task, peers, instructions, version)
  for (const key of Object.keys(refreshed)) assert.match(key, /^[A-Za-z0-9]{1,61}$/)
  for (const prefix of Object.keys(marker.groups))
    assert.equal(groupText(refreshed, prefix, version), groupText(initial, prefix))
  assert.throws(() => turnEntries(p, w, task, peers, instructions, '</relayActive>'), /context version/)
})

test('the source budget accounts for all channels and never clips a group or the marker', () => {
  const w = { id: 'reader', run: { key: 'attempt' } }
  const body = 'x'.repeat(127 * 3600)
  const entries = turnEntries({}, w, {}, [], body)
  assert.equal(Object.keys(entries).length, 128)
  assert.equal(groupText(entries), body)
  const evidence = { kind: 'files', text: 'One more source', edited: false }
  assert.throws(() => turnEntries({}, w, { evidence }, [], body), /context is too large/)
  assert.throws(() => contextEntries(body + '!'), /context is too large/)
  assert.throws(() => contextEntries('界'.repeat(127 * 1200 + 1)), /context is too large/)
  const escaped = turnEntries({}, w, { id: '</relayActive>' }, [], 'Body')
  assert.doesNotMatch(escaped.relayActive.value, /[<>]/)
  assert.equal(JSON.parse(escaped.relayActive.value).task, '</relayActive>')
  assert.throws(() => turnEntries({}, w, { id: '🪭'.repeat(1000) }, [], 'Body'), /identifiers are too long/)
})

test('a new assignee can distinguish separate checkout evidence from private history', () => {
  const w = { id: 'reader', name: 'Reader', role: 'Review', run: { key: 'new' } }
  const prior = {
    id: 'old',
    worker: 'original',
    cwd: '/other',
    status: 'failed',
    after: { revision: 'b'.repeat(40) },
    reason: 'private message',
  }
  const current = { id: 'new', worker: w.id, cwd: '/here', before: { revision: 'd'.repeat(40) } }
  const t = { id: 't', title: 'Verify', worker: w.id, attempts: [prior, current], deps: [] }
  const p = { workers: [w], tasks: [t], notes: [], cwd: '/here', branch: 'main' }
  const body = () => turnContext(p, w, t, [], () => 0)
  assert.match(body(), /Previous local edits may be absent\./)
  assert.doesNotMatch(body(), /b{40}/)
  assert.match(body(), /Your starting revision: d{40}\./)
  prior.after.revision = 'injected text'
  assert.doesNotMatch(body(), /injected text|private message|\/other/)
  prior.worker = w.id
  assert.doesNotMatch(body(), /Another worker’s previous attempt/)
})
