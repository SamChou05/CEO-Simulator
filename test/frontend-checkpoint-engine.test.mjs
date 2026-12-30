import assert from 'node:assert/strict'
import test from 'node:test'
import { frontendPlugin } from '../scripts/frontend-plugin.mjs'
import { startEngine } from '../src/frontends/engine.mjs'

const plugin = frontendPlugin()
const libraryModule = plugin.load.call(
  { addWatchFile() {} },
  plugin.resolveId('virtual:relay-frontend-runtime'),
)
const library = JSON.parse(libraryModule.slice('export default '.length))
const sizeLimit = 131072
const failure = /workspace failed to render within its limits/

async function open(t, source) {
  const engine = await startEngine(source, library)
  t.after(() => engine.close())
  return (event) => JSON.parse(engine.dispatch(event))
}

const listApp = `
  let initializations = 0
  function Workspace({call, result}) {
    const [text, setText] = React.useState(() => { initializations++; return '' })
    const [items, add] = React.useReducer(
      (list, action) => [...list, { text: action, done: false }],
      null,
      () => { initializations++; return [] }
    )
    const count = React.useMemo(() => items.length, [items])
    return <main>
      <input value={text} onChange={event => setText(event.target.value)} />
      <button onClick={() => { add(text); setText('') }}>Add</button>
      <button onClick={() => call('commit', {count})}>Commit</button>
      <ul>{items.map((item, index) => <li key={index}>{item.text}</li>)}</ul>
      <p>{result?.ok ? result.data : 'No API response'}</p>
      <p>{String(initializations)}</p>
    </main>
  }
`

test('resumes a local list and form without replaying clicks, reducers, initializers or API results', async (t) => {
  const send = await open(t, listApp)
  const initial = send(null)
  const [text, add, commit] = initial.tree[0].children
  const change = (value) => send({ type: 'onChange', id: text.id, value })
  assert.deepEqual(JSON.parse(initial.checkpoint), ['', []])
  change('Initial task')
  const added = send({ type: 'onClick', id: add.id })
  assert.equal(added.request, null)
  const approvedRequest = send({ type: 'onClick', id: commit.id })
  assert.deepEqual(approvedRequest.request, { kind: 'api', id: 'commit', input: { count: 1 } })
  send({ type: 'result', value: { ok: true, data: 'Private API response' } })
  const draft = change('Next task')
  assert.deepEqual(JSON.parse(draft.checkpoint), ['Next task', [{ text: 'Initial task', done: false }]])
  assert.doesNotMatch(draft.checkpoint, /Private API response/)
  const fresh = await open(t, listApp)
  const resumed = fresh({ type: 'resume', checkpoint: draft.checkpoint })
  assert.equal(resumed.request, null)
  assert.equal(resumed.checkpoint, draft.checkpoint)
  const [restoredText, restoredAdd, , list, result, inits] = resumed.tree[0].children
  assert.equal(restoredText.props.value, 'Next task')
  assert.deepEqual(list.children[0].children, ['Initial task'])
  assert.deepEqual(result.children, ['No API response'])
  assert.deepEqual(inits.children, ['0'])
  const next = fresh({ type: 'onClick', id: restoredAdd.id })
  assert.deepEqual(JSON.parse(next.checkpoint), [
    '',
    [
      { text: 'Initial task', done: false },
      { text: 'Next task', done: false },
    ],
  ])
})

test('resume is first-dispatch-only and refuses malformed data or the wrong number of hooks', async (t) => {
  const invalid = [
    undefined,
    1,
    '',
    '[]',
    '{}',
    '[null]',
    '[null,null,null]',
    '[{},1e999]',
    '[null,{"__proto__":{"unsafe":true}}]',
    '[null,' + '['.repeat(70) + '0' + ']'.repeat(70) + ']',
    ' '.repeat(sizeLimit + 1),
  ]
  for (const checkpoint of invalid) {
    const send = await open(t, listApp)
    assert.throws(() => send({ type: 'resume', checkpoint }), failure)
  }
  const extra = await open(t, listApp)
  assert.throws(() => extra({ type: 'resume', checkpoint: '["",[]]', id: 3 }), failure)
  const running = await open(t, listApp)
  const initial = running(null)
  assert.throws(() => running({ type: 'resume', checkpoint: initial.checkpoint }), failure)
  const literal = await open(t, listApp)
  const escaped = '(() => { throw new Error("Literal text") })()'
  const frame = literal({ type: 'resume', checkpoint: JSON.stringify([escaped, []]) })
  assert.equal(frame.tree[0].children[0].props.value, escaped)
})

