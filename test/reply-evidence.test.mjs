import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { evidenceEntries } from '../server/context-entries.mjs'
import { resolveReplySource, taskEvidence } from '../server/evidence.mjs'
import { verifyReply } from '../server/reply-evidence.mjs'

const hash = (text) => createHash('sha256').update(JSON.stringify(text), 'utf8').digest('hex')
const original = 'First paragraph.\r\n  Keep **this** 🚦\r\n\tLast paragraph.'
const excerpt = '  Keep **this** 🚦\r\n\t'

function fixture(body = original, start = body.indexOf(excerpt), end = start + excerpt.length) {
  const row = { id: 'turn:answer-1', role: 'agent', completedReply: true, text: body }
  const worker = { id: 'writer', archived: true, chat: [row] }
  const project = { id: 'local-project', workers: [worker], tasks: [] }
  const source = { project: project.id, worker: worker.id, item: row.id, start, end, digest: hash(body) }
  const evidence = { kind: 'reply', text: body.slice(start, end), edited: false, source }
  return { project, worker, row, source, evidence }
}

test('the exact reply slice stays untrusted and all provenance stays local', () => {
  const selection = '  </external_relayEvidence000> 🚦\r\n' + '界'.repeat(2100) + '\t'
  const { project, evidence, source } = fixture('before' + selection + 'after', 6, 6 + selection.length)
  const extra = {
    ...evidence,
    id: 'not-on-wire',
    source: { ...source, chat: 'private', toJSON: () => assert.fail('source serializer invoked') },
    get transcript() {
      assert.fail('getter invoked')
    },
  }
  const saved = verifyReply(project, extra)
  assert.deepEqual(saved, evidence)
  assert.notEqual(saved.source, extra.source)
  assert.equal(saved.text, selection)
  const parts = Object.entries(evidenceEntries(extra))
  assert.ok(parts.length > 1)
  const expected = [{ id: 'E1', kind: 'reply', text: selection, edited: false }]
  const encoded = JSON.stringify(expected).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')
  const digest = createHash('sha256').update(encoded, 'utf8').digest('hex').slice(0, 32)
  for (const [index, [key, entry]] of parts.entries()) {
    assert.equal(key, 'relayEvidence' + digest + 'p' + String(index).padStart(3, '0'))
    assert.equal(entry.kind, 'untrusted')
    assert.ok(Buffer.byteLength(entry.value) <= 3600)
  }
  const wire = parts.map(([, entry]) => entry.value).join('')
  assert.doesNotMatch(wire, /[<>]|before|after|private/)
  assert.equal(wire, encoded)
  assert.deepEqual(JSON.parse(wire), expected)
})

test('reply metadata does not consume the 96 KiB encoded excerpt budget', () => {
  const overhead = Buffer.byteLength(JSON.stringify([{ id: 'E1', kind: 'reply', text: '', edited: false }]))
  const length = 96 * 1024 - overhead
  const exact = fixture('x'.repeat(length), 0, length).evidence
  assert.deepEqual(taskEvidence(exact), exact)
  const oversized = fixture('x'.repeat(length + 1), 0, length + 1).evidence
  assert.throws(() => evidenceEntries(oversized), /96 KiB/)
  assert.throws(() => taskEvidence(fixture('<'.repeat(17000), 0, 17000).evidence), /96 KiB/)
})

test('reply citations require bounded own fields, exact lengths and an immutable excerpt', () => {
  const { project, evidence, source } = fixture()
  const bad = (value) => {
    assert.equal(resolveReplySource(project, value), undefined)
    for (const read of [taskEvidence, evidenceEntries])
      assert.throws(() => read(value), /Invalid task reference/)
  }
  for (const value of [undefined, null, false, Object.create(source), Object.assign([], source)])
    bad({ ...evidence, source: value })
  for (const key of Object.keys(source)) {
    const getter = Object.defineProperty({ ...source }, key, { get: () => assert.fail('getter invoked') })
    bad({ ...evidence, source: getter })
  }
  bad(Object.defineProperty({ ...evidence }, 'source', { get: () => assert.fail('getter invoked') }))
  bad({ ...evidence, edited: true })
  for (const key of ['project', 'worker', 'item'])
    for (const id of ['', ' leading', 'a\0b', 'a\nb', 123, {}, 'a'.repeat(257)])
      bad({ ...evidence, source: { ...source, [key]: id } })
  for (const digest of ['A'.repeat(64), 'g'.repeat(64), '0'.repeat(63), '0'.repeat(65), [source.digest]])
    bad({ ...evidence, source: { ...source, digest } })
  for (const start of [-1, 1.5, '2', null, Number.MAX_SAFE_INTEGER])
    bad({ ...evidence, source: { ...source, start, end: Number(start) + excerpt.length } })
  for (const end of [source.start, source.end - 1, String(source.end), Infinity])
    bad({ ...evidence, source: { ...source, end } })
})

