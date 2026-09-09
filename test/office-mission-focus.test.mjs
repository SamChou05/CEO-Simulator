import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

function project() {
  const names = ['June', 'Kai', 'Ada', 'Yuri', 'Bea', 'Lane', 'Wes', 'Sky', 'Remy', 'Sol', 'Ana', 'Dex']
  const workers = names.map((name, i) => ({
    id: 'w' + i,
    name,
    role: 'Engineer',
    lead: i === 0,
    skin: i % 5,
    chat: [],
  }))
  const task = (n, title, status = 'working', extra = {}) => ({
    id: 't' + n,
    worker: 'w' + n,
    title,
    status,
    deps: [],
    ...extra,
  })
  const tasks = [
    task(0, 'Design the API'),
    task(1, 'Build the client', 'waiting', { deps: ['t0', 't4'] }),
    task(2, 'Verify behavior', 'waiting', {
      deps: ['t8'],
      codeDeps: ['t8'],
      waitReason: 'Integrate the shared schema.',
    }),
    task(3, 'Review types', 'queued'),
    task(3, 'Update billing', 'working', { id: 'other' }),
    task(4, 'Audit dependencies'),
    task(5, 'Document routes', 'working', { parent: 't0' }),
    task(8, 'Publish schema', 'completed'),
    task(9, 'Refactor invoices', 'waiting', { deps: ['other'] }),
    task(10, 'Record metrics', 'completed'),
  ]
  const missions = [
    {
      id: 'launch',
      goal: 'Ship API v2',
      at: 5,
      steps: ['t0', 't1', 't2', 't3', 't10'].map((task) => ({ id: task, task })),
    },
    {
      id: 'finance',
      goal: 'Billing improvements',
      at: 2,
      steps: [
        { id: 'a', task: 'other' },
        { id: 'b', task: 't9' },
      ],
    },
  ]
  const message = (id, from, to, task, text, kind = 'message') => ({
    id,
    from,
    to,
    task,
    text,
    kind,
    state: 'received',
  })
  const messages = [
    message('schema', 'w0', 'w1', 't0', 'Schema handoff', 'handoff'),
    message('types', 'w1', 'w0', 't1', 'Type question', 'question'),
    message('other-peer', 'w1', 'w0', 'other', 'Unrelated update'),
    message('contact', 'w0', 'w6', 't0', 'Check caching'),
    message('billing', 'w9', 'w3', 't9', 'Billing deadline'),
    { ...message('dismissed', 'w0', 'w5', 't0', 'Old question'), dismissed: true },
  ]
  workers[0].run = { task: 't0', turn: 'run' }
  workers[3].run = { task: 'other', turn: 'billing' }
  workers[6].run = { delivery: 'contact', turn: 'delivery' }
  const issues = [
    { worker: 'w7', id: 'review', kind: 'check', title: 'Review checkout' },
    { worker: 'w7', id: 'approval', kind: 'approval', title: 'Approve build?' },
  ]
  return { id: 'fixture', name: 'Catalog', workers, tasks, missions, messages, issues, events: [] }
}

