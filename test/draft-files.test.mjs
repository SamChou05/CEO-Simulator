import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/routines/draftFiles.ts', import.meta.url))],
  bundle: true,
  format: 'esm',
  write: false,
})
const { readDraftFile, draftCopyName, routineOutputName } = await import(
  'data:text/javascript,' + encodeURIComponent(outputFiles[0].text)
)

test('opens supported filenames regardless of extension case or browser MIME', async () => {
  const text = '## Résumé 👩🏾‍💻\r\n\tIndented\nThird line\rUnterminated'
  for (const name of ['Agenda.TXT', 'Meeting.notes.Md', 'Résumé.MARKDOWN']) {
    const file = new File([text], name, { type: 'application/octet-stream' })
    assert.deepEqual(await readDraftFile(file), { name, text })
  }
  assert.deepEqual(await readDraftFile(new File([], 'Empty.txt')), { name: 'Empty.txt', text: '' })
})

test('strips one UTF-8 BOM and preserves later BOMs and the original newline sequence', async () => {
  const bom = new Uint8Array([0xef, 0xbb, 0xbf])
  const name = 'BOM.md'
  const text = 'First\r\n\ufeffSecond\rThird\n'
  assert.deepEqual(await readDraftFile(new File([bom, text], name)), { name, text })
  assert.deepEqual(await readDraftFile(new File([bom, bom], name)), { name, text: '\ufeff' })
  assert.deepEqual(await readDraftFile(new File([bom], name)), { name, text: '' })
})

test('rejects invalid names and unsupported extensions before reading bytes', async () => {
  const unreadable = { size: 1, arrayBuffer: () => assert.fail('Unexpected file read') }
  for (const name of [
    '',
    '  ',
    'draft',
    'draft.pdf',
    'draft.md.app',
    'draft.mdx',
    'draft.txt\n',
    'dir/draft.md',
    'dir\\draft.md',
    'dir:draft.md',
    'a\u009f.txt',
    'a\u2066.txt',
    'a\ud800.txt',
    'a\u2028.txt',
    'x'.repeat(252) + '.txt',
  ]) {
    await assert.rejects(readDraftFile({ ...unreadable, name }), /plain filename|Choose one/)
  }
  const name = 'x'.repeat(251) + '.txt'
  assert.deepEqual(await readDraftFile(new File(['text'], name)), { name, text: 'text' })
})

test('checks the advertised byte count before reading and the actual count before decoding', async () => {
  const name = 'draft.txt'
  let read = false
  await assert.rejects(
    readDraftFile({
      name,
      size: 300_004,
      arrayBuffer: () => {
        read = true
      },
    }),
    /too large/,
  )
  assert.equal(read, false)
  await assert.rejects(
    readDraftFile({
      name,
      size: 0,
      arrayBuffer: async () => new ArrayBuffer(300_004),
    }),
    /too large/,
  )
  await assert.rejects(
    readDraftFile({
      name,
      size: 25,
      arrayBuffer: async () => new ArrayBuffer(1),
    }),
    /couldn’t read/,
  )
  await assert.rejects(
    readDraftFile({ name, size: NaN, arrayBuffer: () => assert.fail('Unexpected read') }),
    /couldn’t read/,
  )
})

test('enforces the UTF-16 limit independently of the UTF-8 byte limit', async () => {
  const name = 'draft.txt'
  const maxBytes = '界'.repeat(100_000)
  const bom = new Uint8Array([0xef, 0xbb, 0xbf])
  assert.deepEqual(await readDraftFile(new File([bom, maxBytes], name)), { name, text: maxBytes })
  const exactUnits = '😀'.repeat(50_000)
  assert.equal((await readDraftFile(new File([exactUnits], name))).text, exactUnits)
  for (const text of ['a'.repeat(100_001), exactUnits + 'x']) {
    await assert.rejects(readDraftFile(new File([text], name)), /100,000 characters/)
  }
})

