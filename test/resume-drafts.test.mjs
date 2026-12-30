import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/routines/resumeDrafts.ts', import.meta.url))],
  bundle: true,
  format: 'esm',
  write: false,
})
const { resumeDrafts } = await import('data:text/javascript,' + encodeURIComponent(outputFiles[0].text))

const reply = {
  text: 'An old reply, before local edits.',
  kind: 'answer',
  name: '',
  fields: [],
  instructions: '',
}
const turn = (prompt, source) => ({ prompt, reply, ...(source && { source }) })
const chat = (id, extra) => ({ id, updated: 1, draft: '', turns: [], ...extra })

test('returns distinct targets for edited answers, a working file and an unsent message', () => {
  const first = chat('alpha', {
    updated: 60,
    messageUpdated: 58,
    draft: '  New question\r\nNext line  ',
    source: { scope: 'selection', text: 'Private selected text' },
    turns: [turn('First prompt'), turn('  Own\t second\n prompt  ')],
    documents: [
      { turn: 0, text: '  Original working text\r\n', edited: 17 },
      { turn: 1, text: '', edited: 51 },
    ],
    file: { name: 'Local  agenda.md', original: 'Original file', text: '  File draft\r\n', edited: 19 },
  })
  const snapshot = structuredClone(first)
  const drafts = resumeDrafts([first])
  assert.deepEqual(drafts, [
    {
      id: 'alpha:message',
      chatId: 'alpha',
      target: 'message',
      title: 'Local agenda.md',
      text: first.draft,
      updated: 58,
      attached: true,
    },
    {
      id: 'alpha:1',
      chatId: 'alpha',
      target: 1,
      title: 'Own second prompt',
      text: '',
      updated: 51,
      attached: false,
    },
    {
      id: 'alpha:file',
      chatId: 'alpha',
      target: 'file',
      title: 'Local agenda.md',
      text: first.file.text,
      updated: 19,
      attached: false,
    },
    {
      id: 'alpha:0',
      chatId: 'alpha',
      target: 0,
      title: 'First prompt',
      text: first.documents[0].text,
      updated: 17,
      attached: false,
    },
  ])
  assert.deepEqual(first, snapshot)
})

test('uses per-draft timestamps across chats with a fallback for legacy rows', () => {
  const newerChat = chat('later', {
    updated: 100,
    draft: 'Message text',
    messageUpdated: 4,
    turns: [turn('Conversation title')],
    documents: [{ turn: 0, text: 'Old work', edited: 0 }],
    file: { name: 'notes.txt', original: '', text: 'File work', edited: 15 },
  })
  const olderChat = chat('earlier', {
    updated: 30,
    draft: 'Continuing work',
    turns: [turn('Older title')],
    documents: [{ turn: 0, text: 'Legacy draft' }],
  })
  assert.deepEqual(
    resumeDrafts([newerChat, olderChat]).map(({ id, updated }) => [id, updated]),
    [
      ['earlier:message', 30],
      ['earlier:0', 30],
      ['later:file', 15],
      ['later:message', 4],
      ['later:0', 0],
    ],
  )
})

test('legacy timestamp ties prefer the message, reverse document order and then the file', () => {
  const old = chat('legacy', {
    updated: 20,
    draft: 'Keep working',
    turns: [turn('First'), turn('Second'), turn('Third')],
    documents: [
      { turn: 2, text: 'Third answer' },
      { turn: 0, text: 'Most recently edited' },
    ],
    file: { name: 'File.txt', original: '', text: '' },
  })
  assert.deepEqual(
    resumeDrafts([old]).map(({ target }) => target),
    ['message', 0, 2, 'file'],
  )
})

test('keeps attachment-only messages visible without exposing attachment content or creating sent rows', () => {
  const pending = {
    scope: 'draft',
    get text() {
      assert.fail('Opened a pending attachment for display')
    },
  }
  const sent = {
    ...turn('Already sent'),
    get source() {
      assert.fail('Opened a sent attachment for display')
    },
  }
  const rows = resumeDrafts([
    chat('empty'),
    chat('blank', { draft: ' \r\n\t', turns: [sent] }),
    chat('pending', { draft: ' \t', source: pending }),
  ])
  assert.deepEqual(rows, [
    {
      id: 'pending:message',
      chatId: 'pending',
      target: 'message',
      title: 'Untitled chat',
      text: ' \t',
      updated: 1,
      attached: true,
    },
  ])
})

