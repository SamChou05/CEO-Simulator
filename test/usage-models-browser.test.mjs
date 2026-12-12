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

test('model history is optional, keeps settings and latest links separate, and makes no reads', async (t) => {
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
  const button = (name) => table.getByRole('button', { name })
  const fits = async () =>
    assert.deepEqual(
      await page
        .locator('.usage-models, .usage-models :is(table,th,td,button)')
        .evaluateAll((els) =>
          els.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.outerHTML.slice(0, 80)),
        ),
      [],
    )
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
