import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { lookupNotes } from '../server/project-lookup.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, makeProject, id } from '../server/store.mjs'
import { handleCodexRequest } from '../server/codex-requests.mjs'
import { tools } from '../server/codex.mjs'

const note = (text, extra) => ({ id: id(), at: Date.now(), text, ...extra })
const project = (...notes) => ({ id: id(), notes })

test('literal project lookup returns a bounded current excerpt and detects changed pages', () => {
  const notes = Array.from({ length: 11 }, (_, i) =>
    note('🌐'.repeat(200) + ' [a].* + work ' + i, { revision: 2, history: [{ text: 'SECRET' }] }),
  )
  const p = project(...notes, note('[a].* + work', { decision: true }), note('something else'))
  const search = { query: '[a].* + WORK', kind: 'finding' }
  const first = lookupNotes(p, search)
  assert.equal(first.matches.length, 5)
  assert.ok(first.next)
  assert.doesNotMatch(JSON.stringify(first), /SECRET/)
  for (const row of first.matches) {
    assert.equal(row.truncated, true)
    assert.equal(row.revision, 2)
    assert.equal(row.kind, 'finding')
    assert.ok(row.text.isWellFormed())
    assert.ok(row.text.includes('[a].* + work'))
    assert.ok(row.text.length <= 384)
  }
  const page = (cursor, change = {}) => lookupNotes(p, { ...search, cursor, ...change })
  const second = page(first.next)
  const third = page(second.next)
  assert.equal(third.next, undefined)
  assert.deepEqual(
    [...first.matches, ...second.matches, ...third.matches].map((n) => n.id),
    notes.map((n) => n.id),
  )
  assert.throws(() => page(first.next, { kind: undefined }), /cursor/)
  assert.throws(() => lookupNotes({ ...p, id: id() }, { ...search, cursor: first.next }), /cursor/)
  p.notes[0].revision++
  assert.throws(() => page(first.next), /cursor/)
})

test('a mixed search includes the premise only for a lone short decision on a late match', () => {
  const query = 'North / 🧭'
  const text = 'Reserve 17. '.padEnd(384 - query.length, '·') + query
  const rule = note(text, { decision: true, history: ['PRIVATE'], revision: 2 })
  const p = project(rule, note(query, { decision: true, withdrawn: true }))
  const search = (kind) => lookupNotes(p, { query, kind }).matches
  const [match] = search()
  assert.equal(match.text, text)
  assert.equal(match.truncated, false)
  assert.doesNotMatch(JSON.stringify(match), /PRIVATE/)

  const finding = note(text)
  p.notes.push(finding)
  assert.ok(search().every((m) => m.truncated))
  assert.ok(search('finding')[0].truncated)
  assert.deepEqual(search('decision'), [match])
  rule.text = 'X' + text
  rule.revision++
  p.notes.pop()
  const [long] = search()
  assert.ok(long.truncated && long.text.endsWith(query) && long.text.isWellFormed())
  assert.throws(() => lookupNotes(p, { id: match.id, revision: match.revision }), /changed/)
  assert.equal(lookupNotes(p, { id: long.id, revision: long.revision }).entry.text, rule.text)
  rule.withdrawn = true
  assert.deepEqual(search('decision'), [])
})

test('one literal decision can use the full search page without leaking history or mixing scopes', async (t) => {
  const query = 'North / 🧭'
  const text = 'Reserve 17 units. '.padEnd(1920 - query.length, '·') + query
  const rule = note(text, { decision: true, revision: 2, history: [{ text: 'RETIRED' }] })
  const { lookup, replies, live } = liveLookup(t, [
    rule,
    note(query + ' PRIVATE', { decision: true, withdrawn: true }),
    note(query + ' PRIVATE'),
  ])
  const args = { kind: 'decision', query }
  await lookup(args)
  const fields = { id: rule.id, kind: 'decision', at: rule.at, revision: 2, truncated: false }
  assert.deepEqual(JSON.parse(replies[0].contentItems[0].text), { matches: [{ ...fields, text }] })
  assert.deepEqual(live.events[0].lookup.entries, [fields])

  const current = live.notes[0]
  current.text = 'X' + text
  current.revision++
  const [overBudget] = lookupNotes(live, args).matches
  assert.equal(overBudget.text, text.slice(-(96 + query.length)))
  assert.equal(overBudget.truncated, true)
  assert.throws(() => lookupNotes(live, { id: rule.id, revision: 2 }), /changed/)
  assert.equal(lookupNotes(live, { id: rule.id, revision: 3 }).entry.text, current.text)

  // Even a lone result on the last page has competing scopes.
  const p = project(...Array.from({ length: 6 }, () => note(text, { decision: true })))
  const first = lookupNotes(p, args)
  const last = lookupNotes(p, { ...args, cursor: first.next })
  assert.equal(first.matches.length, 5)
  assert.equal(last.matches.length, 1)
  for (const row of [...first.matches, ...last.matches]) {
    assert.equal(row.truncated, true)
    assert.equal(row.text, overBudget.text)
  }
})