test('rejects malformed UTF-8 and binary controls without exposing the read error', async () => {
  const name = 'draft.md'
  for (const bytes of [
    [0xc0, 0xaf],
    [0xff, 0xfe, 0x41, 0x00],
    [0xed, 0xa0, 0x80],
    [0xf0, 0x9f, 0x98],
  ]) {
    await assert.rejects(readDraftFile(new File([new Uint8Array(bytes)], name)), /valid UTF-8/)
  }
  for (const text of ['a\u0000b', '\u001ba', 'a\u007fb', 'a\u008eb']) {
    await assert.rejects(readDraftFile(new File([text], name)), /binary data|control characters/)
  }
  await assert.rejects(
    readDraftFile({
      name,
      size: 20,
      arrayBuffer: async () => {
        throw new Error('Removed from a private folder')
      },
    }),
    { message: 'Relay couldn’t read this file. Choose it again or try another file.' },
  )
})

test('names copies using a safe basename and the intended format', () => {
  assert.equal(draftCopyName('agenda.md'), 'agenda-copy.md')
  assert.equal(draftCopyName(' Meeting.notes.MARKDOWN '), 'Meeting.notes-copy.md')
  assert.equal(draftCopyName('Résumé.TXT'), 'Résumé-copy.txt')
  assert.equal(draftCopyName('Untitled plan'), 'Untitled plan-copy.txt')
  assert.equal(draftCopyName('../private/agenda.md'), 'agenda-copy.md')
  assert.equal(draftCopyName('C:\\private\\agenda.md'), 'agenda-copy.md')
  assert.equal(draftCopyName('...'), 'draft-copy.txt')
  assert.equal(draftCopyName(' ?:*\u0000\u202e .md'), 'draft-copy.md')
  for (const name of ['Leading\udc00notes.md', 'Plan:\tJuly?.md', '  .hidden.txt', 'Résumé 👩🏾‍💻']) {
    const copy = draftCopyName(name)
    assert.ok(copy.isWellFormed())
    assert.doesNotMatch(copy, /^[.\s]|[/\\:\p{Cc}\p{Bidi_Control}]/u)
  }
})

test('limits the entire copy name without splitting surrogate pairs or leaving trailing whitespace', () => {
  assert.equal(draftCopyName('界'.repeat(220) + '.md'), '界'.repeat(192) + '-copy.md')
  const stem = 'x'.repeat(191)
  assert.equal(draftCopyName(stem + '😀 later.md'), stem + '-copy.md')
  assert.equal(draftCopyName(stem + '  later.md'), stem + '-copy.md')
  assert.equal(draftCopyName('😀'.repeat(120) + '.markdown'), '😀'.repeat(96) + '-copy.md')
  assert.equal(draftCopyName('z'.repeat(200)).length, 200)
})

test('suggests routine output filenames from the title and its text format', () => {
  assert.equal(routineOutputName('  Quarterly review  '), 'Quarterly review.md')
  assert.equal(routineOutputName('  Résumé.TXT  '), 'Résumé.txt')
  assert.equal(routineOutputName('Résumé.MARKDOWN'), 'Résumé.md')
  assert.equal(routineOutputName('Résumé.pdf'), 'Résumé.md')
  assert.equal(routineOutputName('Release 2.1'), 'Release 2.1.md')
  assert.equal(routineOutputName(''), 'Relay output.md')
  assert.equal(routineOutputName('.txt'), 'Relay output.txt')
  assert.equal(routineOutputName('... : / \\ \u202e .md'), 'Relay output.md')
})

test('sanitizes routine output titles without dropping earlier title segments', () => {
  const name = routineOutputName('..Annual / Résumé\\計画:\nNotes\u202e\ud800?.txt')
  assert.ok(name.isWellFormed())
  assert.doesNotMatch(name, /^[.\s]|[/\\:*?"<>|\p{Cc}\p{Bidi_Control}\u2028\u2029]/u)
  assert.match(name, /^Annual.*Résumé.*計画.*Notes\.txt$/u)
})

test('bounds routine output names in UTF-16 and UTF-8 without splitting Unicode', () => {
  for (const [title, expected] of [
    ['x'.repeat(250), 'x'.repeat(197) + '.md'],
    ['界'.repeat(120), '界'.repeat(84) + '.md'],
    ['😀'.repeat(100) + '.txt', '😀'.repeat(62) + '.txt'],
    ['x'.repeat(196) + '😀.md', 'x'.repeat(196) + '.md'],
  ]) {
    const name = routineOutputName(title)
    assert.equal(name, expected)
    assert.ok(name.isWellFormed())
    assert.ok(name.length <= 200)
    assert.ok(Buffer.byteLength(name) <= 255)
  }
})
