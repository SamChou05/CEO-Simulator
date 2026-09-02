import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

test('the compact preview distinguishes independent stages from possible starts and resets after a trial', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for mission readiness checks')
  }
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 568 } })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
      import {createRoot} from 'react-dom/client'
      import {flushSync} from 'react-dom'
      import './src/style.css'
      import './src/workspace.css'
      import './src/themes.css'
      import Missions from './src/missions/Missions'
      const root=createRoot(document.querySelector('.modal'))
      window.sent=[]
      window.render=([p,plan])=>{
        if(plan)localStorage.setItem('relay:missions:draft:'+p.id,JSON.stringify(plan))
        flushSync(()=>root.render(<Missions panel={{kind:'missions'}} p={p} snapshot={{online:true,signedIn:true}}
          act={type=>window.sent.push(type)} open={()=>{}} close={()=>{}}/>))
      }
    `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const code = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  await page.route('https://relay.invalid/', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html data-theme="dark"><div class="app"><div class="shade panel-missions"><div class="modal"></div></div></div></html>',
    }),
  )
  await page.goto('https://relay.invalid/')
  await page.addStyleTag({ content: code('.css') })
  await page.addScriptTag({ content: code('.js') })
  const workers = ['A', 'B'].map((id, skin) => ({ id, name: id, skin, role: 'Engineer', chat: [] }))
  const p = {
    id: 'project',
    name: 'Release',
    cwd: '/fixture',
    workers,
    tasks: [],
    notes: [],
    issues: [
      { id: 'parked', worker: 'B', kind: 'exchange', deliveries: ['q'] },
      { id: 'other', worker: 'A', kind: 'decision change', task: 'old' },
    ],
    messages: [{ id: 'q', kind: 'question', from: 'A', to: 'B', state: 'sent' }],
    usage: { limits: { concurrent: 1 }, workers: workers.map((w) => ({ worker: w.id, active: false })) },
  }
  const steps = ['A', 'B', 'A'].map((worker, i) => ({
    id: 's' + i,
    title: 'Goal ' + i,
    worker,
    review: false,
    files: 'src/' + i,
    context: '',
    expected: '',
    deps: i === 2 ? ['s1'] : [],
    codeDeps: [],
  }))
  const plan = { missionId: 'run', goal: 'Publish', steps }
  const render = (project, draft) => page.evaluate((values) => window.render(values), [project, draft])
  await render(p, plan)
  const toggle = page.getByRole('button', { name: 'Launch preview' })
  const summary = page.locator('.ms-preview-summary')
  assert.match(await summary.innerText(), /2 independent · 1 of 1 slot free/)
  assert.match(await summary.innerText(), /1 of 3 could start · Stage 2 · Needs a free slot/)
  assert.ok(await summary.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await toggle.press('Enter')
  assert.doesNotMatch(await summary.innerText(), /could start|waiting/)
  const trial = page.getByLabel('Try a concurrent turn cap')
  await trial.fill('2')
  await page.getByText(/Trial · 2 of 3 could start/).waitFor()
  await trial.press('Escape')
  assert.match(await summary.innerText(), /1 of 3 could start/)
  await render({ ...p, paused: true })
  assert.match(await summary.innerText(), /0 of 3 could start/)
  await render({ ...p, usage: undefined })
  assert.match(await summary.innerText(), /First turn estimate unknown/)
  await render(
    { ...p, notes: [{ id: 'pin', decision: true, text: 'Changed', revision: 2 }], id: 'stale' },
    { ...plan, decisionRefs: [{ id: 'pin', revision: 1 }] },
  )
  assert.doesNotMatch(await summary.innerText(), /could start/)
  assert.deepEqual(await page.evaluate(() => window.sent), [])
  assert.deepEqual(errors, [])
})
