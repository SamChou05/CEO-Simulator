import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/routines/chatStore.ts', import.meta.url))],
  bundle: true,
  format: 'iife',
  globalName: 'chatStore',
  write: false,
})

async function launch(t, start) {
  try {
    return await start()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium for Relay chat storage checks')
  }
}

async function prepare(context) {
  await context.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
  await context.addInitScript({ content: outputFiles[0].text + '\nglobalThis.chatStore = chatStore' })
  return context
}

async function browserContext(t) {
  const browser = await launch(t, () => chromium.launch())
  if (!browser) return
  t.after(() => browser.close())
  return prepare(await browser.newContext({ offline: true }))
}

async function chatPage(context) {
  const page = await context.newPage()
  await page.goto('https://relay.invalid/')
  return page
}

const answer = { text: 'A local reply', kind: 'answer', name: '', fields: [], instructions: '' }
const exchange = { prompt: 'Keep this exchange', reply: answer }
const chat = (extra = {}) => ({ id: randomUUID(), updated: 1, draft: '', turns: [exchange], ...extra })
const version = (extra = {}) => ({ text: 'Earlier draft', updated: 1, reason: 'manual', ...extra })
const write = (page, next, expected) =>
  page.evaluate(({ next, expected }) => chatStore.writeChat(next, expected), { next, expected })
const remove = (page, expected) => page.evaluate((chat) => chatStore.deleteChat(chat), expected)
const list = (page) => page.evaluate(() => chatStore.listChats())
const writeRaw = (page, rows, version) =>
  page.evaluate(
    ({ rows, version }) =>
      new Promise((resolve, reject) => {
        const request = version ? indexedDB.open('relay-chat', version) : indexedDB.open('relay-chat')
        request.onupgradeneeded = ({ oldVersion }) => {
          if (oldVersion === 0) request.result.createObjectStore('chats', { keyPath: 'id' })
        }
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const db = request.result
          const tx = db.transaction('chats', 'readwrite')
          tx.onabort = () => {
            db.close()
            reject(tx.error)
          }
          tx.oncomplete = () => {
            db.close()
            resolve()
          }
          const store = tx.objectStore('chats')
          for (const row of rows) store.put(row)
        }
      }),
    { rows, version },
  )

