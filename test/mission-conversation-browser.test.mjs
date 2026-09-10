import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

async function mount(page) {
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
        import { useModalFocus } from './src/ModalFocus'
        import Missions from './src/missions/Missions'
        const root = createRoot(document.querySelector('#root'))
        const panel = {kind:'missions'}
        window.routes = []
        const unexpected = () => { throw Error('Unexpected action') }
        function Shell({p}) {
          const focus = useModalFocus('panel', panel)
          return <div {...focus} className="app">
            <div className="shade panel-missions">
              <div className="modal" role="dialog" data-active-layer="panel" tabIndex={-1}>
                <Missions p={p} panel={panel} open={next => window.routes.push(next)}
                  act={unexpected} close={unexpected} snapshot={{online:true,signedIn:true,projects:[p]}}/>
              </div>
            </div>
          </div>
        }
        window.render = p => flushSync(() => root.render(<Shell p={p}/>))
        window.addEventListener('keydown',e=>{ if(e.key==='Escape'&&!e.defaultPrevented)unexpected() })
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  const body = '<!doctype html><style>' + output('.css') + '</style><div id="root"></div>'
  await page.route('https://relay.invalid/', (route) => route.fulfill({ contentType: 'text/html', body }))
  await page.goto('https://relay.invalid/')
  await page.addScriptTag({ content: output('.js') })
}

function project() {
  const task = (id, worker, status = 'queued') => ({ id, worker, title: id, at: 1, status, deps: [] })
  const message = (id, task, kind, from, to, text, at) => ({
    id,
    task,
    from,
    to,
    text,
    at,
    kind,
    state: 'received',
  })
  return {
    id: 'fixture',
    name: 'Release',
    branch: 'main',
    issues: [],
    events: [],
    notes: [],
    workers: ['captain', 'web', 'api'].map((id, skin) => ({
      id,
      skin,
      role: 'Developer',
      name: skin ? 'QA' : 'Captain',
      chat: [],
      lead: !skin,
    })),
    tasks: [
      task('release', 'captain', 'working'),
      { ...task('verify', 'web', 'waiting'), deps: ['release'] },
      { ...task('scripts', 'api', 'completed'), parent: 'release', result: 'Passed lint' },
      task('old', 'api', 'completed'),
    ],
    missions: [
      {
        id: 'ship',
        at: 2,
        goal: 'Release',
        steps: [
          { id: 'a', task: 'release' },
          { id: 'b', task: 'verify' },
        ],
      },
      { id: 'prior', at: 1, goal: 'Release', steps: [{ id: 'a', task: 'old' }] },
    ],
    messages: [
      {
        ...message('q', 'release', 'question', 'captain', 'api', 'Tests ready?', 1),
        state: 'acted',
        result: 'Unit tests passed',
      },
      {
        ...message('r', 'old', 'message', 'api', 'captain', 'Unit tests passed', 2),
        replyTo: 'q',
        resume: 'release',
      },
      message('elsewhere', 'old', 'message', 'api', 'captain', 'Other mission', 3),
      message('handoff', 'scripts', 'handoff', 'api', 'web', 'Review changes', 4),
      {
        ...message('new', undefined, 'handoff', 'web', 'api', 'New patch', 5),
        usageRoot: 'task:release',
        remaining: 'x'.repeat(280),
        state: 'sent',
        defer: true,
      },
    ],
  }
}

test('Mission conversation follows task links, shows each exchange once and opens exact sources', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 568 }, offline: true })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(3000)
  await mount(page)
  const p = project()
  const render = () => page.evaluate((data) => window.render(data), p)
  await render()
  const toggle = page.getByRole('button', { name: 'Mission conversation', exact: true })
  const feed = page.getByRole('region', { name: 'Mission conversation' })
  const row = (name) => feed.getByRole('button', { name })
  assert.equal(await feed.count(), 0)
  await toggle.press('Enter')
  await row(/Stage 2.*QA \(web\).*Waiting for release/).waitFor()
  assert.equal(await row(/Unit tests passed/).count(), 1)
  assert.match(await row(/Unit tests passed/).innerText(), /QA \(api\) → Captain/)
  assert.match(await row(/Tests ready/).innerText(), /Answered/)
  assert.match(await row(/New patch/).innerText(), /Latest handoff/)
  assert.match(await row(/New patch/).innerText(), /Next assignment/)
  assert.equal(await row(/Review changes/).count(), 1)
  assert.doesNotMatch(await feed.innerText(), /Other mission/)
  assert.ok(await feed.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await row(/Unit tests passed/).press('Enter')
  await row(/Passed lint/).press('Space')
  await row(/Stage 2/).press('Enter')
  assert.deepEqual(await page.evaluate(() => window.routes), [
    { kind: 'message', id: 'r' },
    { kind: 'task', id: 'scripts' },
    { kind: 'task', id: 'verify' },
  ])
  p.messages[1].state = 'acted'
  p.messages[4].defer = false
  p.issues.push({
    id: 'hold',
    kind: 'exchange',
    worker: 'api',
    deliveries: ['new'],
    title: 'Review exchange',
  })
  p.messages.push({ ...p.messages[3] })
  p.tasks[1].worker = 'api'
  await render()
  assert.match(await row(/Unit tests passed/).innerText(), /Acted on/)
  assert.match(await row(/New patch/).innerText(), /On hold/)
  assert.equal(await row(/Review changes/).count(), 0)
  await row(/Stage 2.*QA \(api\)/).press('Escape')
  assert.ok(await toggle.evaluate((el) => el === document.activeElement))
  await page.setViewportSize({ width: 1200, height: 800 })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  await toggle.press('Space')
  await page.locator('.ms-picker select').selectOption('prior')
  assert.equal(await feed.count(), 0)
  await toggle.press('Enter')
  await row(/Other mission/).waitFor()
  assert.doesNotMatch(await feed.innerText(), /Passed lint|Unit tests passed|New patch/)
  assert.deepEqual(errors, [])
})
