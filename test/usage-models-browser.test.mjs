import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'

async function panel(page) {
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
        import Usage from './src/usage/Usage'
        const root = createRoot(document.querySelector('.modal'))
        window.events = []
        window.show = p => flushSync(() => {
          document.documentElement.dataset.theme = innerWidth < 500 ? 'dark' : 'light'
          document.documentElement.style.setProperty('--accent', innerWidth < 500 ? '#ae9cff' : '#6755e7')
          root.render(<Usage p={p} panel={{kind:'usage'}} close={()=>{}}
            snapshot={{online:true,signedIn:true,defaultModel:'Account default',projects:[p]}}
            act={async type=>window.events.push(type)} open={panel=>window.events.push(panel)} />)
        })
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const code = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.setContent(
    '<div class="app"><div class="shade panel-usage"><div class="modal"></div></div></div>',
  )
  await page.addStyleTag({ content: code('.css') })
  await page.addScriptTag({ content: code('.js') })
}

async function fixture(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for the Usage panel tests')
  }
  t.after(() => browser.close())
  const page = await browser.newPage({
    offline: true,
    viewport: { width: 320, height: 640 },
    locale: 'en-US',
  })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(4500)
  await panel(page)

  const p = makeProject('History', '/fixture', 'main')
  p.model = 'Project default'
  p.workers = [{ id: 'A', name: 'Review', skin: 1, model: 'Current', nextSettings: { model: 'Next' } }]
  p.usage = {
    limits: { concurrent: 0, turns: 0, peer: 0 },
    roots: [],
    waits: [],
    workers: [{ worker: 'A', turns: 5, tokens: 55555, elapsedMs: 2200 }],
  }
  const show = () => page.evaluate((p) => window.show(p), p)
  const summary = page.getByText('Usage by model', { exact: true })
  const table = page.getByRole('table', { name: 'Usage by recorded model' })
  const button = (name) => table.getByRole('button', { name, exact: typeof name === 'string' })
  const fits = async () =>
    assert.deepEqual(
      await page
        .locator('.usage-models, .usage-models :is(table,th,td,button,li,.model-run-filters)')
        .evaluateAll((els) =>
          els.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.outerHTML.slice(0, 80)),
        ),
      [],
    )
  return { page, p, show, summary, table, button, fits, errors }
}

test('model history is optional, keeps settings and latest links separate, and makes no reads', async (t) => {
  const f = await fixture(t)
  if (!f) return
  const { page, p, show, summary, table, button, fits, errors } = f
  await show()
  assert.equal(await summary.count(), 0)

  const run = (n, effort, tokens) => ({
    id: 'run-' + n,
    turn: 'turn-' + n,
    status: 'completed',
    worker: 'A',
    startedAt: n,
    settings: effort ? { model: 'Alpha', effort } : undefined,
    meter: { tokens },
  })
  const long = 'Model' + 'Name'.repeat(20)
  p.tasks = [
    {
      id: 'id',
      title: 'Release ' + 'notes'.repeat(45),
      worker: 'A',
      status: 'completed',
      attempts: [
        run(1, 'high', 18),
        run(2, 'high'),
        run(3),
        { ...run(4), turn: undefined },
        { ...run(5, 'low', 0), settings: { model: long } },
      ],
    },
  ]
  p.messages = [
    {
      id: 'id',
      to: 'A',
      kind: 'message',
      text: 'Inspect delivery',
      state: 'acted',
      task: 'id',
      attempts: [run(6, 'low', 7)],
    },
  ]
  await show()
  assert.equal(await table.count(), 0)
  await summary.press('Enter')
  await table.waitFor()
  const details = page.locator('.usage-models')
  assert.match(await details.innerText(), /4 of 5 confirmed/)
  assert.match(await details.innerText(), /Excluded 1 attempt without turn confirmation/)
  assert.doesNotMatch(await details.innerText(), /Current|default|Next|55,555/)
  assert.deepEqual(await table.locator('tbody td').allTextContents(), [
    '3',
    '25Partial',
    '1',
    '0',
    '1',
    'Unknown',
  ])
  assert.match(await table.innerText(), /high × 2 · low × 1/)
  await fits()

  await button('Inspect 1 run for ' + long).press('Enter')
  const list = page.getByRole('region', { name: 'Confirmed runs' })
  await list.getByRole('combobox', { name: 'Reasoning' }).selectOption({ label: 'No recorded effort' })
  assert.match(await list.innerText(), /Unspecified effort/)
  assert.match(await list.innerText(), /0 tokens · Turn time unknown/)
  await fits()
  await list.getByRole('button', { name: 'Model summary' }).press('Enter')

  await button('Alpha').press('Space')
  await button(/Latest task/).press('Enter')
  await button(/Latest message/).press('Enter')
  assert.deepEqual(await table.locator('.model-effort td').allTextContents(), ['2', '18Partial', '1', '7'])
  await fits()
  await page.setViewportSize({ width: 1200, height: 800 })
  p.tasks[0].attempts[1].meter.tokens = 9
  await show()
  assert.equal(await button('Alpha').getAttribute('aria-expanded'), 'true')
  assert.deepEqual(await table.locator('.model-effort td').allTextContents(), ['2', '27', '1', '7'])
  await fits()
  await summary.press('Enter')
  await table.waitFor({ state: 'detached' })
  p.demo = true
  await show()
  assert.equal(await summary.count(), 0)
  assert.deepEqual(await page.evaluate(() => window.events), [
    { kind: 'task', id: 'id' },
    { kind: 'message', id: 'id' },
  ])
  assert.deepEqual(errors, [])
})

