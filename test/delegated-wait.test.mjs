import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { workSignals } from '../src/overview/waits.mjs'
import { attentionSignals } from '../src/attention/signals.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const model = await build({
  stdin: {
    resolveDir: root,
    contents: `
      export { taskRows } from './src/work/projection'
      export { connections, waitHint, waitingForCode } from './src/office/connections'
      export { missionScope } from './src/missions/scope'
    `,
  },
  format: 'esm',
  bundle: true,
  write: false,
})
const { taskRows, connections, waitHint, waitingForCode, missionScope } = await import(
  'data:text/javascript;base64,' + Buffer.from(model.outputFiles[0].contents).toString('base64')
)
function fixture(resume = false) {
  const lead = {
    id: 'design',
    title: 'Plan the change',
    worker: 'lead',
    files: 'src',
    status: 'working',
    deps: [],
    at: 1,
  }
  const child = {
    ...lead,
    id: 'code',
    title: 'Implement the change',
    worker: 'peer',
    parent: lead.id,
    files: 'src/one.ts',
  }
  const [waiter, owner] = resume ? [lead, child] : [child, lead]
  waiter.status = 'queued'
  waiter.delegatedWait = { task: owner.id, worker: owner.worker }
  const p = {
    id: 'web',
    name: 'Web',
    cwd: '/fixture/web',
    branch: 'main',
    issues: [],
    events: [],
    messages: [],
    notes: [],
    workers: ['lead', 'peer'].map((id, skin) => ({
      id,
      skin,
      name: skin ? 'Mika' : 'Atlas',
      role: 'Developer',
      chat: [],
    })),
    tasks: [lead, child],
    missions: [
      { id: 'ship', goal: 'Ship', at: 1, steps: [{ task: lead.id }] },
      { id: 'else', goal: 'Else', at: 2, steps: [{ task: 'another' }] },
    ],
  }
  const text = 'Waiting for ' + (resume ? 'Mika' : 'Atlas') + ' to release shared files'
  return { p, waiter, owner, text, target: { kind: 'task', id: owner.id } }
}
const list = (p, filter = 'Queued') => taskRows([p], { query: '', filter, matchesAgent: () => true })

for (const resume of [false, true]) {
  test(
    (resume ? 'resumed lead' : 'delegate') + ' waits on a delegation, outside attention and prerequisites',
    () => {
      const { p, waiter, owner, target, text } = fixture(resume)
      const before = structuredClone(p)
      assert.equal(list(p)[0].detail, text)
      assert.deepEqual(list(p, 'Needs action'), [])
      assert.deepEqual(attentionSignals([p], 100).urgent, [])
      const [signal] = workSignals([p], 100)
      assert.equal(signal.label, 'Shared files')
      assert.ok(signal.routine)
      assert.deepEqual(signal.panel, { kind: 'task', id: waiter.id })
      assert.equal(signal.detail, text + ' · ' + owner.title)
      assert.deepEqual(signal.secondary.panel, target)
      assert.equal(waitingForCode(p, waiter), false)
      assert.deepEqual(waitHint(p, waiter).target, target)
      assert.ok(waitHint(p, waiter).text.startsWith(text))
      const route = connections(p, [], missionScope(p, 'ship')).flatMap((pair) => pair.links)
      assert.equal(route.length, 1)
      assert.equal(route[0].kind, 'delegation')
      assert.ok(route[0].heading.includes(text))
      assert.deepEqual(route[0].target, target)
      assert.deepEqual(connections(p, ['delegation']), [])
      assert.deepEqual(connections(p, [], missionScope(p, 'else')), [])
      assert.deepEqual(p, before)
      delete waiter.delegatedWait
      assert.equal(waitHint(p, waiter), undefined)
      assert.deepEqual(workSignals([p], 100), [])
      assert.doesNotMatch(connections(p)[0].links[0].heading, /release shared files/)
    },
  )
}

test('shared file waits stay local to an unambiguous assignment and checkout', () => {
  const { p, text } = fixture()
  const other = structuredClone(p)
  other.id = 'api'
  other.workers[0].name = 'Leo'
  assert.deepEqual(
    workSignals([p, other], 100)
      .map((row) => row.detail.split(' · ')[0])
      .sort(),
    [text, 'Waiting for Leo to release shared files'],
  )
  for (const change of [
    (p) => {
      p.workers[0].cwd = '/other'
    },
    (p) => {
      p.workers[0].archived = true
    },
    (p) => {
      p.tasks[0].status = 'completed'
    },
    (p) => {
      p.tasks.push({ ...p.tasks[0] })
    },
    (p) => {
      p.tasks[1].parent = 'other'
    },
    (p) => {
      p.paused = true
    },
  ]) {
    const stale = structuredClone(p)
    change(stale)
    assert.equal(waitHint(stale, stale.tasks[1]), undefined)
    assert.notEqual(list(stale)[0]?.detail, text)
    assert.ok(workSignals([stale], 100).every((row) => row.label !== 'Shared files'))
  }
})

test('phone task details open the owner, then return to queue position on release', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for file hold navigation')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: root,
      contents: `
      import {createRoot} from 'react-dom/client'
      import {flushSync} from 'react-dom'
      import './src/style.css'
      import {Details} from './src/Details'
      const root = createRoot(document.querySelector('.modal'))
      window.show = ({p,id})=>flushSync(()=>root.render(<Details panel={{kind:'task',id}} p={p}
        open={panel=>window.target=panel} close={()=>{}} act={()=>{throw Error('Inspection must not dispatch')}} />))
    `,
    },
    jsx: 'automatic',
    bundle: true,
    loader: { '.woff2': 'empty' },
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 340, height: 740 } })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.setContent('<div class="shade panel-task"><div class="modal"></div></div>')
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  for (const resume of [false, true]) {
    const { p, waiter, owner, target, text } = fixture(resume)
    owner.title += ' ' + 'x'.repeat(100)
    const show = () => page.evaluate((data) => window.show(data), { p, id: waiter.id })
    await show()
    const inspect = page.getByTitle('Open blocking task')
    assert.ok((await inspect.innerText()).includes(text))
    assert.ok((await inspect.innerText()).includes(owner.title))
    assert.ok(await inspect.evaluate((el) => el.scrollWidth <= el.clientWidth))
    assert.equal(await page.locator('.rd-callout').count(), 0)
    await inspect.press('Enter')
    assert.deepEqual(await page.evaluate(() => window.target), target)
    delete waiter.delegatedWait
    await show()
    assert.equal(await inspect.count(), 0)
    await page.getByText('Queue position 1 of 1').waitFor()
  }
  assert.deepEqual(errors, [])
})