test('keeps legacy chats and draft edit times across an upgrade and restart', async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'relay-chat-store-'))
  t.after(() => rm(profile, { recursive: true, force: true }))
  const open = () => chromium.launchPersistentContext(profile, { offline: true })
  let context = await launch(t, open)
  if (!context) return
  const ending = ' \t\n🧪e\u0301 '
  const atLimit = (length) => 'x'.repeat(length - ending.length) + ending
  const turns = Array.from({ length: 24 }, (_, index) => ({ ...exchange, prompt: `Prior message ${index}` }))
  turns.push(
    {
      prompt: atLimit(4000),
      reply: { ...answer, text: atLimit(8000) },
      source: { text: atLimit(100000), scope: 'draft' },
    },
    {
      prompt: 'Create a routine',
      reply: {
        ...answer,
        kind: 'routine',
        name: 'R'.repeat(48),
        fields: ['L'.repeat(60), 'Goal', 'Audience', 'Sources', 'Tone', 'Deadline'],
        instructions: atLimit(2000),
      },
    },
    {
      prompt: 'Build an app',
      reply: { ...answer, kind: 'app', name: 'A'.repeat(48), instructions: atLimit(2400) },
    },
    { prompt: 'Work on my repository', reply: { ...answer, kind: 'coding' } },
  )
  const prior = Array.from({ length: 12 }, (_, index) => chat({ updated: index }))
  prior[1].documents = [{ turn: 0, text: 'Existing version 2 draft' }]
  prior[2].documents = [{ turn: 0, text: 'Existing version 3 draft', versions: [version()] }]
  prior[3].file = { name: 'Notes.md', original: 'Original text', text: 'Existing version 4 draft' }
  prior[4].source = { text: 'Existing version 5 attachment', scope: 'selection' }
  const versions = [
    version({ text: '🧪'.repeat(50000), updated: 19, reason: 'revision' }),
    version({ text: '', updated: 18, reason: 'restore' }),
    version({ text: 'Kept order at the same millisecond\r\n\0\ud800 ', updated: 18 }),
    ...Array.from({ length: 7 }, (_, index) => version({ updated: 6 - index })),
  ]
  const latest = chat({
    updated: 20,
    draft: atLimit(4000),
    messageUpdated: 8.64e15,
    turns,
    documents: [
      { turn: turns.length - 1, text: '🧪'.repeat(50000), versions },
      { turn: 0, text: '', versions: [], edited: 0 },
      { turn: 2, text: '  Saved edit\r\n\t\0\ud800 ' },
    ],
    file: { name: 'Agenda.md', original: '# Agenda\n', text: '# Updated agenda\n' },
    source: { text: ' Frozen selection\r\n\t🧪 ', scope: 'selection' },
  })
  const fileChat = chat({
    updated: 21,
    turns: [],
    file: {
      name: 'F'.repeat(255),
      original: atLimit(99999) + '\0',
      text: ' Local edit\r\n\t\0\ud800 ',
      versions,
      edited: 8.64e15,
    },
  })
  try {
    await prepare(context)
    const [page, oldTab] = await Promise.all([chatPage(context), chatPage(context)])
    await writeRaw(
      oldTab,
      prior.filter((item) => !item.documents && !item.file && !item.source),
      1,
    )
    await writeRaw(oldTab, [prior[1]], 2)
    await writeRaw(oldTab, [prior[2]], 3)
    await writeRaw(oldTab, [prior[3]], 4)
    await writeRaw(oldTab, [prior[4]], 5)
    assert.deepEqual(await list(page), prior.toReversed())
    assert.equal(await write(page, latest), true)
    assert.equal(await write(page, fileChat), true)
    await assert.rejects(writeRaw(oldTab, [{ ...prior[0], updated: 22 }], 1), /VersionError/)
    const downgraded = { ...latest, documents: latest.documents.map(({ turn, text }) => ({ turn, text })) }
    await assert.rejects(writeRaw(oldTab, [downgraded], 2), /VersionError/)
    const { file: _file, ...withoutFile } = fileChat
    await assert.rejects(writeRaw(oldTab, [{ ...withoutFile, updated: 22 }], 3), /VersionError/)
    const { source: _source, ...withoutSource } = latest
    const oldTurns = latest.turns.map(({ prompt, reply }) => ({ prompt, reply }))
    await assert.rejects(
      writeRaw(oldTab, [{ ...withoutSource, turns: oldTurns, updated: 22 }], 4),
      /VersionError/,
    )
    const { edited: _edited, ...staleFile } = fileChat.file
    await assert.rejects(writeRaw(oldTab, [{ ...fileChat, file: staleFile, updated: 22 }], 5), /VersionError/)
    await context.close()
    context = await open()
    await prepare(context)
    const reopened = await chatPage(context)
    assert.deepEqual(await list(reopened), [fileChat, latest, ...prior.toReversed()])
    const upgraded = { ...prior[0], updated: 22, documents: [{ turn: 0, text: 'Edited legacy answer' }] }
    assert.equal(await write(reopened, upgraded, prior[0]), true)
    const upgradedDocument = {
      ...prior[1],
      updated: 23,
      documents: [{ ...prior[1].documents[0], versions: [version()] }],
    }
    assert.equal(await write(reopened, upgradedDocument, prior[1]), true)
    assert.deepEqual(await list(reopened), [
      upgradedDocument,
      upgraded,
      fileChat,
      latest,
      ...prior.slice(2).toReversed(),
    ])
  } finally {
    await context.close()
  }
})