test('exact reads preserve whole Unicode code points and never include history or private source fields', () => {
  const text = 'x'.repeat(2047) + '🍒' + '🌍'.repeat(1400)
  const n = note(text, { worker: 'PRIVATE', source: 'PRIVATE', sources: ['PRIVATE'], history: ['PRIVATE'] })
  const p = project(n)
  const read = (offset) => lookupNotes(p, { id: n.id, revision: 1, offset })
  const one = read()
  assert.equal(one.nextOffset, 2047)
  assert.throws(() => read(2048), /changed/)
  const two = read(one.nextOffset)
  const three = read(two.nextOffset)
  assert.equal(three.nextOffset, undefined)
  const parts = [one, two, three]
  assert.equal(parts.map((item) => item.entry.text).join(''), text)
  assert.ok(parts.every((item) => item.entry.text.isWellFormed()))
  assert.doesNotMatch(JSON.stringify(parts), /PRIVATE/)
  n.revision = 2
  assert.throws(() => read(one.nextOffset), /changed/)
})

test('withdrawn decisions, malformed, duplicated and absent notes are not searchable or readable', () => {
  const a = note('Private duplicate'),
    b = note('Private removed', { withdrawn: true, decision: true })
  const d = note('CURRENT', { decision: true }),
    e = note('Private malformed', { revision: null })
  const p = project(a, { ...a }, b, e, d)
  assert.deepEqual(lookupNotes(p, { query: 'private' }), { matches: [] })
  const { matches } = lookupNotes(p, { query: 'current', kind: 'decision' })
  assert.deepEqual(matches, [
    { id: d.id, at: d.at, kind: 'decision', revision: 1, text: d.text, truncated: false },
  ])
  for (const id of [a.id, b.id, e.id, 'missing'])
    assert.throws(() => lookupNotes(p, { id, revision: 1 }), /unavailable/)
  for (const args of [
    null,
    [],
    {},
    { query: '' },
    { query: ' '.repeat(4) },
    { query: 'e', kind: 'all' },
    { query: 'q'.repeat(129) },
    { id: d.id },
    { id: d.id, revision: 1, offset: -1 },
    { query: 'current', project: 'elsewhere' },
    { query: 'current', cursor: 'old' },
    { query: 'current', id: d.id, revision: 1 },
  ]) {
    assert.throws(() => lookupNotes(p, args))
  }
})

function liveLookup(t, notes) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const p = makeProject('Local', '/local', 'main')
  p.notes.push(...notes)
  p.workers.push({ id: 'one', codex: 'thread', name: 'One', chat: [] })
  store.save(p)
  const client = new EventEmitter()
  const replies = []
  client.answer = (_, reply) => replies.push(reply)
  client.send = (packet) => replies.push(packet.error)
  const c = new Coordinator(store, client)
  const live = c.projects[0],
    w = live.workers[0]
  w.run = { turn: 'current', key: id() }
  const lookup = (args, change = {}) =>
    handleCodexRequest(c, {
      method: 'item/tool/call',
      id: id(),
      params: {
        tool: 'relay_lookup',
        callId: id(),
        threadId: 'thread',
        turnId: 'current',
        arguments: args,
        ...change,
      },
    })
  return { store, live, w, client, lookup, replies }
}

test('live lookup records the returned revision only in Activity and rejects late or planning calls', async (t) => {
  const saved = note('Private phrase', { decision: true, revision: 3 })
  const { store, live, w, lookup, replies } = liveLookup(t, [saved])
  assert.ok(tools.some((x) => x.name === 'relay_lookup'))
  const search = { query: saved.text }
  await lookup(search)
  assert.equal(replies[0].success, true)
  const event = store.load()[0].events[0]
  assert.equal(event.kind, 'lookup')
  assert.equal(event.worker, w.id)
  assert.equal(event.ref, saved.id)
  assert.match(event.detail, /Decision v3/)
  assert.deepEqual(event.lookup, {
    project: live.id,
    entries: [{ id: saved.id, at: saved.at, revision: 3, kind: 'decision', truncated: false }],
  })
  assert.doesNotMatch(JSON.stringify(event), /Private phrase/)
  await lookup(search, { turnId: 'old' })
  assert.match(replies[1].message, /active turn/)
  w.run.planning = true
  await lookup(search)
  assert.equal(replies[2].success, false)
  assert.equal(live.events.length, 1)
  assert.deepEqual(live.calls, {})
  assert.deepEqual(live.messages, [])
})