test('uses the first prompt or current message for titles and truncates without splitting surrogates', () => {
  const first = chat('first', {
    draft: 'A follow-up',
    turns: [turn(' First\n prompt '), turn('Latest prompt')],
  })
  const second = chat('second', { draft: 'a'.repeat(98) + '😀  end' })
  const [a, b] = resumeDrafts([first, second])
  assert.equal(a.title, 'First prompt')
  assert.equal(b.title, 'a'.repeat(98) + '…')
  assert.equal(b.text, second.draft)
  assert.ok(b.title.isWellFormed())
  assert.ok(b.title.length <= 100)
})

test('IDs stay stable as text and timestamps change and distinguish matching targets in different chats', () => {
  const make = (id, updated, text) =>
    chat(id, {
      updated,
      draft: text,
      turns: [turn('Answer')],
      documents: [{ turn: 0, text, edited: updated }],
      file: { name: 'Notes.md', text, original: '' },
    })
  const first = resumeDrafts([make('one', 1, 'First'), make('two', 2, 'Second')]).map((draft) => draft.id)
  const later = resumeDrafts([make('two', 12, 'Third'), make('one', 13, 'Fourth')]).map((draft) => draft.id)
  assert.equal(new Set(first).size, 6)
  assert.deepEqual(first.sort(), later.sort())
})

test('mixes routine and app setups with chat drafts, keeping each setup UUID and its own timestamp', () => {
  const pending = chat('one', { draft: 'Unsent follow-up', updated: 15 })
  const routine = {
    id: 'one',
    updated: 16,
    setup: {
      prompt: 'Brief from office notes',
      routine: {
        name: '  Weekly\t brief ',
        instructions: 'Summarize decisions',
        fields: ['Client', 'Next steps'],
      },
      proposal: true,
      space: 'custom-35352a96-24c6-45dd-964d-45f46523e582',
    },
  }
  const app = {
    id: 'two',
    updated: 12,
    setup: { appName: 'Task tracker', prompt: 'Group open items by date' },
  }
  const drafts = resumeDrafts([pending], [app, routine])
  assert.deepEqual(
    drafts.map(({ target }) => target),
    ['routine', 'message', 'app'],
  )
  assert.deepEqual(drafts[0], {
    id: 'one:setup',
    chatId: 'one',
    target: 'routine',
    title: 'Weekly brief',
    text: 'Brief from office notes\n  Weekly\t brief \nSummarize decisions\nClient\nNext steps',
    updated: 16,
    attached: false,
  })
  assert.deepEqual(drafts[2], {
    id: 'two:setup',
    chatId: 'two',
    target: 'app',
    title: 'Task tracker',
    text: 'Group open items by date\nTask tracker',
    updated: 12,
    attached: false,
  })
  assert.equal(new Set(drafts.map(({ id }) => id)).size, 3)
})

test('includes every setup passed in and uses a prompt or setup-kind fallback for blank names', () => {
  const setups = [
    { id: 'blank-app', updated: 4, setup: { appName: '', prompt: '\t' } },
    { id: 'blank-routine', updated: 3, setup: { proposal: true, prompt: '' } },
    { id: 'app-prompt', updated: 2, setup: { appName: ' ', prompt: '  Plan\n events  ' } },
    { id: 'routine-prompt', updated: 1, setup: { prompt: 'Morning checklist' } },
  ]
  const drafts = resumeDrafts([], setups)
  assert.deepEqual(
    drafts.map(({ target, title }) => [target, title]),
    [
      ['app', 'Untitled app setup'],
      ['routine', 'Untitled routine setup'],
      ['app', 'Plan events'],
      ['routine', 'Morning checklist'],
    ],
  )
  const renamed = { ...setups[0], updated: 100, setup: { appName: 'New name', prompt: 'Edited prompt' } }
  assert.equal(resumeDrafts([], [renamed])[0].id, drafts[0].id)
})
