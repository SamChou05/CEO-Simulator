import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/frontends/protocol.ts', import.meta.url))],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
})
const { parseFrame } = await import('data:text/javascript,' + encodeURIComponent(outputFiles[0].text))

const frame = { tree: ['Workspace'], request: null }
const read = (checkpoint) => parseFrame(JSON.stringify({ ...frame, checkpoint }), { apis: [] }, false)
const envelope = (records, root = []) => JSON.stringify({ version: 1, root, records })

test('passes through legacy and record checkpoints without reordering pairs or re-encoding values', () => {
  const checkpoint = envelope(
    [
      ['id:one', 'field', { text: 'First', labels: ['one', null] }],
      ['id', 'one:field', 0],
      ['id:one', 'hidden', false],
      ['id', 'field', ['Kept while filtered']],
      ['🧪'.repeat(64), 'x'.repeat(128), null],
    ],
    ['search', ['id', 'id:one']],
  )
  const recordOnly = '{"version":1,"root":[],"records":[["record","amount",-0]]}'
  for (const valid of ['["Legacy",{"count":1}]', checkpoint, recordOnly]) {
    assert.deepEqual(read(valid), { ...frame, checkpoint: valid })
  }
})

test('omits malformed record checkpoints while retaining the valid app frame', () => {
  const entries = [['r', 'label', 'First']]
  for (const invalid of [
    undefined,
    null,
    { version: 1, root: [], records: entries },
    '[]',
    '[malformed',
    JSON.stringify({ version: '1', root: [], records: entries }),
    JSON.stringify({ version: 2, root: [], records: entries }),
    JSON.stringify({ version: 1, records: entries }),
    JSON.stringify({ version: 1, root: [], records: entries, extra: [] }),
    envelope(entries, {}),
    envelope({ r: ['label', 'First'] }),
    envelope([]),
    envelope([null]),
    envelope([['r', 'label']]),
    envelope([['r', 'label', 'First', 'Extra']]),
    envelope([['', 'label', 0]]),
    envelope([['r', '', 0]]),
    envelope([[' r', 'label', 0]]),
    envelope([['r', 'label\n', 0]]),
    envelope([['🧪'.repeat(65), 'label', 0]]),
    envelope([['r', 'x'.repeat(129), 0]]),
    envelope([[1, 'label', 0]]),
    envelope([['r', {}, 0]]),
    envelope([...entries, ['r', 'other', 0], ['r', 'label', 'Second']]),
    '{"version":1,"root":[1e999],"records":[["r","label",0]]}',
    '{"version":1,"root":[],"records":[["r","label",{"__proto__":null}]]}',
    '{"version":1,"root":[],"records":[["r","label",' + '['.repeat(65) + '0' + ']'.repeat(65) + ']]}',
  ]) {
    assert.deepEqual(read(invalid), frame, JSON.stringify(invalid))
  }
})

test('enforces the checkpoint and frame size limits independently', () => {
  const build = (text) => envelope([['r', 'label', text]])
  const text = 'x'.repeat(131072 - build('').length)
  const exact = build(text)
  assert.equal(exact.length, 131072)
  assert.deepEqual(read(exact), { ...frame, checkpoint: exact })
  assert.deepEqual(read(build(text + 'x')), frame)
  assert.throws(
    () =>
      parseFrame(
        JSON.stringify({ ...frame, tree: ['x'.repeat(512000)], checkpoint: exact }),
        { apis: [] },
        false,
      ),
    /output is too large/,
  )
})

test('list markers allow text-only styles on a later render and reject image sources', () => {
  const render = (listStyle) =>
    parseFrame(
      JSON.stringify({
        tree: [{ tag: 'ul', id: 1, props: { style: { listStyle } }, children: [] }],
        request: null,
      }),
      { apis: [] },
      true,
    )
  for (const value of ['none', 'disc', 'decimal inside', 'square outside'])
    assert.equal(render(value).tree[0].props.style.listStyle, value)
  for (const value of [
    'url(https://example.invalid)',
    'none url(x)',
    'var(--marker)',
    'image-set("x")',
    'none; color:red',
    1,
    null,
  ])
    assert.throws(() => render(value), /Unsupported style/)
})
