import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { frontendInstructions } from '../server/frontend-prompt.mjs'

const { outputFiles } = await build({
  stdin: {
    contents:
      "export * from './src/frontends/draftFields'; export { parseFrame } from './src/frontends/protocol'",
    resolveDir: fileURLToPath(new URL('..', import.meta.url)),
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
})
const { draftControls, matchDraftField, acceptsDraftField, parseFrame } = await import(
  'data:text/javascript,' + encodeURIComponent(outputFiles[0].text)
)

const node = (id, tag, props = {}, ...children) => ({ id, tag, props, children })
const input = (id, props = {}) => node(id, 'input', { onChange: true, ...props })
const controls = (...tree) =>
  draftControls(parseFrame(JSON.stringify({ tree, request: null }), { apis: [] }, false).tree)

test('extracts editable and static validated controls with local field values', () => {
  const fields = controls(
    node(
      1,
      'label',
      {},
      'Old label ',
      input(2, { 'aria-label': 'Client  name', value: 'Client A', maxLength: '16' }),
    ),
    node(
      3,
      'label',
      {},
      node(4, 'span', {}, 'Notes'),
      node(5, 'textarea', { onChange: true, defaultValue: 'One\nTwo' }),
    ),
    node(6, 'label', {}, input(7, { type: 'checkbox', defaultChecked: true }), ' Send follow-up'),
    node(8, 'input', { title: 'Displayed total', type: 'number', value: 12 }),
    input(9, { type: 'search', readOnly: true, 'aria-label': 'Old search' }),
    input(10, { disabled: true, placeholder: 'Placeholder' }),
    node(
      11,
      'fieldset',
      { disabled: true },
      node(12, 'legend', {}, input(13, { 'aria-label': 'Enable options', type: 'checkbox' })),
      input(14, { 'aria-label': 'Disabled by group', type: 'date' }),
    ),
  )
  assert.deepEqual(
    fields.map(({ id, label, kind, value, checked, maxLength, editable }) => [
      id,
      label,
      kind,
      value,
      checked,
      maxLength,
      editable,
    ]),
    [
      [2, 'Client name', 'text', 'Client A', undefined, 16, true],
      [5, 'Notes', 'textarea', 'One\nTwo', undefined, undefined, true],
      [7, 'Send follow-up', 'checkbox', '', true, undefined, true],
      [8, 'Displayed total', 'number', '12', undefined, undefined, false],
      [9, 'Old search', 'search', '', undefined, undefined, false],
      [10, '', 'text', '', undefined, undefined, false],
      [13, 'Enable options', 'checkbox', '', false, undefined, true],
      [14, 'Disabled by group', 'date', '', undefined, undefined, false],
    ],
  )
})

test('uses wrapping labels without copying option text, field values or sibling output into labels', () => {
  const [choice, notes, orphan] = controls(
    node(
      1,
      'label',
      {},
      node(2, 'span', {}, 'Region'),
      node(
        3,
        'select',
        { onChange: true, defaultValue: 'nw' },
        node(4, 'option', { value: 'nw' }, 'Private region'),
      ),
      node(5, 'span', {}, 'Private trailing output'),
    ),
    node(
      6,
      'label',
      {},
      node(7, 'span', { role: 'status' }, 'Private result'),
      node(8, 'span', { 'aria-hidden': 'true' }, '*'),
      'Notes',
      node(9, 'textarea', { onChange: true }, 'Private note'),
    ),
    node(10, 'section', {}, node(11, 'span', {}, 'Unrelated data'), input(12)),
  )
  assert.deepEqual([choice.label, notes.label, orphan.label], ['Region', 'Notes', ''])
  assert.deepEqual([choice.value, notes.value], ['nw', 'Private note'])
})

test('matches the same unique field after a reorder or a switch to a text area', () => {
  const [old, untouched] = controls(
    input(5, { 'aria-label': 'Client Name', value: 'Agency' }),
    input(6, { 'aria-label': 'Other field' }),
  )
  const [other, replacement] = controls(
    input(51, { 'aria-label': 'Other field' }),
    node(52, 'label', {}, 'client name ', node(53, 'textarea', { onChange: true, maxLength: 6 })),
  )
  assert.equal(old.key, replacement.key)
  assert.equal(untouched.key, other.key)
  assert.equal(matchDraftField(old, [other, replacement]), replacement)
  assert.equal(matchDraftField({ ...old, label: 'Company' }, [other, replacement]), undefined)
  assert.ok(acceptsDraftField(old, other))
})

test('duplicates and unnamed controls have distinct keys and require a manual mapping', () => {
  const [first, second, unnamed, alsoUnnamed] = controls(
    input(1, { 'aria-label': 'Notes', value: 'Keep' }),
    node(2, 'label', {}, 'notes ', node(3, 'textarea', { onChange: true })),
    input(4, { placeholder: 'Notes' }),
    input(5),
  )
  assert.equal(new Set([first, second, unnamed, alsoUnnamed].map(({ key }) => key)).size, 4)
  const [named] = controls(input(6, { 'aria-label': 'Notes' }))
  assert.equal(matchDraftField(named, [first, second, unnamed, alsoUnnamed]), undefined)
  assert.equal(matchDraftField(first, [named]), undefined)
  assert.equal(matchDraftField(unnamed, [alsoUnnamed]), undefined)
  assert.ok(acceptsDraftField(first, second))
  assert.ok(acceptsDraftField(first, unnamed))
  const [ambiguous, ambiguousSecond] = controls(node(7, 'label', {}, 'One caption', input(8), input(9)))
  assert.equal(ambiguous.label, '')
  assert.equal(ambiguousSecond.label, '')
})

test('refuses transfers whose value or kind the destination cannot preserve', () => {
  const [short, long, checked, disabled, range] = controls(
    input(1, { 'aria-label': 'Notes', maxLength: 3 }),
    node(2, 'textarea', { 'aria-label': 'Long notes', onChange: true }),
    input(3, { 'aria-label': 'Ready', type: 'checkbox' }),
    input(4, { 'aria-label': 'Notes', disabled: true }),
    input(5, { 'aria-label': 'Score', type: 'range', min: 0, max: 10 }),
  )
  const draft = { key: 'name:notes', label: 'Notes', kind: 'textarea', value: 'One\nTwo' }
  assert.ok(acceptsDraftField(draft, long))
  assert.equal(acceptsDraftField(draft, short), false)
  assert.equal(acceptsDraftField({ ...draft, value: 'a\nb' }, short), false)
  assert.ok(acceptsDraftField({ ...draft, value: 'Yes' }, short))
  assert.equal(acceptsDraftField({ ...draft, value: '😀😀' }, short), false)
  assert.equal(matchDraftField(draft, [short]), undefined)
  assert.equal(acceptsDraftField({ ...draft, value: 'Yes' }, disabled), false)
  assert.equal(acceptsDraftField(draft, checked), false)
  assert.equal(acceptsDraftField({ kind: 'checkbox', value: '' }, checked), false)
  assert.ok(acceptsDraftField({ kind: 'checkbox', value: '', checked: false }, checked))
  assert.equal(acceptsDraftField({ kind: 'range', value: '20' }, range), false)
})

test('selects only accept one enabled option with the same submitted value', () => {
  const [choice] = controls(
    node(
      1,
      'select',
      { 'aria-label': 'Status', onChange: true },
      node(2, 'option', { value: '', disabled: true }, 'Choose status'),
      node(3, 'option', { value: 'open' }, 'Open'),
      node(4, 'option', {}, '  Pending\n review '),
      node(5, 'option', { value: 'duplicate' }, 'First'),
      node(6, 'option', { value: 'duplicate' }, 'Second'),
    ),
  )
  assert.equal(choice.value, 'open')
  assert.deepEqual(choice.options, ['open', 'Pending review'])
  const field = { ...choice, value: 'Pending review' }
  assert.equal(matchDraftField(field, [choice]), choice)
  for (const value of ['', 'Open', 'duplicate', 'closed'])
    assert.equal(acceptsDraftField({ ...field, value }, choice), false)
  assert.equal(acceptsDraftField({ ...field, kind: 'text' }, choice), false)
})

test('frontend generation asks for stable accessible field labels across redesigns', () => {
  const instructions = frontendInstructions('custom-preview')
  assert.match(instructions, /clear, distinct, human-readable labels for editable fields/)
  assert.match(instructions, /keep each field's accessible label and input type for the same purpose/)
  assert.match(instructions, /Never include user-entered values, output text, or secrets in field labels/)
})
