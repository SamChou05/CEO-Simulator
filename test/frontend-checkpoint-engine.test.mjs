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