test('Office mission focus preserves desks, distinguishes other work and filters parallel links', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for Office checks')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
      import {createRoot} from 'react-dom/client'
      import {flushSync} from 'react-dom'
      import {useState} from 'react'
      import '@fontsource-variable/inter/index.css'
      import './src/style.css'
      import './src/workspace.css'
      import './src/themes.css'
      import {Office} from './src/Office'
      import {useSettings} from './src/preferences'
      import {MissionFilter} from './src/missions/MissionFilter'
      import {missionScope} from './src/missions/scope'
      const root=createRoot(document.querySelector('main'))
      window.actions=[]
      function App({p}) {
        const ui=useSettings()
        const [selection,choose]=useState('')
        const scope=missionScope(p,selection)
        const open=x=>window.actions.push(x)
        window.settings=ui.update
        return <>
          <MissionFilter p={p} scope={scope} choose={choose} open={open}/>
          <Office p={p} scope={scope} ui={ui} open={open} act={async()=>{}} toggleFocus={()=>{}} focusMode={false}/>
        </>
      }
      window.render=p=>flushSync(()=>root.render(<App p={p}/>))
      `,
    },
    loader: { '.woff2': 'dataurl' },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  await page.setContent('<!doctype html><main></main>')
  await page.addStyleTag({
    content:
      output('.css') +
      'main{height:calc(100dvh - 67px);width:min(100vw,924px);display:flex;flex-direction:column}',
  })
  await page.addScriptTag({ content: output('.js') })
  const p = project()
  const publish = () => page.evaluate((data) => window.render(data), p)
  const button = (name) => page.getByRole('button', { name })
  const agent = (name) => button(new RegExp('^Open ' + name + ' ·'))
  const about = (name) => agent(name).getAttribute('aria-description')
  const position = () =>
    page.locator('.station').evaluateAll((nodes) => nodes.map((node) => [node.style.left, node.style.top]))
  const filter = page.getByLabel('Mission filter', { exact: true })
  const dialog = page.getByRole('dialog', { name: 'Office connections' })
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
    [320, 680],
  ]) {
    await page.setViewportSize({ width, height })
    await publish()
    await page.evaluate(async (dark) => {
      window.settings({ theme: dark ? 'dark' : 'light' })
      await document.fonts.ready
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    }, width === 390)
    const before = await position()
    await filter.selectOption('launch')
    await page.getByRole('region', { name: 'Mission · Ship API v2' }).waitFor()
    assert.deepEqual(await position(), before)
    assert.equal(await page.locator('.station').count(), 12)
    assert.match(await about('June'), /Mission stage 1 · Working · Design the API/)
    assert.match(await about('Kai'), /Mission stage 2 · Waiting/)
    assert.match(await about('Yuri'), /Mission owner · Other work · Working · Update billing/)
    assert.match(await about('Wes'), /Mission message · Working/)
    assert.match(await about('Bea'), /External mission prerequisite/)
    assert.match(await about('Lane'), /Delegated mission task/)
    assert.match(await about('Remy'), /Owns an external prerequisite · Idle/)
    assert.match(await about('Sky'), /Outside this mission · Needs you/)
    assert.equal(await page.locator('.route').count(), 5)
    const occluded = await page.locator('.worker-tag,.route,.thought').evaluateAll((nodes) =>
      nodes
        .filter((el) => {
          const box = el.getBoundingClientRect()
          return !el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
        })
        .map((el) => el.title || el.innerText),
    )
    assert.deepEqual(occluded, [])
    await agent('Dex').press('Enter')
    await button(/Sky · Review permission · Approve build/).press('Enter')
    await button(/Ada · Integrate the shared schema/).click()
    await button(/Kai is waiting on Bea/).click()
    const pair = button(/3 connections/)
    await pair.press('Enter')
    await dialog.waitFor()
    assert.doesNotMatch(await dialog.innerText(), /Unrelated update/)
    await dialog.getByRole('button', { name: /Schema handoff/ }).press('Enter')
    assert.deepEqual(await page.evaluate(() => window.actions.splice(0)), [
      { kind: 'thread', id: 'w11' },
      { kind: 'issue', id: 'approval' },
      { kind: 'task', id: 't2' },
      { kind: 'task', id: 't1' },
      { kind: 'message', id: 'schema' },
    ])
    await page.getByTitle('Connection settings').click()
    await button('Handoffs').click()
    await button('Mission connections').click()
    const all = await dialog.innerText()
    assert.doesNotMatch(all, /Billing deadline|Unrelated update|Schema handoff|Old question/)
    assert.match(all, /Ada needs code from Remy/)
    assert.match(all, /External prerequisite/)
    assert.match(all, /June delegated to Lane/)
    const agentFilter = dialog.getByRole('combobox', { name: 'Filter connections by agent' })
    await agentFilter.selectOption('w0')
    assert.equal(await agentFilter.locator('option:checked').innerText(), 'June (4)')
    const trace = await dialog.locator('.office-links-list').innerText()
    assert.match(trace, /From Kai[\s\S]*Type question/)
    assert.match(trace, /To Wes[\s\S]*Check caching/)
    assert.doesNotMatch(trace, /Schema handoff|Unrelated update|Old question|needs code from Remy/)
    await page.keyboard.press('Escape')
    await filter.selectOption('finance')
    assert.match(await about('Yuri'), /Mission stage 1 · Working · Update billing/)
    assert.equal(await page.locator('.route').count(), 2)
    await filter.selectOption('launch')
    await button(/2 connections/).waitFor()
    await page.getByTitle('Connection settings').click()
    await button('Handoffs').click()
    await page.keyboard.press('Escape')
    await button('Clear mission filter').click()
    await button(/4 connections/).waitFor()
    assert.equal(await page.locator('.mission-mark,.office-traffic').count(), 0)
  }

  await filter.selectOption('launch')
  const traffic = page.locator('.office-traffic')
  const desks = () => page.locator('.desk canvas').evaluateAll((nodes) => nodes.map((el) => el.toDataURL()))
  const rest = await desks()
  p.events.unshift(
    { id: 'api-test', kind: 'command', worker: 'w0' },
    { id: 'billing-test', kind: 'command', worker: 'w3' },
  )
  await publish()
  await page.waitForFunction((url) => document.querySelector('.desk canvas').toDataURL() !== url, rest[0])
  assert.equal((await desks())[3], rest[3])
  const receive = (message, id) => {
    const at = Date.now()
    p.workers.find((w) => w.id === message.to).run = { key: id, turn: 'confirmed', delivery: id }
    p.messages.unshift({ ...message, id, receivedAt: at, attempt: id })
    p.events.unshift({ id: 'event-' + id, kind: 'message', ref: id, at, worker: message.to })
  }
  receive(p.messages[2], 'other-message')
  await publish()
  assert.equal(await traffic.count(), 0)
  receive(p.messages[1], 'new-in-mission')
  await publish()
  await traffic.waitFor()
  await filter.selectOption('finance')
  await filter.selectOption('launch')
  assert.equal(await traffic.count(), 0)
  assert.deepEqual(await desks(), rest)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  receive(p.messages[0], 'reduced-motion')
  await publish()
  assert.equal(await traffic.count(), 0)

  // In All missions the same worker pair has the same task titles twice.
  // The permission belongs to the new run, never the older smoke test.
  p.tasks.push(
    { ...p.tasks[0], id: 'api-copy', status: 'blocked' },
    { ...p.tasks[1], id: 'test-copy', deps: ['api-copy'] },
  )
  p.tasks[0].status = 'queued'
  p.workers[0].run.task = 'api-copy'
  p.missions.unshift({
    id: 'second',
    goal: p.missions[0].goal,
    at: 6,
    steps: [{ task: 'api-copy' }, { task: 'test-copy' }],
  })
  p.issues.push({
    id: 'formatter',
    kind: 'permission',
    title: 'Allow formatter?',
    at: 6,
    worker: 'w0',
    task: 'api-copy',
  })
  await publish()
  await button('Clear mission filter').click()
  const parallel = button(/connections · Kai is waiting on June/)
  await parallel.press('Enter')
  const rows = dialog.locator('.office-links-list button')
  assert.match(await rows.first().innerText(), /Review permission.*Run 2 · Ship API v2 · Stage 2/)
  assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await dialog.getByRole('button', { name: /Dependency · Run 1 · Ship API v2 · Stage 2/ }).press('Enter')
  await parallel.press('Enter')
  await rows.first().press('Enter')
  await filter.selectOption('second')
  assert.equal(await page.locator('.route').count(), 1)
  await page.locator('.route').press('Enter')
  assert.deepEqual(await page.evaluate(() => window.actions.splice(0)), [
    { kind: 'task', id: 't1' },
    { kind: 'issue', id: 'formatter' },
    { kind: 'issue', id: 'formatter' },
  ])
  assert.deepEqual(errors, [])
})
