import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

// Worker, issue, task, mission and event IDs deliberately collide across projects.
function project(name, limit = 2) {
  const at = Date.now() - 60_000
  const task = { worker: 'lead', at, deps: [], context: '', expected: '' }
  const run = { task: 'policy', turn: 'current' }
  const workers = [
    { id: 'lead', name: 'Nova', role: 'Engineer', skin: 1, chat: [], run },
    { id: 'qa', name: 'Pip', role: 'QA', skin: 2, chat: [] },
  ]
  return {
    id: name.toLowerCase(),
    name,
    branch: 'main',
    workers,
    brief: { goals: '', constraints: '', conventions: '' },
    messages: [],
    notes: [],
    tasks: [
      { ...task, id: 'prep', title: 'Prepare fixtures', status: 'completed' },
      { ...task, id: 'policy', title: 'Set the link lifetime', status: 'blocked' },
      { ...task, id: 'test', worker: 'qa', title: 'Resume ' + name + ' checks', status: 'interrupted' },
      { ...task, id: 'client', worker: 'qa', title: 'Check redirects', status: 'waiting', deps: ['policy'] },
    ],
    issues: [
      {
        id: 'decision',
        kind: 'question',
        title: 'Retain ' + name + ' links?',
        reason: 'Check the redirect at ' + 'web/auth/'.repeat(10) + 'redirect.ts',
        worker: 'lead',
        task: 'policy',
        at,
      },
    ],
    events: [
      { id: 'event', kind: 'task', worker: 'lead', text: name + ' fixtures prepared', ref: 'prep', at },
    ],
    missions: [
      {
        id: 'launch',
        goal: 'Launch ' + name + ' sessions',
        at,
        steps: ['prep', 'policy'].map((id) => ({ id, task: id })),
      },
    ],
    usage: {
      limits: { concurrent: limit, turns: 0, peer: 0 },
      waits: [],
      roots: [],
      workers: workers.map((w) => ({ worker: w.id, active: !!w.run, turns: 1, elapsedMs: 1000 })),
    },
  }
}