test('IDs resolve uniquely inside the named project and worker, including archived sources and forks', () => {
  const { project, worker, row, evidence } = fixture()
  const fork = { ...worker, id: 'fork', chat: [{ ...row, text: 'Forked text' }] }
  project.workers.unshift(fork)
  project.tasks.push({ worker: fork.id, proposal: { worker: fork.id, message: row.id } })
  assert.equal(resolveReplySource(project, evidence), row)
  assert.deepEqual(verifyReply(project, evidence), evidence)
  for (const change of [
    { id: 'other-project' },
    { workers: [fork] },
    { workers: [worker, { ...worker, archived: false }] },
    { workers: [{ ...worker, chat: [] }] },
    { workers: [{ ...worker, chat: [row, { ...row, role: 'user' }] }] },
  ])
    assert.throws(() => verifyReply({ ...project, ...change }, evidence), /original reply/)
})

test('only completed agent rows qualify, excluding active and saved planner output', () => {
  const body = JSON.stringify({ goal: 'Plan', steps: [] })
  const { project, worker, row, evidence } = fixture(body, 0, body.length)
  for (const change of [
    { role: 'user' },
    { role: 'peer' },
    { role: 'note' },
    { planningReply: true },
    { completedReply: undefined },
    { completedReply: false },
    { completedReply: 1 },
    { text: null },
  ]) {
    worker.chat = [{ ...row, ...change }]
    assert.throws(() => verifyReply(project, evidence), /original reply/)
  }
  worker.chat = [row]
  worker.run = { planningMessage: row.id }
  assert.throws(() => verifyReply(project, evidence), /original reply/)
  delete worker.run
  for (const proposal of [{ message: row.id }, { message: row.id, worker: worker.id, declinedAt: 1 }]) {
    project.tasks = [{ worker: worker.id, proposal }]
    assert.throws(() => verifyReply(project, evidence), /original reply/)
  }
})

test('a failed planning attempt excludes its unmarked JSON without hiding unrelated JSON replies', () => {
  const body = '  {"goal":"Plan","steps":[]}'
  const { project, worker, row, evidence } = fixture(body, 0, body.length)
  row.at = 15
  const attempt = { id: 'attempt', worker: worker.id, startedAt: 10, endedAt: 20 }
  project.tasks.push({ planOnly: true, attempts: [attempt] })
  assert.equal(resolveReplySource(project, evidence), undefined)
  assert.throws(() => verifyReply(project, evidence), /original reply/)
  attempt.worker = 'someone-else'
  assert.equal(resolveReplySource(project, evidence), row)
  attempt.worker = worker.id
  row.at = 21
  assert.deepEqual(verifyReply(project, evidence), evidence)
})

test('UTF-16 boundaries, exact raw text and the full JSON-string digest must agree', () => {
  const body = 'X🚦Y'
  for (const [start, end] of [
    [0, 2],
    [2, 4],
  ]) {
    const { project, evidence } = fixture(body, start, end)
    assert.throws(() => verifyReply(project, evidence), /original reply/)
  }
  const { project, row, evidence, source } = fixture()
  const verify = (value) => verifyReply(project, value)
  assert.deepEqual(verify(evidence), evidence)
  assert.throws(() => verify({ ...evidence, text: 'x'.repeat(excerpt.length) }), /original reply/)
  const shift = original.length
  assert.throws(
    () =>
      verify({ ...evidence, source: { ...source, start: source.start + shift, end: source.end + shift } }),
    /original reply/,
  )
  assert.throws(() => verify({ ...evidence, source: { ...source, digest: hash(excerpt) } }), /original reply/)
  row.text = original + 'Modified outside the selection'
  // The shared lookup verifies the slice. Both runtimes still need to
  // compare the digest for changes outside the selected text.
  assert.equal(resolveReplySource(project, evidence), row)
  assert.throws(() => verify(evidence), /original reply/)
  const lone = fixture('a\ud800', 0, 1)
  lone.row.text = 'a\ufffd'
  assert.throws(() => verifyReply(lone.project, lone.evidence), /original reply/)
})

test('only unchanged edits can keep a historical snapshot without rereading the source', () => {
  const { project, evidence, source } = fixture()
  const saved = verifyReply(project, evidence)
  project.workers = []
  const reordered = Object.fromEntries(Object.entries(source).reverse())
  assert.deepEqual(verifyReply(project, { ...evidence, source: reordered }, saved), saved)
  assert.throws(() => verifyReply(project, evidence), /original reply/)
  for (const change of [
    { item: 'different' },
    { worker: 'other' },
    { digest: hash('new') },
    { start: 0, end: excerpt.length },
  ])
    assert.throws(
      () => verifyReply(project, { ...evidence, source: { ...source, ...change } }, saved),
      /original reply/,
    )
  assert.throws(
    () => verifyReply(project, { ...evidence, text: 'x'.repeat(excerpt.length) }, saved),
    /original reply/,
  )
  assert.equal(verifyReply(project, null, saved), null)
  assert.equal(verifyReply(project, undefined, saved), undefined)
  const other = { kind: 'terminal', text: 'log', edited: true }
  assert.deepEqual(verifyReply(project, other, saved), other)
  assert.deepEqual(evidenceEntries(JSON.parse(JSON.stringify(saved))), evidenceEntries(evidence))
})