test('compares the complete chat revision and resolves competing edits or deletes across tabs', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const [first, second] = await Promise.all([chatPage(context), chatPage(context)])
  const initial = chat()
  const other = chat()
  const a = { ...initial, updated: 2, draft: 'First tab' }
  const b = { ...initial, updated: 2, draft: 'Second tab' }
  assert.deepEqual(await Promise.all([write(first, initial), write(second, other)]), [true, true])
  assert.equal(await write(second, a), false)
  assert.equal(await write(second, { ...a, id: other.id }, initial), false)
  assert.equal(await write(second, initial, initial), false)
  assert.equal(await write(second, { ...initial, updated: 0 }, initial), false)
  assert.equal(await write(second, a, { ...initial, turns: [] }), false)
  assert.equal(await remove(first, { ...initial, draft: 'Different draft' }), false)

  // Object property order can differ when a caller rebuilds the same revision.
  const same = { turns: initial.turns, draft: initial.draft, updated: initial.updated, id: initial.id }
  const winners = await Promise.all([write(first, a, initial), write(second, b, same)])
  assert.equal(winners.filter(Boolean).length, 1)
  const [winner, loser] = winners[0] ? [a, b] : [b, a]
  assert.deepEqual(await list(second), [winner, other])
  assert.equal(await remove(second, loser), false)
  assert.equal(await remove(second, initial), false)
  const nestedMismatch = { ...winner, turns: [{ ...exchange, reply: { ...answer, text: 'Changed reply' } }] }
  assert.equal(await remove(second, nestedMismatch), false)

  const newest = { ...winner, updated: 3, draft: 'New edit' }
  const race = await Promise.all([write(first, newest, winner), remove(second, winner)])
  assert.equal(race.filter(Boolean).length, 1)
  if (race[0]) {
    assert.deepEqual(await list(second), [newest, other])
    assert.equal(await remove(second, newest), true)
  }
  assert.deepEqual(await list(first), [other])
  assert.equal(await write(second, newest, winner), false)
  assert.equal(await remove(second, winner), false)
})

test('includes draft versions and their ordering in exact write and delete revision checks', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const [first, second] = await Promise.all([chatPage(context), chatPage(context)])
  const base = chat({ turns: [exchange, { ...exchange, prompt: 'Keep this follow-up' }] })
  assert.equal(await write(first, { ...base, documents: undefined }), true)
  assert.deepEqual(await list(first), [base])

  const documents = [
    {
      turn: 1,
      text: 'Second answer draft',
      versions: [version({ text: 'Newer' }), version({ text: 'Older' })],
    },
    { turn: 0, text: '' },
  ]
  const withDocuments = { ...base, updated: 2, documents }
  assert.equal(await write(first, withDocuments, base), true)
  const update = {
    ...withDocuments,
    updated: 3,
    documents: [
      { ...documents[0], versions: [version({ updated: 2 }), ...documents[0].versions] },
      documents[1],
    ],
  }
  const competitor = {
    ...update,
    documents: [
      { ...documents[0], versions: [version({ updated: 2, reason: 'restore' }), ...documents[0].versions] },
      documents[1],
    ],
  }
  const missing = { ...base, updated: 2 }
  const reordered = { ...withDocuments, documents: documents.toReversed() }
  const reorderedVersions = {
    ...withDocuments,
    documents: [{ ...documents[0], versions: documents[0].versions.toReversed() }, documents[1]],
  }
  const missingVersions = {
    ...withDocuments,
    documents: [{ turn: 1, text: documents[0].text }, documents[1]],
  }
  for (const stale of [
    missing,
    reordered,
    reorderedVersions,
    missingVersions,
    { ...withDocuments, documents: [] },
  ]) {
    assert.equal(await write(second, update, stale), false)
    assert.equal(await remove(second, stale), false)
  }

  const written = await Promise.all([
    write(first, update, withDocuments),
    write(second, competitor, withDocuments),
  ])
  assert.equal(written.filter(Boolean).length, 1)
  const [current, stale] = written[0] ? [update, competitor] : [competitor, update]
  assert.deepEqual(await list(second), [current])
  assert.equal(await remove(second, stale), false)
  assert.equal(await remove(second, current), true)
  assert.deepEqual(await list(first), [])
})