async function harness() {
  const result = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import { createRoot } from 'react-dom/client'
        import { flushSync } from 'react-dom'
        import '@fontsource-variable/inter/index.css'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import { Overview } from './src/overview/Overview'
        const root = createRoot(document.querySelector('.work-inner'))
        window.calls = []
        const go = (panel, p) => window.calls.push(['go',panel,p?.id])
        const nav = (page, p) => window.calls.push(['nav',page,p?.id])
        window.render = (projects, snapshot) => flushSync(() => root.render(
          <Overview snapshot={snapshot} projects={projects} go={go} nav={nav} />
        ))
      `,
    },
    loader: { '.woff2': 'dataurl' },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const output = (ext) => result.outputFiles.find((f) => f.path.endsWith(ext)).text
  return `<!doctype html><meta name="viewport" content="width=device-width"><style>${output('.css')}</style><body style="margin:0">
    <div class="app"><main><section class="work"><div class="work-inner"></div></section></main></div>
    <script>${output('.js')}</script>`
}

async function setup(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for overview checks')
  }
  t.after(() => browser.close())
  const html = await harness()
  const origin = 'http://127.0.0.1:49196/'
  const page = await browser.newPage()
  await page
    .context()
    .route('**/*', (route) =>
      route.request().url() === origin
        ? route.fulfill({ contentType: 'text/html', body: html })
        : route.abort(),
    )
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(3000)
  await page.goto(origin)
  const render = (projects, snapshot) => page.evaluate((args) => window.render(...args), [projects, snapshot])
  const button = (name) => page.getByRole('button', { name })
  const signal = (region, name) => page.getByRole('region', { name: region }).getByRole('button', { name })
  const follow = async (link, p, target) => {
    await link.click()
    assert.deepEqual(await page.evaluate(() => window.calls.splice(0)), [
      [typeof target === 'string' ? 'nav' : 'go', target, p.id],
    ])
  }

  return { page, errors, render, button, signal, follow }
}

test('overview identifies the exact escalated exchange among identical questions', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { page, errors, render, follow } = ui
  const p = project('Garden')
  const [asker, specialist] = p.workers
  asker.name = 'Alex'
  specialist.name = 'Robin'
  p.workers.push({ ...asker, id: 'other', run: undefined }, { ...specialist, id: 'review' })
  const task = p.tasks[1]
  task.title = 'Publish checkout API'
  p.tasks.push({ ...task, id: 'billing', worker: 'other', title: 'Prepare billing API' })
  const question = {
    id: 'ask',
    kind: 'question',
    state: 'received',
    at: task.at,
    from: asker.id,
    to: specialist.id,
    task: task.id,
    text: 'Which schema version?',
  }
  p.messages = [question, { ...question, id: 'next', task: 'billing', from: 'other', to: 'review' }]
  const issue = {
    ...p.issues[0],
    message: 'ask',
    peerQuestion: true,
    title: question.text,
    reason: 'Old name',
  }
  p.issues = [issue, { ...issue, id: 'second', worker: 'other', message: 'next', task: 'billing' }]
  const needs = page.getByRole('region', { name: 'Needs you' })
  const row = needs.getByRole('button', { name: /Which schema version/ })
  await page.setViewportSize({ width: 320, height: 740 })
  await render([project('Harbor'), p])
  assert.equal(await row.count(), 2)
  const first = row.filter({ hasText: task.title })
  assert.match(await first.innerText(), /Garden[\s\S]*1 downstream task[\s\S]*Alex · lead → Robin · qa/)
  assert.doesNotMatch(await first.innerText(), /Old name|billing/)
  await first.focus()
  p.workers.reverse()
  await render([p])
  await page.keyboard.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.calls.splice(0)), [
    ['go', { kind: 'issue', id: 'decision' }, p.id],
  ])
  await follow(needs.getByTitle('Open Alex · lead thread in Garden'), p, { kind: 'thread', id: 'lead' })
  await follow(row.filter({ hasText: 'Alex · other → Robin · review' }), p, { kind: 'issue', id: 'second' })
  assert.ok(await needs.evaluate((el) => el.scrollWidth <= el.clientWidth))
  for (const overrides of [
    { activityStale: true },
    { tasks: p.tasks.map((t) => (t === task ? { ...t, worker: 'other' } : t)) },
    { issues: [issue, { ...issue, id: 'also-open' }] },
    { workers: [...p.workers, asker] },
    { tasks: [...p.tasks, task] },
    { messages: [...p.messages, question] },
    { messages: [...p.messages, { ...question, id: 'response', replyTo: question.id }] },
    { workers: p.workers.map((w) => (w === specialist ? { ...w, run: { delivery: question.id } } : w)) },
    { issues: [{ ...issue, kind: 'permission' }] },
  ]) {
    await render([{ ...p, ...overrides }])
    assert.doesNotMatch(await needs.innerText(), /Publish checkout API|Alex · lead → Robin/)
    assert.equal(await needs.getByTitle('Open Alex · lead thread in Garden').count(), 0)
  }
  // Ranking uses creation time, whereas opening a panel resolves by stored ID.
  // Change the snapshot while the safe button has keyboard focus.
  const ordinary = { ...project('Garden').issues[0], at: issue.at - 1, worker: 'other' }
  for (const issues of [
    [issue, { ...issue, closed: 'answered' }],
    [issue, ordinary],
    [ordinary, { ...issue, at: ordinary.at - 1 }],
  ]) {
    await render([{ ...p, issues: [issue] }])
    await first.focus()
    await render([{ ...p, issues }])
    const target = needs.getByRole('button', { name: /Which schema version|Retain Garden links/ })
    assert.ok(await target.isDisabled())
    assert.equal(await needs.getByRole('button', { name: /thread/ }).count(), 0)
    await page.keyboard.press('Enter')
    assert.deepEqual(await page.evaluate(() => window.calls.splice(0)), [])
  }
  assert.deepEqual(errors, [])
})

test('overview routes overlapping IDs and isolates demo history', { timeout: 25_000 }, async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { page, errors, render, button, signal, follow } = ui
  const demo = { ...project('Orbit'), demo: true }
  const live = [project('Garden'), project('Harbor', 3)]
  live[1].tasks.push({
    ...live[1].tasks[3],
    id: 'verify',
    title: 'Verify fixture changes',
    deps: ['prep'],
    codeDeps: ['prep'],
    waitReason: 'Integrate the fixture commit before running the checks.',
  })
  const mixed = [demo, ...live]
  await render(mixed)
  await page.getByText('Since your last review', { exact: true }).waitFor()
  assert.doesNotMatch(await page.locator('.work').innerText(), /Orbit/)
  for (const p of live) {
    const card = page.getByRole('article', { name: p.name })
    await follow(signal('Needs you', p.issues[0].title), p, { kind: 'issue', id: 'decision' })
    await follow(page.getByTitle('Open Nova thread in ' + p.name), p, { kind: 'thread', id: 'lead' })
    await follow(signal('Work to check', p.tasks[2].title), p, { kind: 'task', id: 'test' })
    await follow(card.getByRole('button', { name: 'Check redirects' }), p, { kind: 'task', id: 'client' })
    await follow(card.getByRole('button', { name: 'Open prerequisite' }), p, { kind: 'task', id: 'policy' })
    await follow(button('Open ' + p.name + ' office'), p, 'office')
    // The same mission now labels its task history. Check both destinations.
    const mission = card.getByRole('button', { name: p.missions[0].goal })
    assert.match(await mission.innerText(), /1 of 2 complete/)
    assert.equal(await mission.locator('progress').evaluate((el) => el.position), 0.5)
    await follow(mission, p, { kind: 'missions', id: 'launch' })
    await follow(
      button('Usage & limits for ' + p.name + ', 1 of ' + p.usage.limits.concurrent + ' turns active'),
      p,
      { kind: 'usage' },
    )
    const event = button(p.events[0].text)
    assert.ok((await event.innerText()).includes(p.missions[0].goal))
    await follow(event, p, { kind: 'task', id: 'prep' })
  }
  await follow(signal('Work to check', 'Verify fixture changes'), live[1], { kind: 'task', id: 'verify' })
  await follow(signal('Work to check', 'Inspect checkout'), live[1], { kind: 'git', worker: 'qa' })

  await page.setViewportSize({ width: 390, height: 844 })
  await page.evaluate(() => document.fonts.ready)
  const clipped = await page.locator('.work, .work-inner, .work button').evaluateAll((nodes) =>
    nodes
      .filter((el) => {
        const box = el.getBoundingClientRect()
        return (
          box.left < -1 ||
          box.right > innerWidth + 1 ||
          (!el.matches('button') && el.scrollWidth > el.clientWidth + 1)
        )
      })
      .map((el) => el.className || el.textContent),
  )
  assert.deepEqual(clipped, [])

  const mark = button('Mark reviewed')
  await render([demo])
  await page.getByRole('heading', { name: 'Demo projects' }).waitFor()
  assert.doesNotMatch(await page.locator('.work').innerText(), /Garden|Harbor/)
  await follow(button(demo.issues[0].title), demo, { kind: 'issue', id: 'decision' })
  await button(demo.events[0].text).waitFor()
  await mark.click()
  await button(demo.events[0].text).waitFor({ state: 'hidden' })
  assert.equal(await page.evaluate(() => localStorage.getItem('relay:read')), null)
  await page.reload()
  await render([demo])
  assert.equal(await button(/fixtures prepared/).count(), 0)
  await render(mixed)
  for (const p of live) await button(p.events[0].text).waitFor()
  await mark.click()
  await page.reload()
  await render(mixed)
  await page.getByText('You’re up to date.').waitFor()
  assert.equal(await button(/fixtures prepared/).count(), 0)
  await render([demo])
  assert.equal(await button(/fixtures prepared/).count(), 0)

  const queued = project('Solo')
  const pending = { ...queued.tasks[0], status: 'queued', title: 'Plan migration' }
  await render([
    {
      ...queued,
      workers: [{ ...queued.workers[0], run: undefined }],
      tasks: [pending],
      missions: [],
      usage: undefined,
      issues: [],
      events: [{ ...queued.events[0], text: 'Assigned “Plan migration”' }],
    },
  ])
  await page.getByText('Plan migration', { exact: true }).waitFor()

  // Aggregate connectivity stays green while one account is missing.
  // Both projects reuse the same local agent and task IDs.
  const roster = {
    ...queued,
    workers: [{ ...queued.workers[0], run: undefined, accountId: 'work' }],
    tasks: [pending],
    missions: [],
    usage: undefined,
    issues: [],
    events: [],
  }
  const neighbor = {
    ...roster,
    id: 'other',
    name: 'Other',
    workers: [{ ...roster.workers[0], accountId: 'default' }],
  }
  const online = { online: true, signedIn: true }
  const primary = { ...online, provider: 'codex', id: 'default', name: 'Personal' }
  const work = { ...primary, id: 'work', name: 'Studio' }
  const projects = [neighbor, roster]
  await render(projects, { ...online, accounts: [primary] })
  const attention = page.getByRole('region', { name: 'Work to check' })
  assert.equal(await attention.locator('.ov-signal').count(), 1)
  assert.match(await attention.innerText(), /Account unavailable.*Solo.*Plan migration.*work/s)
  assert.equal(await page.getByRole('region', { name: 'Needs you' }).count(), 0)
  await follow(signal('Work to check', 'Plan migration'), roster, { kind: 'task', id: 'prep' })
  await follow(attention.getByTitle('Open Nova thread in Solo'), roster, { kind: 'thread', id: 'lead' })
  await follow(signal('Work to check', 'Connection settings'), roster, { kind: 'settings', tab: 'account' })
  await render(projects, { ...online, accounts: [primary, { ...work, signedIn: false }] })
  assert.match(await attention.innerText(), /Check sign-in.*Studio/s)
  await render([neighbor, { ...roster, activityStale: true }], { ...online, accounts: [primary] })
  assert.equal(await attention.count(), 0)
  await page.getByText('Last seen queued', { exact: true }).waitFor()
  await render(projects, { ...online, accounts: [primary, work] })
  assert.equal(await attention.count(), 0)
  assert.equal(await page.getByText('Queued', { exact: true }).count(), 2)
  await render([{ ...roster, issues: [{ ...queued.issues[0], kind: 'permission', task: 'prep' }] }], online)
  assert.equal(await attention.count(), 0)
  assert.equal(await signal('Needs you', queued.issues[0].title).count(), 1)

  const busy = project('Studio')
  busy.paused = true
  const budget = {
    id: 'budget:mission:launch',
    worker: 'qa',
    kind: 'budget',
    title: 'Review launch budget',
    at: Date.now(),
  }
  busy.issues.push(
    ...['alpha', 'beta'].map((id) => ({ ...budget, kind: 'permission', title: 'Allow ' + id + '?', id })),
    budget,
  )
  busy.missions.push({ id: 'done', goal: 'Previous launch', at: 1, steps: [{ task: 'prep' }] })
  await render([busy])
  await page.getByText('Paused', { exact: true }).waitFor()
  assert.equal(await button(budget.title).count(), 0)
  await button('Show 1 more decision').click()
  await follow(button(budget.title), busy, { kind: 'usage', id: budget.id })
  const card = page.getByRole('article', { name: 'Studio' })
  await card.getByRole('button', { name: 'Show 1 more' }).click()
  await follow(button('Previous launch'), busy, { kind: 'missions', id: 'done' })
  await follow(button('Project brief for Studio'), busy, { kind: 'brief' })
  await follow(card.getByRole('button', { name: '2 agents' }), busy, 'list')

  const held = project('Grouped')
  held.workers.forEach((worker) => delete worker.run)
  held.tasks[1].status = held.tasks[2].status = 'queued'
  held.usage.waits = held.tasks.slice(1, 3).map(({ worker, id }) => ({
    worker,
    task: id,
    kind: 'mission',
    root: 'mission:launch',
  }))
  held.issues = [{ ...budget, task: 'test' }]
  await render([held])
  const request = signal('Needs you', budget.title)
  assert.equal(await request.count(), 1)
  assert.match(await request.innerText(), /2 directly affected tasks/)
  assert.match(await request.innerText(), /1 downstream task/)
  await follow(request, held, { kind: 'usage', id: budget.id })

  held.cwd = '/fixture'
  held.tasks = [
    {
      ...held.tasks[1],
      status: 'waiting',
      requireCheck: true,
      checkRuns: [{ id: 'run', worker: 'lead', cwd: held.cwd, name: 'Lint', status: 'running' }],
    },
  ]
  held.usage.waits = []
  held.issues = []
  await render([held])
  await button(/Check running/).waitFor()
  await follow(button('View check'), held, { kind: 'task', id: 'policy', tab: 'checks', source: 'run' })
  assert.deepEqual(errors, [])
})