test('model and effort drilldowns rank reported readings, retain the original worker and link exact work', async (t) => {
  const f = await fixture(t)
  if (!f) return
  const { page, p, show, summary, button, fits, errors } = f
  const hour = 3600_000
  const now = Date.UTC(2026, 10, 16, 12)
  await page.clock.install({ time: now })
  p.workers.push({ id: 'B', name: 'Builder', archived: true, skin: 2 })
  const run = (n, hours, tokens) => ({
    id: 'run-' + n,
    turn: 'turn-' + n,
    worker: 'A',
    status: 'completed',
    startedAt: now - hours * hour,
    settings: { model: 'Alpha', effort: 'high' },
    meter: { tokens, elapsedMs: 1400 },
  })
  p.tasks = [
    {
      id: 'same',
      title: 'Review release notes',
      worker: 'A',
      status: 'working',
      attempts: [
        { ...run(0, 50, 100000), turn: undefined },
        {
          ...run(1, 6, 3000),
          worker: 'B',
          status: 'interrupted',
          meter: { tokens: 3000, partial: true, elapsedMs: 62000, timePartial: true },
        },
        { ...run(2, 1, 0), status: 'working', meter: { tokens: 0 } },
      ],
    },
  ]
  p.workers[0].run = { key: 'run-2', turn: 'turn-2', task: 'same' }
  p.messages = [
    {
      id: 'same',
      text: 'Audit packaging',
      kind: 'message',
      state: 'acted',
      task: 'same',
      to: 'A',
      attempts: [
        {
          ...run(3, 40, 5100),
          worker: 'missing',
          settings: { model: 'Beta', effort: 'low' },
          meter: { tokens: 5100 },
        },
        ...Array.from({ length: 8 }, (_, i) => ({
          ...run(i + 4, 192 + i, 10000 + i),
          settings: { model: 'Beta', effort: 'low' },
        })),
      ],
    },
  ]
  await show()
  await summary.press('Enter')
  const list = page.getByRole('region', { name: 'Confirmed runs' })
  const items = list.getByRole('listitem')
  const control = (name) => list.getByRole('combobox', { name, exact: true })
  const back = list.getByRole('button', { name: 'Model summary' })
  const runCount = button('Inspect 2 runs for Alpha')
  await runCount.press('Enter')
  assert.equal(await control('Model').inputValue(), 'model:Alpha')
  assert.equal(await items.count(), 2)
  assert.match(await items.first().innerText(), /Builder \(archived\)/)
  assert.match(await items.first().innerText(), /Run 2 .*interrupted/)
  assert.match(await items.first().innerText(), /3,000 tokens \(partial\) · 1m 02s turn time \(partial\)/)
  assert.match(await items.last().innerText(), /0 tokens so far · Turn in progress/)
  await items.first().getByRole('button').press('Enter')
  p.workers[1].name = 'Review'
  await show()
  assert.match(await items.first().innerText(), /Review \(B\) \(archived\)/)
  p.workers[1].name = 'Builder'
  await show()
  await fits()
  await back.press('Enter')
  assert.ok(await runCount.evaluate((el) => el === document.activeElement))
  await button('Alpha').press('Enter')
  await button('Inspect 2 runs for Alpha · high effort').press('Enter')
  assert.equal(await control('Reasoning').inputValue(), ':high')
  await back.press('Enter')
  assert.equal(await button('Alpha').getAttribute('aria-expanded'), 'true')

  await page.getByRole('button', { name: 'Inspect all runs' }).press('Enter')
  assert.equal(await items.count(), 6)
  assert.match(await items.first().innerText(), /10,007 tokens/)
  await list.getByRole('button', { name: 'Next' }).click()
  assert.equal(await items.count(), 5)
  await control('Started').selectOption({ label: 'Last 24 hours' })
  assert.equal(await items.count(), 2)
  assert.match(await items.first().innerText(), /3,000 tokens/)
  await control('Started').selectOption({ label: 'Last 7 days' })
  assert.equal(await items.count(), 3)
  assert.match(await items.first().innerText(), /Agent unavailable · Beta · low effort/)
  assert.match(await items.first().innerText(), /5,100 tokens · Turn time unknown/)
  await items.first().getByRole('button').press('Enter')
  await control('Sort by').selectOption({ label: 'Newest first' })
  assert.match(await items.first().innerText(), /Run 3 .*working/)
  await control('Reasoning').selectOption({ label: 'low' })
  assert.equal(await items.count(), 1)
  await control('Started').selectOption({ label: 'Last 24 hours' })
  assert.match(await list.innerText(), /No confirmed runs match/)
  await control('Model').selectOption({ label: 'Alpha' })
  assert.equal(await items.count(), 2)
  await page.clock.fastForward(19 * hour)
  await list.getByText('1 confirmed run', { exact: true }).waitFor()
  assert.equal(await items.count(), 1)
  await page.setViewportSize({ width: 1200, height: 800 })
  p.tasks[0].attempts[2].meter.tokens = 66
  await show()
  assert.match(await items.first().innerText(), /66 tokens so far/)
  p.tasks = []
  await show()
  assert.equal(await items.count(), 0)
  assert.equal(await control('Model').inputValue(), 'model:Alpha')
  await fits()
  assert.deepEqual(await page.evaluate(() => window.events), [
    { kind: 'task', id: 'same' },
    { kind: 'message', id: 'same' },
  ])
  assert.deepEqual(errors, [])
})