test('includes local files and their histories in transactional write and delete checks', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const [first, second] = await Promise.all([chatPage(context), chatPage(context)])
  const base = chat({ turns: [] })
  const file = { name: 'Notes', original: '', text: 'Current draft', versions: [version()] }
  const initial = { ...base, file }
  assert.equal(await write(first, initial), true)
  const a = { ...initial, updated: 2, file: { ...file, text: 'First edit' } }
  const b = { ...initial, updated: 2, file: { ...file, text: 'Second edit' } }
  for (const stale of [
    base,
    { ...initial, file: { ...file, name: 'Other notes' } },
    { ...initial, file: { ...file, original: 'Different source' } },
    { ...initial, file: { ...file, text: 'Different text' } },
    { ...initial, file: { ...file, versions: [version({ reason: 'restore' })] } },
  ]) {
    assert.equal(await write(second, a, stale), false)
    assert.equal(await remove(second, stale), false)
  }
  const written = await Promise.all([write(first, a, initial), write(second, b, initial)])
  assert.equal(written.filter(Boolean).length, 1)
  const [current, stale] = written[0] ? [a, b] : [b, a]
  assert.deepEqual(await list(second), [current])
  assert.equal(await remove(second, stale), false)
  assert.equal(await remove(second, current), true)
  assert.deepEqual(await list(first), [])
})

test('snapshots attachments and compares pending and sent sources independently across tabs', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const [first, second] = await Promise.all([chatPage(context), chatPage(context)])
  const source = { text: 'Pending source', scope: 'draft' }
  const sent = { ...exchange, source: { text: 'A past selection', scope: 'selection' } }
  const base = chat({ draft: 'Review this', source, turns: [sent, exchange] })
  assert.equal(
    await first.evaluate(async (value) => {
      const saved = chatStore.writeChat(value)
      value.source.text = 'Later edit'
      value.turns[0].source.text = 'Later change to sent source'
      return saved
    }, base),
    true,
  )
  assert.deepEqual(await list(second), [base])

  const a = { ...base, updated: 2, source: { ...source, text: 'First selection', scope: 'selection' } }
  const b = { ...base, updated: 2, source: { ...source, text: 'Second selection', scope: 'selection' } }
  for (const stale of [
    { ...base, source: undefined },
    { ...base, source: { ...source, scope: 'selection' } },
    { ...base, turns: [exchange, exchange] },
    { ...base, turns: [{ ...sent, source: { ...sent.source, text: 'Changed sent text' } }, exchange] },
  ]) {
    assert.equal(await write(second, a, stale), false)
    assert.equal(await remove(second, stale), false)
  }

  const written = await Promise.all([write(first, a, base), write(second, b, base)])
  assert.equal(written.filter(Boolean).length, 1)
  const [current, stale] = written[0] ? [a, b] : [b, a]
  assert.deepEqual(await list(first), [current])
  assert.equal(await remove(second, stale), false)

  const posted = { prompt: current.draft, reply: answer, source: current.source }
  const cleared = { ...current, updated: 3, draft: '', source: undefined, turns: [...current.turns, posted] }
  assert.equal(await write(second, cleared, current), true)
  const { source: _source, ...saved } = cleared
  assert.deepEqual(await list(first), [saved])
  const next = { ...saved, updated: 4, turns: [...saved.turns, { ...exchange, source: undefined }] }
  assert.equal(await write(first, next, saved), true)
  assert.deepEqual(await list(second), [{ ...next, turns: [...saved.turns, exchange] }])
})