test('checkpoints contain data without property coercion, custom serialization or reference identity loss', async (t) => {
  const app = `
    function Workspace() {
      const [value, setValue] = React.useState({ list: [false, 0, -0, null, {name:'é'}] })
      return <button onClick={() => setValue(VALUE)}>Update</button>
    }
  `
  const variants = [
    'undefined',
    'NaN',
    'Infinity',
    'BigInt(1)',
    'Symbol("value")',
    'new Date(0)',
    '() => () => 1',
    '[1,,3]',
    '{ value: undefined }',
    'Object.create(null)',
    '{ get ignored() { throw Error("Never run a getter") } }',
    '{ toJSON() { throw Error("Never call toJSON") } }',
    '(() => { const item = {}; return [item, item] })()',
    '(() => { const item = {}; item.cycle = item; return item })()',
    'Object.defineProperty({}, "hidden", { value: true })',
  ]
  for (const variant of variants) {
    const send = await open(t, app.replace('VALUE', variant))
    const initial = send(null)
    assert.deepEqual(JSON.parse(initial.checkpoint), [{ list: [false, 0, -0, null, { name: 'é' }] }])
    const changed = send({ type: 'onClick', id: initial.tree[0].id })
    assert.equal('checkpoint' in changed, false, variant)
    assert.equal(changed.tree[0].tag, 'button', variant)
  }
})

test('ignores stateless children and declines checkpoints with child-owned state', async (t) => {
  const stateless = await open(
    t,
    `
    function Child({ value }) { return <p>{value}</p> }
    function Workspace() {
      const [value] = React.useState('Root')
      return <Child value={value} />
    }
  `,
  )
  const resumed = stateless({ type: 'resume', checkpoint: '["Restored root"]' })
  assert.equal(resumed.tree[0].children[0], 'Restored root')
  const stateful = `
    function Child() {
      const [count, setCount] = React.useState(0)
      return <button onClick={() => setCount(count + 1)}>{count}</button>
    }
    function Workspace() {
      const [value] = React.useState('Root')
      return <main><p>{value}</p><Child /></main>
    }
  `
  const send = await open(t, stateful)
  const initial = send(null)
  assert.equal('checkpoint' in initial, false)
  const changed = send({ type: 'onClick', id: initial.tree[0].children[1].id })
  assert.equal('checkpoint' in changed, false)
  const restore = await open(t, stateful)
  assert.throws(() => restore({ type: 'resume', checkpoint: '["Old root"]' }), failure)
  const noState = await open(t, 'function Workspace() { return <p>No state</p> }')
  assert.equal('checkpoint' in noState(null), false)
})

test('leaves apps using mutable refs usable without a partial checkpoint', async (t) => {
  const app = `
    function Workspace() {
      const [items, setItems] = React.useState([])
      const next = React.useRef(1)
      return <button onClick={() => setItems([...items, next.current++])}>{items.join(',')}</button>
    }
  `
  const send = await open(t, app)
  const initial = send(null)
  assert.equal('checkpoint' in initial, false)
  const changed = send({ type: 'onClick', id: initial.tree[0].id })
  assert.deepEqual(changed.tree[0].children, ['1'])
  const again = send({ type: 'onClick', id: initial.tree[0].id })
  assert.deepEqual(again.tree[0].children, ['1,2'])
  assert.equal('checkpoint' in again, false)
  const restore = await open(t, app)
  assert.throws(() => restore({ type: 'resume', checkpoint: '[[1,2]]' }), failure)
})

test('omits checkpoints that exceed their UTF-16 or frame limit while still rendering the app', async (t) => {
  const bound = await open(
    t,
    `
    function Workspace() {
      const [text, setText] = React.useState('é'.repeat(${sizeLimit - 4}))
      return <button onClick={() => setText(text + 'é')}>{text.length}</button>
    }
  `,
  )
  const initial = bound(null)
  assert.equal(initial.checkpoint.length, sizeLimit)
  const over = bound({ type: 'onClick', id: initial.tree[0].id })
  assert.equal('checkpoint' in over, false)
  assert.deepEqual(over.tree[0].children, [String(sizeLimit - 3)])
  const largeFrame = await open(
    t,
    `
    function Workspace() {
      const [text] = React.useState('\\\\'.repeat(70000 / 2))
      return <p>{'x'.repeat(460000)}{text.length}</p>
    }
  `,
  )
  const frame = largeFrame(null)
  assert.equal('checkpoint' in frame, false)
  assert.equal(frame.tree[0].children[0].length, 460000)
})