test('Usage counts each worker once, separates token subsets and labels partial coverage', async (t) => {
  const f = await fixture(t)
  if (!f) return
  const { page, p, show, fits, errors } = f
  const panel = page.getByRole('region', { name: 'Token breakdown' })
  await show()
  assert.equal(await panel.count(), 0)
  const [agent] = p.usage.workers
  agent.tokens = 100
  agent.breakdown = { inputTokens: 80, cachedInputTokens: 50, outputTokens: 20, reasoningTokens: 5 }
  p.workers.push({ id: 'B', name: 'Helper', skin: 2 })
  p.usage.workers.push({ worker: 'B', turns: 1, tokens: 30, elapsedMs: 600 })
  await show()
  assert.match(await panel.innerText(), /100 of 130 reported tokens/)
  p.usage.workers[1].breakdown = {
    inputTokens: 20,
    cachedInputTokens: 10,
    outputTokens: 10,
    reasoningTokens: 2,
  }
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 760 })
    await show()
    const text = await panel.innerText()
    assert.match(text, /Input\s+100\s+incl. 60 cached/)
    assert.match(text, /Output\s+30\s+incl. 7 reasoning/)
    assert.doesNotMatch(text, /available for/)
    assert.equal(await panel.evaluate((e) => e.scrollWidth <= e.clientWidth + 1), true)
    await fits()
  }
  p.demo = true
  await show()
  assert.equal(await panel.count(), 0)
  assert.deepEqual(errors, [])
})