test('compares each edit timestamp across tabs and omits undefined timestamps', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const [first, second] = await Promise.all([chatPage(context), chatPage(context)])
  const document = { turn: 0, text: 'Answer draft', versions: [version()] }
  const file = { name: 'Notes.md', original: '', text: 'File draft', versions: [version()] }
  const base = chat({ draft: 'Message draft', documents: [document], file })
  const omitted = {
    ...base,
    messageUpdated: undefined,
    documents: [{ ...document, edited: undefined }],
    file: { ...file, edited: undefined },
  }
  assert.equal(await write(first, omitted), true)
  assert.deepEqual(await list(second), [base])

  const stamped = {
    ...base,
    updated: 2,
    messageUpdated: 0,
    documents: [{ ...document, edited: 0 }],
    file: { ...file, edited: 0 },
  }
  assert.equal(await write(first, stamped, omitted), true)
  const a = { ...stamped, updated: 3, documents: [{ ...document, edited: 1 }] }
  const b = { ...stamped, updated: 3, file: { ...file, edited: 1 } }
  for (const stale of [
    { ...stamped, messageUpdated: undefined },
    { ...stamped, messageUpdated: 1 },
    { ...stamped, documents: [{ ...document, edited: 1 }] },
    { ...stamped, file: { ...file, edited: 1 } },
  ]) {
    assert.equal(await write(second, a, stale), false)
    assert.equal(await remove(second, stale), false)
  }
  const winners = await Promise.all([write(first, a, stamped), write(second, b, stamped)])
  assert.equal(winners.filter(Boolean).length, 1)
  const [current, stale] = winners[0] ? [a, b] : [b, a]
  assert.deepEqual(await list(second), [current])
  assert.equal(await remove(second, stale), false)
  assert.equal(await write(second, { ...omitted, updated: 4 }, current), true)
  assert.deepEqual(await list(first), [{ ...base, updated: 4 }])
  assert.equal(await remove(first, { ...omitted, updated: 4 }), true)
})