test('lookup Activity keeps successful pages and misses, excluding failed replies', async (t) => {
  const notes = Array.from({ length: 6 }, (_, i) =>
    note('Sensitive query ' + i + ' ' + (i === 2 ? 'x'.repeat(500) : ''), {
      at: 100 + i,
      decision: i % 2 === 0,
      revision: i + 1,
      updatedAt: 1000 + i,
      source: 'PRIVATE',
      history: [{ text: 'PRIVATE' }],
    }),
  )
  const { live, client, replies, lookup, store } = liveLookup(t, notes)
  const search = { query: 'Sensitive query' }
  await lookup(search)
  const { next } = JSON.parse(replies[0].contentItems[0].text)
  assert.ok(next)
  await lookup({ ...search, cursor: next })
  await lookup({ query: 'PRIVATE_MISS' })
  await lookup({ id: notes[0].id, revision: 99 })
  assert.deepEqual(
    replies.map((r) => r.success),
    [true, true, true, false],
  )
  client.answer = () => {
    throw new Error('Codex is offline')
  }
  await lookup(search)
  const events = store.history(live)
  assert.equal(events.length, 3)
  const expected = notes.map(({ id, at, decision, revision }, i) => ({
    id,
    at,
    kind: decision ? 'decision' : 'finding',
    revision,
    truncated: i === 2,
    ...(i === 2 && { range: { start: 0, end: 384 } }),
  }))
  assert.deepEqual(
    events.map((e) => e.lookup),
    [[], expected.slice(5), expected.slice(0, 5)].map((entries) => ({ project: live.id, entries })),
  )
  assert.deepEqual(
    events.map((e) => e.ref),
    [undefined, notes[5].id, undefined],
  )
  assert.equal(events[0].text, 'Searched the project brief · 0 matches')
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE|Sensitive query|cursor|nextOffset/)
  assert.ok(!JSON.stringify(events).includes(next))
  assert.deepEqual(live.calls, {})
  assert.deepEqual(live.workers[0].chat, [])
})

test('Activity records the actual surrogate-safe search slice without changing the tool output', async (t) => {
  // Both nominal boundaries fall inside a surrogate pair.
  const excerpt = ('🧪' + 'x'.repeat(95) + 'target').padEnd(383, 'y')
  const n = note('head' + excerpt + '🍒tail')
  const { lookup, live, replies } = liveLookup(t, [n])
  const search = { query: 'target' }
  await lookup(search)
  const fields = { id: n.id, kind: 'finding', revision: 1, at: n.at }
  const value = { matches: [{ ...fields, text: excerpt, truncated: true }] }
  assert.deepEqual(lookupNotes(live, search), value)
  assert.equal(replies[0].contentItems[0].text, JSON.stringify(value))
  assert.deepEqual(live.events[0].lookup.entries, [
    { ...fields, truncated: true, range: { start: 4, end: 387 } },
  ])
})

test('exact reads of identical pages record the requested offset, including the last partial view', async (t) => {
  const page = '🧭'.repeat(1024)
  const n = note(page.repeat(3), { revision: 4, decision: true })
  const { lookup, live, replies, store } = liveLookup(t, [n])
  const fields = { id: n.id, kind: 'decision', revision: 4, at: n.at }
  const entry = { ...fields, text: page, truncated: true }
  await lookup({ id: n.id, revision: 4, offset: 2048 })
  await lookup({ id: n.id, revision: 4, offset: 4096 })
  await lookup({ id: n.id, revision: 4, offset: 4097 })
  assert.equal(replies[0].contentItems[0].text, JSON.stringify({ entry, nextOffset: 4096 }))
  assert.equal(replies[1].contentItems[0].text, JSON.stringify({ entry }))
  assert.equal(replies[2].success, false)
  const events = store.history(live)
  assert.deepEqual(
    events.map((e) => e.lookup.entries),
    [
      [{ ...fields, truncated: true, range: { start: 4096, end: 6144 } }],
      [{ ...fields, truncated: true, range: { start: 2048, end: 4096 } }],
    ],
  )
  assert.doesNotMatch(JSON.stringify(events), /🧭|nextOffset/)
})