const recordApp = `
  const Row = React.memo(function Row({id}) {
    const [count, add] = React.useRecordState(id, 'count', 0)
    const [note, setNote] = React.useRecordState(id, 'note', '')
    return <section>
      <button onClick={() => { add(n => n + 1); add(n => n + 1) }}>{id}:{count}</button>
      <input value={note} onChange={e => setNote(e.target.value)} />
    </section>
  })
  function Workspace({ call, result }) {
    const [ids, arrange] = React.useState(['a', 'b'])
    const [hidden, hide] = React.useState(false)
    return <main>
      <button onClick={() => arrange([...ids].reverse())}>Reverse</button>
      <button onClick={() => hide(!hidden)}>Filter</button>
      <button onClick={() => arrange(ids.includes('a') ? ids.filter(id => id !== 'a') : [...ids, 'a'])}>Toggle A</button>
      <button onClick={() => call('save')}>Save</button>
      {ids.filter(id => !hidden || id !== 'a').map(id => <Row key={id} id={id} />)}
      <p>{result?.data}</p>
    </main>
  }
`
const click = (send, button) => send({ type: 'onClick', id: button.id })
const contents = (frame) => JSON.parse(frame.checkpoint)

test('record edits follow exact pairs through memoized reorders, filters, removals and resume', async (t) => {
  const send = await open(t, recordApp)
  const initial = send(null)
  assert.equal(initial.usesRecords, true)
  const [reverse, filter, toggle, save, a, b] = initial.tree[0].children
  assert.deepEqual(contents(initial), [['a', 'b'], false])
  const counted = click(send, a.children[0])
  assert.deepEqual(counted.tree[0].children[4].children[0].children, ['a', ':', '2'])
  const edited = send({ type: 'onChange', id: a.children[1].id, value: 'Note A' })
  assert.equal(edited.tree[0].children[4].children[1].props.value, 'Note A')
  click(send, b.children[0])
  click(send, a.children[0])
  const reordered = click(send, reverse)
  assert.deepEqual(
    reordered.tree[0].children.slice(4, 6).map((row) => row.id),
    [b.id, a.id],
  )
  const records = [
    ['a', 'count', 4],
    ['a', 'note', 'Note A'],
    ['b', 'count', 2],
  ]
  assert.equal(reordered.usesRecords, true)
  assert.deepEqual(contents(reordered), { version: 1, root: [['b', 'a'], false], records })
  const filtered = click(send, filter)
  assert.equal(filtered.tree[0].children.length, 6)
  assert.deepEqual(contents(filtered).records, records)
  click(send, filter)
  const removed = click(send, toggle)
  assert.deepEqual(contents(removed), { version: 1, root: [['b'], false], records })
  const request = click(send, save)
  assert.deepEqual(request.request, { kind: 'api', id: 'save', input: {} })
  const withResult = send({ type: 'result', value: { data: 'Private result' } })
  assert.equal(withResult.checkpoint, removed.checkpoint)

  const fresh = await open(t, recordApp)
  const reopened = fresh({ type: 'resume', checkpoint: removed.checkpoint })
  assert.equal(reopened.request, null)
  assert.equal(reopened.checkpoint, removed.checkpoint)
  assert.deepEqual(reopened.tree[0].children.at(-1).children, [])
  const remounted = click(fresh, reopened.tree[0].children[2])
  const restored = remounted.tree[0].children[5]
  assert.deepEqual(restored.children[0].children, ['a', ':', '4'])
  assert.equal(restored.children[1].props.value, 'Note A')
  assert.deepEqual(contents(remounted).records, records)
})