test('rejects malformed chats and reports storage failures without changing prior data', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const page = await chatPage(context)
  const base = chat({ turns: [exchange, exchange] })
  const replyWith = (partial) => ({ ...base, turns: [{ ...exchange, reply: { ...answer, ...partial } }] })
  const withVersions = (versions) => ({ ...base, documents: [{ turn: 0, text: '', versions }] })
  const file = (extra) => ({ name: 'Notes.md', original: '', text: '', ...extra })
  const routine = { kind: 'routine', name: 'Routine', fields: ['One', 'Two'], instructions: 'Write a memo.' }
  const source = { text: 'Attached draft', scope: 'draft' }
  const invalidSources = [
    null,
    [],
    { text: source.text },
    { ...source, scope: 'file' },
    { ...source, text: false },
    { ...source, text: ' \t\r\n ' },
    { ...source, text: '🧪'.repeat(50000) + 'x' },
    { ...source, text: 'Unpaired \ud800' },
    { ...source, text: 'NUL\0' },
    { ...source, text: 'Vertical tab\u000b' },
    { ...source, text: 'Form feed\u000c' },
    { ...source, text: 'Unit separator\u001f' },
    { ...source, name: 'Notes.md' },
    { ...source, path: 'local.md' },
  ]
  const invalidTimestamps = [
    null,
    false,
    '1',
    -1,
    0.5,
    NaN,
    Infinity,
    8.64e15 + 1,
    Number.MAX_SAFE_INTEGER + 1,
  ]
  for (const malformed of [
    { ...base, id: '11111111-1111-1111-8111-111111111111' },
    { ...base, updated: Number.MAX_SAFE_INTEGER + 1 },
    { ...base, extra: true },
    { ...base, draft: 'x'.repeat(4001) },
    { ...base, draft: '\ud800' },
    { ...base, turns: Array(1) },
    { ...base, turns: [{ ...exchange, prompt: ' ' }] },
    { ...base, turns: [{ ...exchange, prompt: 'x'.repeat(4001) }] },
    { ...base, documents: null },
    { ...base, documents: {} },
    { ...base, documents: Array(1) },
    { ...base, documents: [{ turn: -1, text: '' }] },
    { ...base, documents: [{ turn: 0.5, text: '' }] },
    { ...base, documents: [{ turn: 2, text: '' }] },
    { ...base, documents: [{ turn: '0', text: '' }] },
    { ...base, documents: [{ turn: 0, text: false }] },
    { ...base, documents: [{ turn: 0, text: '', extra: true }] },
    {
      ...base,
      documents: [
        { turn: 0, text: '' },
        { turn: 0, text: 'duplicate' },
      ],
    },
    { ...base, documents: [{ turn: 0, text: '🧪'.repeat(50000) + 'x' }] },
    withVersions(null),
    withVersions({}),
    withVersions(Array(1)),
    withVersions(Array(11).fill(version())),
    withVersions([version(), version({ updated: 2 })]),
    withVersions([version({ updated: -1 })]),
    withVersions([version({ updated: 1.5 })]),
    withVersions([version({ updated: Number.MAX_SAFE_INTEGER + 1 })]),
    withVersions([version({ reason: 'automatic' })]),
    withVersions([version({ text: 0 })]),
    withVersions([version({ text: '🧪'.repeat(50000) + 'x' })]),
    withVersions([version({ extra: true })]),
    ...[
      null,
      [],
      { name: 'Missing fields' },
      file({ name: ' \t ' }),
      file({ name: '🧪'.repeat(128) }),
      file({ name: 'dir/Notes.md' }),
      file({ name: 'dir\\Notes.md' }),
      file({ name: 'dir:Notes.md' }),
      file({ name: 'Notes\n.md' }),
      file({ name: 'Notes\u2028.md' }),
      file({ name: 'Notes\u202e.md' }),
      file({ name: 'Notes\uD800.md' }),
      file({ original: null }),
      file({ original: 'Notes\uD800' }),
      file({ original: '🧪'.repeat(50000) + 'x' }),
      file({ text: 0 }),
      file({ text: '🧪'.repeat(50000) + 'x' }),
      file({ versions: null }),
      file({ versions: [version({ reason: 'automatic' })] }),
      file({ versions: [version(), version({ updated: 2 })] }),
      file({ versions: Array(11).fill(version()) }),
      file({ path: 'local.md' }),
    ].map((value) => ({ ...base, file: value })),
    ...invalidSources.flatMap((value) => [
      { ...base, source: value },
      { ...base, turns: [{ ...exchange, source: value }] },
    ]),
    ...invalidTimestamps.flatMap((value) => [
      { ...base, messageUpdated: value },
      { ...base, documents: [{ turn: 0, text: '', edited: value }] },
      { ...base, file: file({ edited: value }) },
    ]),
    replyWith({ text: '' }),
    replyWith({ text: 'x'.repeat(8001) }),
    replyWith({ instructions: 'Unexpected instruction' }),
    replyWith({ kind: 'coding', name: 'Unexpected name' }),
    replyWith({ kind: 'app', name: 'App', fields: ['Unexpected field'], instructions: 'Build a tool.' }),
    replyWith({ kind: 'app', name: 'App', instructions: 'x'.repeat(2401) }),
    replyWith({ ...routine, instructions: 'x'.repeat(2001) }),
    replyWith({ ...routine, name: 'x'.repeat(49) }),
    replyWith({ ...routine, name: 'New\nLine' }),
    replyWith({ ...routine, fields: [] }),
    replyWith({ ...routine, fields: ['x'.repeat(61)] }),
    replyWith({ ...routine, fields: ['One', ' ONE '] }),
    replyWith({ ...routine, fields: ['A', 'B', 'C', 'D', 'E', 'F', 'G'] }),
  ])
    await assert.rejects(write(page, malformed), /Invalid Relay chat/)
  assert.deepEqual(await list(page), [])
  assert.equal(await write(page, base), true)
  await assert.rejects(write(page, { ...base, updated: 2 }, { ...base, draft: '\0' }), /Invalid Relay chat/)
  await assert.rejects(remove(page, { ...base, draft: '\0' }), /Invalid Relay chat/)

  await assert.rejects(
    page.evaluate(async (value) => {
      const original = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (...args) {
        const request = original.apply(this, args)
        request.addEventListener('success', () => this.transaction.abort())
        return request
      }
      try {
        await chatStore.writeChat({ ...value, updated: 2 }, value)
      } finally {
        IDBObjectStore.prototype.put = original
      }
    }, base),
    /Relay chat storage was interrupted|AbortError/,
  )
  assert.deepEqual(await list(page), [base])

  const corrupt = chat()
  const corruptFile = chat({ turns: [] })
  const corruptSource = chat()
  const corruptEdited = chat()
  await writeRaw(page, [
    { ...corrupt, documents: [{ turn: 0, text: '', versions: [version({ reason: false })] }] },
    { ...corruptFile, file: file({ original: '\ud800' }) },
    { ...corruptSource, turns: [{ ...exchange, source: { ...source, name: 'Private name' } }] },
    { ...corruptEdited, documents: [{ turn: 0, text: '', edited: 8.64e15 + 1 }] },
  ])
  await assert.rejects(list(page), /saved Relay chat could not be read/)
  await assert.rejects(write(page, corrupt), /saved Relay chat could not be read/)
  await assert.rejects(remove(page, corrupt), /saved Relay chat could not be read/)
  await assert.rejects(write(page, corruptFile), /saved Relay chat could not be read/)
  await assert.rejects(remove(page, corruptFile), /saved Relay chat could not be read/)
  await assert.rejects(write(page, corruptSource), /saved Relay chat could not be read/)
  await assert.rejects(remove(page, corruptSource), /saved Relay chat could not be read/)
  await assert.rejects(write(page, corruptEdited), /saved Relay chat could not be read/)
  await assert.rejects(remove(page, corruptEdited), /saved Relay chat could not be read/)
  await page.evaluate(() =>
    Object.defineProperty(window, 'indexedDB', {
      get: () => {
        throw new DOMException('Storage denied', 'SecurityError')
      },
    }),
  )
  await assert.rejects(list(page), /Storage denied/)
  await assert.rejects(write(page, chat()), /Storage denied/)
  await assert.rejects(remove(page, base), /Storage denied/)
})

