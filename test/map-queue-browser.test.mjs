import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { demo } from '../server/demo.mjs'

async function fixture(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for the Team map')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import {createRoot} from 'react-dom/client'
        import {flushSync} from 'react-dom'
        import '@fontsource-variable/inter/index.css'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import {TeamMap} from './src/office/TeamMap'
        const root = createRoot(document.getElementById('root'))
        window.opened = []
        window.show = ([p, accounts]) => flushSync(() => root.render(
          <TeamMap p={p} accounts={accounts} motion={false} open={panel => window.opened.push(panel)}/>
        ))
      `,
    },
    loader: { '.woff2': 'dataurl' },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 1100, height: 760 } })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  t.after(() => assert.deepEqual(errors, []))
  await page.setContent(
    '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<body style="margin:0"><div id="root" class="desk-space" style="height:100dvh"></div>',
  )
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const show = (...args) =>
    page.evaluate(async (args) => {
      window.show(args)
      await document.fonts.ready
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    }, args)
  return { page, show }
}

test('Map keeps approval and live work visible alongside independent queue and project pauses', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, show } = app
  const p = demo()
  p.demo = false
  p.cwd = '/fixture/orbit'
  p.paused = true
  const agent = p.workers[0]
  const task = p.tasks.find((row) => row.worker === agent.id)
  task.title = 'Check the compatibility of the latest release with all existing integrations'
  task.status = 'blocked'
  agent.queuePaused = true
  agent.accountId = 'studio'
  agent.run = { task: task.id, turn: 'current', settings: { model: 'gpt-5.3-codex', effort: 'high' } }
  p.issues = [
    { id: 'consent', task: task.id, worker: agent.id, kind: 'permission', title: 'Approve command' },
  ]
  const accounts = [
    { id: 'studio', name: 'Studio West Engineering', provider: 'codex', online: true, signedIn: true },
  ]
  const card = page.getByRole('button', { name: 'Focus ' + agent.name, exact: true })
  const badge = card.locator('.map-card-pause')
  const work = page.locator('.mi-work')
  const description = () => card.getAttribute('aria-description')
  for (const width of [910, 320]) {
    if (width === 320) await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
    await page.setViewportSize({ width, height: 720 })
    await show(p, accounts)
    await card.press('Enter')
    await work.waitFor()
    assert.match(await description(), /Needs you · Queue paused · Project paused/)
    assert.match(await description(), /Studio West Engineering · Current turn · gpt-5.3-codex/)
    assert.equal(await badge.getAttribute('title'), 'Queue paused · Project paused')
    assert.match(await work.innerText(), /Queue paused · Project paused · New turns wait/)
    assert.match(await work.innerText(), /Needs you/)
    assert.ok(await work.locator('.mi-wait').isVisible())
    assert.ok(await work.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    assert.ok(
      await card.evaluate((el) => {
        const box = (selector) => el.querySelector(selector).getBoundingClientRect()
        const icon = box('.map-card-pause')
        return (
          icon.width > 0 &&
          icon.left >= box('.map-card-task').right &&
          icon.bottom <= box('.map-card-head').top &&
          box('.map-card-account').bottom <= box('.model-hint').top &&
          el.scrollWidth <= el.clientWidth &&
          el.scrollHeight <= el.clientHeight
        )
      }),
      'pause, task and model fit at ' + width,
    )
    await work.locator('.mi-wait').press('Enter')
    assert.deepEqual(await page.evaluate(() => window.opened.pop()), { kind: 'issue', id: 'consent' })
    if (width === 910) await card.press('Enter')
  }

  p.paused = false
  p.issues = []
  task.status = 'working'
  await show(p, accounts)
  assert.match(await description(), /Working · Queue paused/)
  assert.doesNotMatch(await work.innerText(), /Project paused/)
  p.paused = true
  agent.queuePaused = false
  agent.run = { delivery: 'message', turn: 'next' }
  await show(p, accounts)
  assert.match(await description(), /Reviewing message · Team lead · Working · Project paused/)
  assert.match(await work.innerText(), /Project paused · New turns wait/)
  assert.doesNotMatch(await work.innerText(), /Queue paused/)
  agent.queuePaused = true
  p.activityStale = true
  await show(p, accounts)
  assert.match(await description(), /Offline/)
  assert.doesNotMatch(await description(), /paused/i)
  assert.equal(await badge.count(), 0)
  assert.doesNotMatch(await work.innerText(), /paused/i)
  p.activityStale = false
  delete agent.run
  task.status = 'queued'
  await show(p, accounts)
  assert.match(await description(), /Queued · Queue paused · Project paused/)
  assert.equal(await card.locator('.map-card-state').textContent(), 'Paused')
  agent.queuePaused = p.paused = false
  await show(p, accounts)
  assert.equal(await badge.count(), 0)
  assert.equal(await card.locator('.map-card-state').textContent(), 'Queued')
  assert.doesNotMatch(await work.innerText(), /paused/i)
})

function questionProject() {
  const workers = ['Ada', 'Ben'].map((id, skin) => ({ id, name: id, role: 'Engineer', skin, chat: [] }))
  const task = { id: 'task', at: 1, title: 'Prepare release', worker: 'Ada', status: 'waiting', deps: [] }
  const q = {
    id: 'ask',
    from: 'Ada',
    to: 'Ben',
    task: task.id,
    kind: 'question',
    text: 'Which endpoint?',
    state: 'received',
    at: 2,
    receivedAt: 3,
    attempt: 'original',
  }
  const issue = {
    id: 'issue',
    kind: 'question',
    peerQuestion: true,
    message: q.id,
    worker: 'Ada',
    task: task.id,
    at: 4,
    title: 'Private question',
    reason: 'Private reason',
  }
  const other = { ...q, id: 'other', attempt: 'live', text: 'Which branch?' }
  return {
    id: 'p',
    name: 'Release',
    workers,
    tasks: [task],
    issues: [issue],
    messages: [q, other],
    notes: [],
    events: [],
  }
}

test('Map labels an escalated edge before inspection, including icon-only lanes', async (t) => {
  const ui = await fixture(t)
  if (!ui) return
  const { page, show } = ui
  const p = questionProject()
  const [q, other] = p.messages
  const single = { ...p, messages: [q] }
  const edge = page.locator('.team-map-link')
  const inbox = edge.and(
    page.getByRole('button', { name: /Ada → Ben · Question · Received · Answer in Inbox/ }),
  )
  const diamond = ['Lead', 'Ada', 'Cy', 'Ben', 'Eve'].map((id, skin) => ({
    id,
    name: id,
    role: 'Engineer',
    skin,
    chat: [],
  }))
  for (const [width, workers, label] of [
    [1180, p.workers, 'Answer in Inbox'],
    [320, p.workers, 'Answer in Inbox'],
    [390, diamond, 'Answer'],
    [320, diamond, ''],
  ]) {
    await page.setViewportSize({ width, height: 660 })
    await show({ ...single, workers })
    assert.ok(await inbox.locator('.lucide-inbox').isVisible())
    assert.equal(await inbox.getAttribute('title'), 'Ada → Ben · Question · Received · Answer in Inbox')
    assert.equal(await inbox.innerText(), label)
    assert.ok(
      await inbox.evaluate((el) =>
        [el, ...el.querySelectorAll('span')].every((n) => n.scrollWidth <= n.clientWidth),
      ),
    )
  }
  await inbox.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.opened), [])
  await page.keyboard.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.opened), [{ kind: 'message', id: q.id }])
  await page.keyboard.press('Escape')
  await show({ ...p, messages: [...p.messages, { ...other, id: 'third' }] })
  assert.equal(await inbox.locator('b').innerText(), '+2')

  // A permission on the same pair retains priority and its own action.
  const [task] = p.tasks
  const parent = { ...task, id: 'parent', worker: 'Ben', status: 'working', title: 'Parent' }
  await show({
    ...single,
    tasks: [parent, { ...task, parent: parent.id }],
    issues: [
      ...p.issues,
      { id: 'permit', kind: 'permission', worker: 'Ada', task: task.id, at: 7, title: 'Verify action' },
    ],
  })
  assert.match(await inbox.getAttribute('title'), /^Ben delegated to Ada .*Review permission/)
  assert.equal(await inbox.locator('span').innerText(), 'Delegated')
  await inbox.press('Enter')
  await page.keyboard.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.opened.pop()), { kind: 'issue', id: 'permit' })

  const layers = page.getByRole('group', { name: 'Map layers' })
  await layers.getByRole('button', { name: 'Work' }).press('Space')
  assert.equal(await inbox.count(), 0)
  assert.equal(await edge.locator('.lucide-inbox').count(), 0)
  await layers.getByRole('button', { name: 'Messages' }).press('Space')
  assert.equal(await inbox.innerText(), 'Answer in Inbox')
})

test('Map receipts distinguish an open Inbox question from specialist work without changing the target', async (t) => {
  const ui = await fixture(t)
  if (!ui) return
  const { page, show } = ui
  await page.setViewportSize({ width: 320, height: 700 })
  const p = questionProject()
  const {
    workers,
    messages: [q, other],
    tasks: [task],
    issues: [issue],
  } = p
  const running = [workers[0], { ...workers[1], run: { key: 'live', delivery: 'other', turn: 'working' } }]
  await show({ ...p, workers: running, issues: [] })
  await page.locator('.team-map-link').press('Enter')
  const row = page.locator('.mi-row').filter({ hasText: q.text })
  const state = row.locator('.mi-state')
  assert.match(await state.innerText(), /Received · Reply pending/)
  await show({ ...p, workers: running })
  assert.match(await state.innerText(), /Received · Answer in Inbox/)
  assert.equal(await row.getAttribute('data-receipt'), 'reply')
  assert.doesNotMatch(await row.innerText(), /Private/)
  assert.match(
    await page.locator('.mi-row').filter({ hasText: other.text }).innerText(),
    /Received · Reply pending/,
  )
  assert.ok(await row.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await row.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.opened), [{ kind: 'message', id: q.id }])
  for (const change of [
    { issues: [{ ...issue, closed: 'Answered' }] },
    { issues: [{ ...issue, peerQuestion: false }] },
    { issues: [{ ...issue, at: 2 }] },
    { issues: [{ ...issue, id: '' }] },
    { issues: [{ ...issue, task: 'elsewhere' }] },
    { issues: [{ ...issue, worker: 'Ben' }] },
    { issues: [issue, { ...issue, id: 'another' }] },
    { issues: [issue, { ...issue, closed: 'Past', message: 'other' }] },
    { messages: [q, { ...q, from: 'missing' }] },
    { messages: [q, { ...other, kind: 'message', from: 'Ben', to: 'Ada', replyTo: q.id }] },
    { messages: [{ ...q, result: 'Already replied' }] },
    { messages: [{ ...q, state: 'sent' }] },
    { workers: [...workers, { ...workers[0], archived: true }] },
    { tasks: [] },
    { tasks: [{ ...task, status: 'completed' }] },
    { tasks: [task, { ...task }] },
    { tasks: [{ ...task, worker: 'Ben' }] },
    { workers: [workers[0], { ...workers[1], run: { key: q.attempt, delivery: q.id, turn: 'original' } }] },
    { activityStale: true },
    { storageHold: { id: 'hold', since: 4 } },
  ]) {
    await show({ ...p, ...change })
    assert.equal(await page.getByText(/Answer in Inbox/).count(), 0, JSON.stringify(change))
    assert.equal(await page.locator('.team-map-link .lucide-inbox').count(), 0, JSON.stringify(change))
  }
})