test('record pairs cannot collide and getters and updaters cannot mutate the stored value by reference', async (t) => {
  const send = await open(
    t,
    `
    function Workspace() {
      const [left, setLeft] = React.useRecordState('a:b', 'c', {count: 0})
      const [right, setRight] = React.useRecordState('a', 'b:c', {count: 0})
      const [special, setSpecial] = React.useRecordState('__proto__', 'constructor', false)
      return <main>
        <button onClick={() => {
          left.count = 90
          const next = {count: 1}
          setLeft(next)
          next.count = 80
          setLeft(before => { before.count++; return before })
          setLeft(before => ({count: before.count + 1}))
        }}>{left.count}</button>
        <button onClick={() => setRight({count: 5})}>{right.count}</button>
        <button onClick={() => setSpecial(true)}>{String(special)}</button>
        <button onClick={() => { left.count = 70 }}>Mutate detached copy</button>
      </main>
    }
  `,
  )
  const initial = send(null)
  assert.equal('checkpoint' in initial, false)
  const [left, right, special, mutate] = initial.tree[0].children
  click(send, left)
  click(send, right)
  const changed = click(send, special)
  assert.deepEqual(contents(changed), {
    version: 1,
    root: [],
    records: [
      ['a:b', 'c', { count: 3 }],
      ['a', 'b:c', { count: 5 }],
      ['__proto__', 'constructor', true],
    ],
  })
  const afterMutation = click(send, mutate)
  assert.equal(afterMutation.checkpoint, changed.checkpoint)
  assert.deepEqual(
    afterMutation.tree[0].children.slice(0, 3).map((button) => button.children[0]),
    ['3', '5', 'true'],
  )
})

test('only input and button handlers can edit record state, with valid identifiers and JSON values', async (t) => {
  const source = `
    function Workspace() {
      const [value, edit] = React.useRecordState(RECORD, FIELD, INITIAL)
      EVENT
      return <button onClick={() => edit(UPDATED)}>{String(value)}</button>
    }
  `
  const app = ({
    record = "'record'",
    field = "'field'",
    initial = 'null',
    event = '',
    updated = 'true',
  } = {}) =>
    source
      .replace('RECORD', record)
      .replace('FIELD', field)
      .replace('INITIAL', initial)
      .replace('EVENT', event)
      .replace('UPDATED', updated)
  for (const invalid of [
    { record: "''" },
    { record: "' id'" },
    { field: "'field '" },
    { field: '0' },
    { field: "'x'.repeat(129)" },
    { initial: 'undefined' },
    { initial: '{ get value() { return 1 } }' },
    { event: 'edit(123)' },
  ]) {
    const send = await open(t, app(invalid))
    assert.throws(() => send(null), failure)
  }
  const bounded = await open(t, app({ record: "'é'.repeat(128)", updated: 'undefined' }))
  const initial = bounded(null)
  assert.throws(() => click(bounded, initial.tree[0]), failure)
})

test('rejects invalid record envelopes and refuses partial snapshots around unsupported state or size', async (t) => {
  const valid = { version: 1, root: [], records: [['a', 'note', 'kept']] }
  const source = `function Workspace() {
    const [note, set] = React.useRecordState('a', 'note', '')
    return <button onClick={() => set(note ? '' : 'x'.repeat(131073))}>{note.length}</button>
  }`
  for (const invalid of [
    { ...valid, version: 0 },
    { ...valid, extra: true },
    { ...valid, root: {} },
    { ...valid, root: [0] },
    { ...valid, records: [] },
    { ...valid, records: [['a', 'note']] },
    { ...valid, records: [['a', 'note', null, 'extra']] },
    { ...valid, records: [['a', ' note', 'kept']] },
    { ...valid, records: [...valid.records, ['a', 'note', 'duplicate']] },
    { ...valid, records: [['a', 'note', JSON.parse('{"__proto__":5}')]] },
  ]) {
    const send = await open(t, source)
    assert.throws(() => send({ type: 'resume', checkpoint: JSON.stringify(invalid) }), failure)
  }
  const validResume = await open(t, source)
  assert.equal(
    validResume({ type: 'resume', checkpoint: JSON.stringify(valid) }).checkpoint,
    JSON.stringify(valid),
  )
  const oversized = await open(t, source)
  const initial = oversized(null)
  const large = click(oversized, initial.tree[0])
  assert.equal('checkpoint' in large, false)
  assert.deepEqual(large.tree[0].children, ['131073'])
  assert.deepEqual(contents(click(oversized, initial.tree[0])).records, [['a', 'note', '']])

  const unsupported =
    source
      .replace('function Workspace()', 'function Child()')
      .replace('const [note, set]', "React.useState('untracked'); const [note, set]") +
    'function Workspace() { return <Child /> }'
  const send = await open(t, unsupported)
  const unsaved = click(send, send(null).tree[0])
  assert.equal('checkpoint' in unsaved, false)
  const resume = await open(t, unsupported)
  assert.throws(() => resume({ type: 'resume', checkpoint: JSON.stringify(valid) }), failure)
})