test('pending revisions and attachment origins are bound to the saved chat and exact draft', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const page = await chatPage(context)
  const text = 'Never change this. Revise this.'
  const review = {
    prompt: 'Use active voice.',
    source: 'Revise this.',
    start: text.indexOf('Revise'),
    selected: true,
    suggestion: 'Update this.',
  }
  const source = { text: review.source, scope: 'selection', origin: 0, offset: review.start }
  const document = { turn: 0, text, review }
  const base = chat({ source, documents: [document] })
  assert.ok(await write(page, base))
  assert.deepEqual(await list(page), [base])
  for (const patch of [
    { start: 0 },
    { start: -1 },
    { start: 1.1 },
    { source: 'Never change this.' },
    { selected: false },
    { suggestion: review.source },
    { prompt: '' },
    { source: '  ' },
  ]) {
    await assert.rejects(
      write(page, chat({ documents: [{ ...document, review: { ...review, ...patch } }] })),
      /Invalid Relay chat/,
    )
  }
  for (const patch of [
    { origin: 1 },
    { origin: 'file' },
    { origin: -1 },
    { offset: -1 },
    { offset: 2.5 },
    { scope: 'draft' },
  ]) {
    await assert.rejects(write(page, chat({ source: { ...source, ...patch } })), /Invalid Relay chat/)
  }
  assert.equal(
    await remove(page, {
      ...base,
      documents: [{ ...document, review: { ...review, prompt: 'Other request' } }],
    }),
    false,
  )
  assert.deepEqual(await list(page), [base])
})
