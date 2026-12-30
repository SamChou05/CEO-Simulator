import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/routines/chatRequest.ts', import.meta.url))],
  bundle: true,
  format: 'esm',
  write: false,
})
const { chatRequest, validChatSource } = await import(
  'data:text/javascript,' + encodeURIComponent(outputFiles[0].text)
)

const byteLimit = 448 * 1024
const bytes = (request) => Buffer.byteLength(JSON.stringify(request), 'utf8')
const reply = { text: 'The earlier reply.', kind: 'answer', name: '', fields: [], instructions: '' }
const chat = (draft, turns = [], source) => ({
  id: '1325538c-b249-472d-83bd-cc5e61b34edd',
  updated: 7,
  draft,
  turns,
  ...(source !== undefined && { source }),
})
const largeTurn = (label) => ({
  prompt: label + '\u0001'.repeat(4000 - label.length),
  reply: {
    text: '\u0002'.repeat(8000),
    kind: 'app',
    name: 'Tracker',
    fields: [],
    instructions: '\u0003'.repeat(2400),
  },
})

test('includes the current attachment verbatim and leaves local receipts, drafts and filenames out', () => {
  const source = 'Frozen line\r\n\t"+\\"\rDocument 👩🏾‍💻'
  const turns = [
    {
      prompt: 'Earlier question',
      reply: { ...reply, source: 'private reply metadata' },
      source: { text: 'private prior attachment', scope: 'draft' },
    },
  ]
  const input = {
    ...chat('Review my selection', turns, { text: source, scope: 'selection', name: 'private-source.md' }),
    file: { name: 'private file name', text: 'private file edits', original: 'private original' },
    documents: [{ turn: 0, text: 'private working edits' }],
  }
  const expectedHistory = [{ prompt: turns[0].prompt, reply }]
  const body = chatRequest(input, 'work')
  assert.deepEqual(body, {
    mode: 'chat',
    prompt: input.draft,
    history: expectedHistory,
    account: 'work',
    source,
  })
  assert.equal(JSON.parse(JSON.stringify(body)).source, source)
  assert.deepEqual(chatRequest({ ...input, source: undefined }), {
    mode: 'chat',
    prompt: input.draft,
    history: expectedHistory,
    account: undefined,
  })
  assert.equal(
    Object.hasOwn(JSON.parse(JSON.stringify(chatRequest({ ...input, source: undefined }))), 'source'),
    false,
  )
  assert.equal(Object.hasOwn(JSON.parse(JSON.stringify(chatRequest(chat('Question')))), 'account'), false)
})

test('copies the most recent six whole exchanges without reading their attachment receipts', () => {
  const turns = Object.freeze(
    Array.from({ length: 9 }, (_, index) =>
      Object.freeze({
        prompt: 'Question ' + index,
        reply: Object.freeze({ ...reply, fields: Object.freeze([]) }),
        get source() {
          assert.fail('Opened a previous local receipt')
        },
      }),
    ),
  )
  const input = Object.freeze(chat('Follow up', turns))
  const body = chatRequest(input)
  assert.deepEqual(
    body.history.map((turn) => turn.prompt),
    turns.slice(-6).map((turn) => turn.prompt),
  )
  assert.ok(body.history.every((turn) => Object.keys(turn).join(',') === 'prompt,reply'))
  body.history[0].reply.fields.push('Local request copy')
  body.history.shift()
  assert.equal(turns.length, 9)
  assert.deepEqual(turns[3].reply.fields, [])
})

test('accepts full-length Unicode and escaping-heavy attachments in addition to a 4,000-unit prompt', () => {
  const prompt = '"\\\t\r\n'.repeat(800)
  assert.equal(prompt.length, 4000)
  for (const source of ['界'.repeat(100_000), '😀'.repeat(50_000), '\\"\t\n\r'.repeat(20_000)]) {
    assert.equal(source.length, 100_000)
    assert.equal(validChatSource(source), true)
    const request = chatRequest(
      chat(prompt, [largeTurn('Earlier'), largeTurn('Latest')], { text: source, scope: 'draft' }),
    )
    assert.equal(request.source, source)
    assert.equal(request.prompt, prompt)
    assert.ok(bytes(request) <= byteLimit)
  }
})

test('counts serialized UTF-8, including escapes and commas, at both sides of the budget', () => {
  const account = 'work'
  const prompt = '"\\\t\r\n'.repeat(800)
  const oldest = { prompt: 'Very short earlier turn', reply }
  const turns = [oldest, largeTurn('Earlier large'), largeTurn('Most recent')]
  const desired = { mode: 'chat', prompt, history: turns.slice(1), account, source: '' }
  const remaining = byteLimit - bytes(desired)
  const source = '界'.repeat(Math.floor(remaining / 3)) + 'x'.repeat(remaining % 3)
  const exact = chatRequest(chat(prompt, turns, { text: source, scope: 'draft' }), account)
  assert.equal(bytes(exact), byteLimit)
  assert.deepEqual(exact, { ...desired, source })
  const oversized = source + 'x'
  const reduced = chatRequest(chat(prompt, turns, { text: oversized, scope: 'selection' }), account)
  assert.equal(bytes({ ...exact, source: oversized }), byteLimit + 1)
  assert.deepEqual(reduced.history, [turns[2]])
  assert.equal(reduced.source, oversized)
  // There is room for the shortest old turn, but history must remain a recent suffix.
  assert.ok(bytes({ ...reduced, history: [oldest, turns[2]] }) < byteLimit)
  assert.throws(() => chatRequest(chat('x'.repeat(byteLimit))), /request is too large/)
})

test('rejects empty, malformed, or oversized present attachments instead of dropping them', () => {
  assert.ok(validChatSource(' \tBody\r\n\rNext\n'))
  for (let code = 0; code < 32; code++) {
    assert.equal(validChatSource('A' + String.fromCharCode(code) + 'B'), [9, 10, 13].includes(code))
  }
  for (const text of ['', ' \t\r\n\u3000', 'a'.repeat(100_001), '\ud800', '\udc00', null, 4]) {
    assert.equal(validChatSource(text), false)
    assert.throws(() => chatRequest(chat('Question', [], { text, scope: 'draft' })), /nonblank draft text/)
  }
  assert.throws(() => chatRequest(chat('Question', [], null)), /nonblank draft text/)
  assert.throws(() => chatRequest(chat('Question', [], { scope: 'selection' })), /nonblank draft text/)
})
