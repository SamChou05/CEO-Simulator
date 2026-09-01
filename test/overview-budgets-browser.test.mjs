import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

function project(id) {
  const worker = { id: 'ada', name: 'Ada', role: 'Engineer', skin: 1, chat: [] }
  const task = { id: 'build', worker: worker.id, title: 'Compile ' + id, status: 'queued', at: 1, deps: [] }
  return {
    id,
    name: 'Catalog',
    cwd: '/repo/' + id,
    branch: 'main',
    workers: [worker],
    tasks: [task],
    messages: [],
    events: [],
    issues: [],
    notes: [],
    usage: {
      workers: [{ worker: worker.id, active: false, turns: 9, elapsedMs: 123 }],
      limits: { concurrent: 2, turns: 10, peer: 4 },
      waits: [],
      roots: [{ root: 'task:build', task: task.id, turns: 9, peer: 3, total: 19 }],
    },
  }
}

async function fixture(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium for Overview checks')
    return
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
      import { createRoot } from 'react-dom/client'
      import { flushSync } from 'react-dom'
      import './src/style.css'
      import './src/workspace.css'
      import './src/themes.css'
      import { Overview } from './src/overview/Overview'
      import Usage from './src/usage/Usage'
      const root = createRoot(document.querySelector('.work-inner'))
      const dialog = createRoot(document.querySelector('#target'))
      window.calls=[]
      const act=async type=>window.calls.push(type)
      function go(panel,p){
        window.calls.push([panel,p.id])
        dialog.render(<Usage p={p} panel={panel} act={act} open={()=>{}} close={()=>dialog.render(null)} />)
      }
      window.show=projects=>flushSync(()=>root.render(<Overview projects={projects} go={go} nav={()=>{}} />))
    `,
    },
    bundle: true,
    jsx: 'automatic',
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 1160, height: 860 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(4000)
  await page.setContent(
    '<div class="app"><main><section class="work"><div class="work-inner"></div></section></main><div id="target"></div></div>',
  )
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const show = (projects) => page.evaluate((data) => window.show(data), projects)
  const calls = () => page.evaluate(() => window.calls.splice(0))
  const budgets = page.getByRole('region', { name: 'Turn budgets' })
  const toggle = budgets.getByRole('button', { name: /Turn budgets/ })
  return { page, errors, show, calls, budgets, toggle }
}

test('Overview opens the right Usage panel by keyboard without quota reads or duplicate holds', async (t) => {
  const ui = await fixture(t)
  if (!ui) return
  const { page, errors, show, calls, budgets, toggle } = ui
  const route = async (p) => {
    await budgets.getByRole('button', { name: new RegExp('^Open Usage for .*' + p.cwd) }).press('Enter')
    const target = page.locator('#target')
    await target.getByRole('heading', { name: 'Usage & limits' }).waitFor()
    assert.doesNotMatch(await target.innerText(), /no longer needs|No budget decision/)
    assert.deepEqual(await calls(), [[{ kind: 'usage' }, p.id]])
    await target.getByRole('button', { name: 'Close' }).press('Enter')
  }
  const demo = { ...project('demo'), demo: true }
  const a = project('alpha'),
    b = project('beta')
  a.paused = true
  a.workers[0].queuePaused = true
  b.workers[0].run = { task: 'build', key: 'bind' }
  b.usage.workers[0].active = true
  b.tasks[0].status = 'working'
  b.usage.roots[0].peer = 4
  await show([demo])
  assert.equal(await budgets.count(), 0)
  await show([demo, a, b])
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  assert.match(await toggle.innerText(), /1 at limit · 1 near limit/)
  await toggle.press('Space')
  assert.match(await budgets.innerText(), /At peer limit/)
  assert.match(await budgets.innerText(), /1 \/ 2 slots in use · 1 connecting/)
  assert.match(await budgets.innerText(), /Ada \(queue paused\)/)
  assert.doesNotMatch(await budgets.innerText(), /demo/)
  assert.deepEqual(await calls(), [])
  await route(b)

  await page.setViewportSize({ width: 360, height: 740 })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  b.workers[0].queuePaused = true
  b.usage.workers[0].active = false
  b.missions = [{ id: 'ship', goal: 'Ship the catalog', at: 1, steps: [{ task: 'build' }] }]
  b.usage.missions = [{ id: 'ship', goal: 'Ship the catalog', total: 19, turnLimit: 20 }]
  await show([b, a])
  assert.match(await budgets.innerText(), /0 \/ 2 slots in use · 1 connection without a slot/)
  assert.match(await budgets.innerText(), /19 \/ 20 lifetime turns/)
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
  assert.ok(
    await budgets.evaluate(
      (el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth,
    ),
  )
  await route(a)

  a.usage.roots[0].turns = 10
  a.usage.waits = [
    { kind: 'turns', worker: 'ada', root: 'task:build', task: 'build', reason: 'Task turn limit' },
  ]
  a.workers[0].queuePaused = false
  a.issues = [
    {
      id: 'budget:task:build',
      kind: 'budget',
      worker: 'ada',
      task: 'build',
      title: 'Review alpha limit',
      at: 1,
    },
  ]
  await show([b, a])
  assert.equal(await page.getByRole('button', { name: /Review alpha limit/ }).count(), 1)
  assert.doesNotMatch(await budgets.innerText(), /Compile alpha/)
  await toggle.press('Enter')
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  assert.deepEqual(await calls(), [])

  // Three live projects, two with the exact same task and decision IDs.
  // The compact header and expanded project row both lead to the affected budget.
  const harbor = project('harbor')
  harbor.name = 'Harbor Docs'
  harbor.usage.limits.concurrent = 4
  harbor.usage.roots[0].turns = 10
  harbor.usage.waits = structuredClone(a.usage.waits)
  harbor.issues = [{ ...a.issues[0], title: 'Review Harbor limit' }]
  const portfolio = [demo, a, b, harbor]
  const hold = (name) => budgets.getByRole('button', { name })
  const review = async (p, name) => {
    await hold(name).press('Enter')
    const target = page.locator('#target')
    const selected = target.locator('.usage-hold[data-selected=true]:focus')
    await selected.waitFor()
    assert.equal(await selected.getAttribute('aria-label'), 'Budget decision for ' + p.tasks[0].title)
    assert.deepEqual(await calls(), [[{ kind: 'usage', id: 'budget:task:build' }, p.id]])
    await target.getByRole('button', { name: 'Close' }).press('Enter')
  }
  const fits = () =>
    budgets.evaluate((el) =>
      [el, ...el.querySelectorAll('button')].every(
        (node) =>
          node.scrollWidth <= node.clientWidth + 1 && node.getBoundingClientRect().right <= innerWidth,
      ),
    )
  await show(portfolio)
  assert.match(await toggle.innerText(), /2 holds · 1 at limit · 1 near limit/)
  assert.equal(await hold(/^Review hold for/).count(), 2)
  assert.match(await hold(/Review hold for Harbor Docs/).innerText(), /10 \/ 10 turns/)
  assert.ok(await fits())
  await review(harbor, /Review hold for Harbor Docs/)
  await toggle.press('Space')
  assert.match(await hold(/Open Usage for Harbor Docs/).innerText(), /0 \/ 4 slots in use · 1 hold/)
  assert.equal(await hold(/^Review hold for/).count(), 2)
  assert.ok(await fits())
  await review(a, /Review hold for Catalog · \/repo\/alpha/)

  await route(a)

  // With the allowance restored, an occupied slot can still delay the task.
  const busy = { ...harbor.workers[0], id: 'ben', name: 'Ben', run: { key: 'busy', turn: 'busy' } }
  harbor.workers.push(busy)
  harbor.usage.limits.concurrent = 1
  harbor.usage.workers.push({
    ...harbor.usage.workers[0],
    worker: busy.id,
    active: true,
    startedAt: Date.now(),
  })
  harbor.usage.roots[0].turns = 9
  harbor.usage.waits[0] = {
    ...harbor.usage.waits[0],
    kind: 'capacity',
    reason: 'Waiting for a project turn slot to open.',
  }
  harbor.issues = []
  await show(portfolio)
  assert.equal(await hold(/Review hold for Harbor Docs/).count(), 0)
  assert.match(await hold(/Open Usage for Harbor Docs/).innerText(), /1 waiting for capacity/)
  assert.match(await toggle.innerText(), /1 hold · 1 at limit · 2 near limit/)
  const slots = hold(/Open Usage for Harbor Docs/)
  harbor.usage.limits.concurrent = 2
  harbor.usage.waits[0].reason = 'Waiting for a turn to finish connecting.'
  await show(portfolio)
  assert.match(await slots.innerText(), /1 waiting for a connection/)
  harbor.usage.waits[0].workspace = true
  harbor.usage.waits[0].reason = 'Waiting for a workspace turn slot.'
  await show(portfolio)
  assert.match(await slots.innerText(), /1 waiting for a workspace slot/)
  assert.doesNotMatch(await slots.innerText(), /waiting for a connection|waiting for capacity/)
  // The task also reached the renewable 10-turn limit. Its lifetime
  // decision must win and keep its precise project and assignment link.
  a.usage.ceilings = { 'task:build': 19 }
  Object.assign(a.usage.waits[0], { kind: 'ceiling', turnLimit: 19, reason: 'Assignment ceiling reached' })
  await show(portfolio)
  const ceiling = /Review hold for Catalog · \/repo\/alpha · Assignment ceiling/
  assert.match(await hold(ceiling).innerText(), /19 \/ 19 lifetime turns/)
  await review(a, ceiling)
  assert.ok(await fits())
  assert.deepEqual(await calls(), [])
  assert.deepEqual(errors, [])
})

test('compare real projects lazily across rolling windows and follow exact Usage links on a phone', async (t) => {
  const ui = await fixture(t)
  if (!ui) return
  const { page, errors, show, calls, budgets, toggle } = ui
  const now = Date.UTC(2026, 5, 1)
  const hour = 3_600_000
  await page.clock.install({ time: now })
  const run = (id, age, tokens) => ({
    id,
    turn: 'turn-' + id,
    status: 'completed',
    worker: 'ada',
    startedAt: now - age * hour,
    meter: { tokens },
  })
  const a = project('alpha'),
    b = project('beta'),
    c = project('gamma')
  b.cwd = a.cwd
  const demo = { ...project('demo'), demo: true }
  demo.tasks[0].attempts = [run('demo', 2, 9000)]
  a.tasks[0].attempts = [
    run('same', 23, 19),
    run('older', 40, 25),
    run('duplicate', 200, 900),
    { ...run('pending', 1, 800), turn: undefined, status: 'working' },
  ]
  a.messages = [
    {
      id: 'build',
      text: 'Inspect',
      kind: 'message',
      state: 'acted',
      to: 'ada',
      attempts: [
        run('reply', 2, 2),
        run('missing', 3),
        run('duplicate', 5, 900),
        { ...run('undated', 0, 41), startedAt: undefined },
      ],
    },
  ]
  b.tasks[0].attempts = [run('same', 2, 0)]
  c.tasks[0].attempts = [run('same', 2)]
  const compare = budgets.getByRole('button', { name: 'Compare project usage' })
  const table = budgets.getByRole('table', { name: 'Project usage' })
  const range = budgets.getByRole('combobox', { name: 'Started' })
  const row = (suffix) => table.getByRole('row').filter({ hasText: 'Catalog · ' + suffix })
  const cells = (suffix) => row(suffix).getByRole('cell').allInnerTexts()
  await show([a, demo])
  await toggle.press('Enter')
  assert.equal(await compare.count(), 0)
  await page.evaluate(
    (data) => {
      window.reads = 0
      Object.defineProperty(data[0].tasks[0].attempts[0].meter, 'tokens', {
        get() {
          window.reads++
          return 19
        },
      })
      window.show(data)
    },
    [a, b, c, demo],
  )
  assert.equal(await table.count(), 0)
  assert.equal(await page.evaluate(() => window.reads), 0)
  await compare.press('Space')
  assert.ok(await page.evaluate(() => window.reads > 0))
  assert.equal(await table.getByRole('rowheader').count(), 3)
  assert.equal(await range.inputValue(), '1')
  assert.deepEqual(await cells('alpha'), ['3', '21\nPartial'])
  assert.deepEqual(await cells('beta'), ['1', '0'])
  assert.deepEqual(await cells('/repo/gamma'), ['1', 'Unknown'])
  assert.match(
    await row('alpha').innerText(),
    /Excluded \(all dates\) · 1\sunconfirmed · 2\sambiguous · 1\sundated/,
  )
  await page.keyboard.press('Tab')
  assert.ok(await range.evaluate((el) => el.matches(':focus-visible')))
  // Native typeahead selects the next "Last…" option even when arrows open the OS picker.
  await page.keyboard.press('l')
  assert.deepEqual(await cells('alpha'), ['4', '46\nPartial'])
  await range.selectOption('0')
  assert.deepEqual(await cells('alpha'), ['5', '87\nPartial'])
  assert.doesNotMatch(await table.innerText(), /undated/)
  await page.setViewportSize({ width: 360, height: 740 })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  await range.selectOption('1')
  await page.clock.fastForward(2 * hour)
  await row('alpha').getByRole('cell', { name: '2', exact: true }).first().waitFor()
  assert.deepEqual(await cells('alpha'), ['2', '2\nPartial'])
  await range.focus()
  await page.keyboard.press('Tab')
  assert.ok(
    await row('alpha')
      .getByRole('button')
      .evaluate((el) => el.matches(':focus-visible')),
  )
  c.cwd = '/a/very-long-workspace-path-containing-very-long-folder-names/gamma'
  delete c.tasks[0].attempts
  await show([c, demo, b, a])
  assert.deepEqual(await cells(c.cwd), ['No records', '—'])
  assert.ok(
    await budgets.evaluate(
      (el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth,
    ),
  )
  assert.deepEqual(await calls(), [])
  for (const [suffix, id] of [
    [c.cwd, c.id],
    [a.id, a.id],
    [b.id, b.id],
  ]) {
    await row(suffix).getByRole('button').press('Enter')
    const target = page.locator('#target')
    await target.getByRole('heading', { name: 'Usage & limits' }).waitFor()
    assert.deepEqual(await calls(), [[{ kind: 'usage' }, id]])
    await target.getByRole('button', { name: 'Close' }).press('Enter')
  }
  await compare.press('Enter')
  assert.equal(await table.count(), 0)
  assert.equal(await range.count(), 0)
  assert.deepEqual(errors, [])
})
