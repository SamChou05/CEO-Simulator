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

async function fixture(t) {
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
  t.after(() => assert.deepEqual(errors, []))
  return page
}

test('Mission conversation follows task links, shows each exchange once and opens exact sources', async (t) => {
  const page = await fixture(t)
  if (!page) return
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
})

test('Stage updates distinguish paused namesakes and open each question and thread by ID', async (t) => {
  const page = await fixture(t)
  if (!page) return
  const p = project()
  p.tasks[0].status = 'waiting'
  const [owner, web] = p.workers
  for (const w of p.workers) w.queuePaused = true
  p.messages = ['web', 'api'].map((to) => ({
    id: 'ask-' + to,
    task: 'release',
    kind: 'question',
    from: 'captain',
    to,
    text: 'Ready?',
    at: 3,
    state: 'sent',
  }))
  const render = () => page.evaluate((data) => window.render(data), p)
  const stage = page
    .getByRole('complementary', { name: 'Stage updates' })
    .locator('.ms-update')
    .filter({ hasText: '1. release' })
  const link = (name) => stage.getByRole('button', { name, exact: true })
  const paused = (name) => link('Queue paused · Open ' + name + ' to resume')
  await render()
  assert.equal(await link('Question for QA · web').count(), 1)
  await link('Question for QA · web').press('Enter')
  await paused('QA · api').press('Space')
  await paused('Captain').press('Enter')
  p.workers.reverse()
  owner.name = 'QA'
  await render()
  await link('Question for QA · api').press('Enter')
  await paused('QA · web').press('Enter')
  await paused('QA · aptain').press('Space')
  assert.deepEqual(await page.evaluate(() => window.routes), [
    { kind: 'message', id: 'ask-web' },
    { kind: 'thread', id: 'api' },
    { kind: 'thread', id: 'captain' },
    { kind: 'message', id: 'ask-api' },
    { kind: 'thread', id: 'web' },
    { kind: 'thread', id: 'captain' },
  ])
  web.name = 'Web'
  await render()
  assert.equal(await link('Question for Web').count(), 1)
  assert.equal(await paused('Web').count(), 1)
  assert.equal(await paused('QA · web').count(), 0)
})

test('long mission history keeps outstanding exchanges and focused receipts reachable across refresh', async (t) => {
  const page = await fixture(t)
  if (!page) return
  const p = project()
  const [ask, reply, foreign, handoff] = p.messages
  Object.assign(ask, { task: 'verify' })
  Object.assign(reply, { resume: 'verify', state: 'sent' })
  p.issues = [{ id: 'held', kind: 'effort', worker: 'api', message: 'check', title: 'Check reasoning' }]
  const held = { ...ask, id: 'check', state: 'sent', text: 'Check pricing?', result: undefined }
  const history = Array.from({ length: 5000 }, (_, i) => ({
    id: 'm-' + i,
    task: i % 2 ? 'release' : 'verify',
    kind: 'message',
    from: 'api',
    to: 'web',
    text: 'Finding ' + i + '!',
    at: 10000 - i,
    ...(i % 2 ? { state: 'sent', defer: true } : { state: 'acted' }),
  }))
  p.messages = [...history, ask, reply, foreign, handoff, held]
  for (const w of p.workers) w.missionVersion = 'a'.repeat(64)
  const render = () => page.evaluate((data) => window.render(data), p)
  await render()
  const toggle = page.getByRole('button', { name: 'Mission conversation', exact: true })
  const feed = page.getByRole('region', { name: 'Mission conversation' })
  const row = (name) => feed.getByRole('button', { name })
  const active = () => page.evaluate(() => document.activeElement.innerText)
  const visible = () =>
    feed.evaluate((el) => {
      const a = document.activeElement.getBoundingClientRect()
      const b = el.getBoundingClientRect()
      return a.top >= Math.max(0, b.top) - 1 && a.bottom <= Math.min(innerHeight, b.bottom) + 1
    })
  await toggle.press('Enter')
  await page.keyboard.press('Tab')
  assert.equal(await active(), 'Jump to pending reply')
  assert.ok((await feed.getByRole('button').count()) < 60)
  assert.match(await feed.innerText(), /5004 messages/)
  assert.match(await row(/Review changes/).innerText(), /Latest handoff/)
  assert.match(await row(/Check pricing/).innerText(), /On hold/)
  assert.equal(await row(/Other mission/).count(), 0)
  await page.keyboard.down('Space')
  p.messages.unshift({ ...history[0], id: 'new', at: 11000, text: 'Fresh update!' })
  await render()
  await page.keyboard.up('Space')
  assert.match(await active(), /QA \(api\) → Captain.*Unit tests passed/s)
  assert.ok(await visible())
  await page.keyboard.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.routes), [{ kind: 'message', id: 'r' }])
  reply.state = 'acted'
  await render()
  assert.match(await active(), /Acted on.*Unit tests passed/s)
  assert.ok(await visible())
  assert.equal(await row('Jump to pending reply').count(), 0)
  Object.assign(held, { from: 'web', state: 'received', receivedAt: 3 })
  const escalation = {
    id: 'review',
    kind: 'question',
    peerQuestion: true,
    worker: 'web',
    message: held.id,
    task: held.task,
    title: 'Review peer question',
    at: 4,
  }
  p.issues = [escalation]
  await render()
  assert.match(await row(/Check pricing/).innerText(), /Received · Answer in Inbox/)
  escalation.closed = 'Resolved'
  await render()
  assert.doesNotMatch(await row(/Check pricing/).innerText(), /Answer in Inbox/)
  await page.keyboard.press('Escape')
  await toggle.press('Enter')
  await feed.getByText('Ask an agent', { exact: true }).press('Enter')
  const text = feed.getByRole('textbox', { name: 'Question' })
  await text.fill('Do not send this draft')
  const more = row(/Show more for stage 1/)
  assert.match(await more.innerText(), /21 of 2501 messages/)
  await more.press('Enter')
  assert.match(await active(), /Finding 41!/)
  assert.ok(await visible())
  assert.match(await more.innerText(), /61 of 2501 messages/)
  assert.match(await row(/Show more for stage 2/).innerText(), /21 of 2504 messages/)
  // Push the focused message beyond the new page boundary without losing
  // keyboard position. Other stages and the current question stay intact.
  p.messages.unshift(
    ...Array.from({ length: 45 }, (_, i) => ({
      ...history[1],
      id: 'batch-' + i,
      at: 12000 + i,
      text: 'Updated finding',
    })),
  )
  await render()
  assert.match(await active(), /Finding 41!/)
  assert.ok(await visible())
  assert.equal(await text.inputValue(), 'Do not send this draft')
  assert.ok(await feed.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  p.messages.splice(0, 45)
  p.id = 'unrelated'
  await render()
  assert.equal(await feed.count(), 0)
  await toggle.press('Enter')
  assert.equal(await row(/Finding 41!/).count(), 0)
  await feed.getByText('Ask an agent', { exact: true }).press('Enter')
  assert.equal(await text.inputValue(), '')
})
