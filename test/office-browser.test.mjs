import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { moveBriefAlerts } from '../server/move-brief-gate.mjs'

function project(id, count) {
  const names = [
    'Atlas',
    'Kestrel',
    'Willow',
    'Nova',
    'Iris',
    'Brook',
    'Orion',
    'Pixel',
    'Hazel',
    'Echo',
    'Sage',
    'River',
    'Ash',
    'Parker',
    'Sophie',
  ]
  const workers = names
    .slice(0, count)
    .map((name, i) => ({ id: 'w' + i, name, lead: i === 0, role: 'Engineer', skin: i % 5, chat: [] }))
  const tasks = workers.map((w, i) => ({
    worker: w.id,
    id: 't' + i,
    status: 'working',
    title: 'Build ' + w.name,
    deps: [],
  }))
  Object.assign(tasks[1], { status: 'waiting', deps: ['t0'] })
  Object.assign(tasks[3], { status: 'waiting', deps: ['t1'] })
  Object.assign(tasks[4], { status: 'waiting', deps: ['t0'] })
  tasks[5].status = 'completed'
  Object.assign(tasks[8], {
    status: 'waiting',
    deps: ['t5'],
    codeDeps: ['t5'],
    waitReason: 'Integrate Brook’s patch in this checkout.',
  })
  if (tasks[12]) tasks[12].parent = 't0'
  const issues = [{ id: 'question', worker: 'w10', title: 'Approve release?', kind: 'question' }]
  const messages = [
    [0, 1],
    [1, 0],
    [0, 2],
    [1, 7],
    [3, 5],
    [6, 8],
    [7, 9],
    [6, 10],
    [8, 11],
    [2, 5],
    [11, 10],
    [4, 7],
  ].map(([a, b], i) => ({
    id: 'm|' + i,
    from: 'w' + a,
    to: 'w' + b,
    text: id + ' note ' + i,
    state: i === 11 ? 'acted' : i % 2 ? 'received' : 'sent',
    kind: [1, 4, 6].includes(i) ? 'handoff' : 'message',
    dismissed: i === 10,
  }))
  return { id, workers, tasks, issues, messages, events: [] }
}

async function fixture(t, options = {}) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium for Office checks')
    return
  }
  t.after(() => browser.close())
  const result = await build({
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
      import {Office} from './src/Office'
      import {TeamMap} from './src/office/TeamMap'
      import {useFeedPrivacy} from './src/work/useFeedPrivacy'
      import {Feed, Work} from './src/Work'
      import {useSettings} from './src/preferences'
      import {missionScope} from './src/missions/scope'
      const root=createRoot(document.getElementById('root'))
      window.actions=[]
      function App({p,view}) {
        const ui=useSettings()
        const privacy=useFeedPrivacy()
        const scope=missionScope(p,p.focused)
        const go=(target,project=p)=>window.actions.push([project.id,target])
        if(view==='map')return <TeamMap key={p.id} p={p} scope={scope} motion open={go}/>
        if(view==='feed')return <Feed p={p} go={go} nav={()=>{}} privacy={privacy}/>
        if(view==='list'||view==='messages')return <Work key={view} scope={scope} p={p} projects={[p]} ui={ui} go={go} nav={()=>{}} page={view} history={{}}/>
        return <Office key={p.id} scope={scope} p={p} ui={ui} open={go}
          act={async (type,data)=>window.actions.push([type,data])} toggleFocus={()=>{}} focusMode={false}/>
      }
      window.render=(p,view)=>flushSync(()=>root.render(<App p={p} view={view}/>))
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
  const page = await browser.newPage(options)
  page.setDefaultTimeout(3500)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const origin = 'http://127.0.0.1:49381/'
  const body =
    '<!doctype html><meta name="viewport" content="width=device-width"><style>' +
    output('.css') +
    '#root{display:flex;width:100%;height:100dvh}@media(min-width:1000px){#root{width:calc(100% - 516px);height:calc(100dvh - 67px)}}</style><body style="margin:0"><div id="root"></div><script>' +
    output('.js') +
    '</script>'
  await page.route('**/*', (route) =>
    route.request().url() === origin ? route.fulfill({ contentType: 'text/html', body }) : route.abort(),
  )
  await page.goto(origin)
  const render = async (data, view = 'office') =>
    page.evaluate(
      async ([p, view]) => {
        window.render(p, view)
        await document.fonts.ready
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      },
      [data, view],
    )
  return { page, render, errors }
}

// Match Coordinator.received, including the live recipient turn. The stored
// state alone is also present on old receipts.
function confirmDelivery(p, m) {
  const at = Date.now()
  const key = m.attempt || 'turn-' + m.id
  p.workers.find((w) => w.id === m.to).run = { key, turn: 'confirmed', delivery: m.id }
  Object.assign(m, { state: 'received', receivedAt: at, attempt: key })
  p.events.unshift({ id: 'received-' + m.id + key, at, kind: 'message', worker: m.to, ref: m.id })
}

test('Office desks lead with current work and keep the agent visible across preferences and Fit', async (t) => {
  const app = await fixture(t, { offline: true, viewport: { width: 940, height: 760 } })
  if (!app) return
  const { page, render, errors } = app
  const p = project('labels', 15)
  const lead = p.workers[0]
  const desk = page.getByRole('button', { name: 'Open Atlas · Engineer', exact: true })
  const headline = desk.locator('.desk-headline')
  const name = desk.locator('.desk-owner > span')
  async function labels(mode) {
    await page.evaluate((labels) => {
      localStorage.setItem('relay:prefs', JSON.stringify({ labels, theme: 'dark' }))
      window.dispatchEvent(new StorageEvent('storage', { key: 'relay:prefs' }))
    }, mode)
    await render(p)
  }

  p.tasks.push({ id: 'now', worker: lead.id, title: 'Fix pricing', status: 'working', deps: [] })
  p.tasks[0].status = 'queued'
  lead.run = { task: 'now', turn: 'active' }
  await render(p)
  assert.equal(await headline.innerText(), 'Fix pricing')
  assert.equal(await name.innerText(), 'Atlas')
  assert.equal(await page.locator('.desk-headline').nth(5).innerText(), 'Engineer')
  await labels('role')
  assert.equal(await headline.innerText(), 'Engineer')
  assert.match(await desk.getAttribute('aria-description'), /Fix pricing/)
  await labels('both')
  assert.equal(await headline.innerText(), 'Fix pricing')
  assert.equal(await desk.locator('small').innerText(), 'Engineer')
  assert.equal(await name.innerText(), 'Atlas')
  lead.run = { delivery: 'note', turn: 'standalone' }
  await render(p)
  assert.equal(await headline.innerText(), 'Reviewing message')
  delete lead.run
  p.tasks.pop()
  const title = 'Review the checkout and coordinate all pending changes'
  p.tasks[0].title = title
  p.tasks[0].status = 'interrupted'
  lead.queuePaused = true
  // The pause, unread, and team lead icons can all share a narrow name row.
  await page.evaluate(
    ([project, worker]) => {
      const key = 'relay:reply:v1:' + JSON.stringify([project, worker])
      localStorage.setItem(key, JSON.stringify({ ref: 'last', at: 10, unread: true }))
    },
    [p.id, lead.id],
  )
  await labels('task')
  assert.equal(await desk.locator('.reply-marker').count(), 1)
  for (const [width, height] of [
    [320, 597],
    [390, 783],
    [600, 597],
    [924, 833],
  ]) {
    await page.setViewportSize({ width, height })
    await render(p)
    assert.equal(await headline.innerText(), title)
    assert.ok((await desk.getAttribute('title')).includes(title))
    assert.equal(await name.innerText(), 'Atlas')
    assert.ok(await name.evaluate((el) => el.scrollWidth <= el.clientWidth), 'Name clipped at ' + width)
    const valid = await page.locator('.worker-tag').evaluateAll((tags) =>
      tags.every((tag) => {
        const label = tag.querySelector('.desk-headline')
        const identity = tag.querySelector('.desk-owner > span')
        const pill = tag.querySelector('.pill')
        const box = tag.getBoundingClientRect()
        const a = label.getBoundingClientRect()
        const b = identity.getBoundingClientRect()
        return (
          a.top >= box.top &&
          a.height >= 13 &&
          a.bottom <= b.top &&
          b.width > 0 &&
          b.bottom <= box.bottom &&
          pill.getBoundingClientRect().bottom <= box.bottom &&
          Number(getComputedStyle(label).fontWeight) > Number(getComputedStyle(identity).fontWeight) &&
          getComputedStyle(label).textOverflow === 'ellipsis'
        )
      }),
    )
    assert.ok(valid, 'Desk labels at ' + width + 'px')
  }
  await desk.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.actions), [[p.id, { kind: 'thread', id: lead.id }]])
  assert.deepEqual(errors, [])
})

test(
  'dense Office keeps connection targets, waiting reasons and desk labels accessible at both viewport sizes',
  { timeout: 30000 },
  async (t) => {
    const app = await fixture(t)
    if (!app) return
    const { page, render, errors } = app
    const button = (name) => page.getByRole('button', { name })
    const actions = () => page.evaluate(() => window.actions.splice(0))
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 783 : 900 })
      for (const count of [12, 15]) {
        const id = width + '-' + count
        const p = project(id, count)
        await render(p)
        await page.getByTitle('Zoom in').click()
        await page.getByTitle('Fit to view').click()
        assert.equal(await page.locator('.station').count(), count)
        assert.equal(await page.locator('.route').count(), count === 12 ? 13 : 14)
        assert.equal(await page.locator('.routes circle').count(), 0)
        const hidden = await page.evaluate(() => {
          const blocked = []
          const panel = document.querySelector('.pan').getBoundingClientRect()
          for (const element of document.querySelectorAll('.worker-tag,.thought,.route')) {
            const r = element.getBoundingClientRect()
            const center = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
            if (
              r.left < panel.left ||
              r.top < panel.top ||
              r.right > panel.right ||
              r.bottom > panel.bottom ||
              !element.contains(center)
            )
              blocked.push(element.title || element.innerText)
          }
          return blocked
        })
        assert.deepEqual(hidden, [])
        await button(/^Hazel · Integrate Brook’s patch in this checkout.$/).click()
        await button('Kestrel · Waiting for Atlas').click()
        await button('Approve release?').click()
        await button(/Open Willow/).click()
        assert.deepEqual(await actions(), [
          [id, { kind: 'task', id: 't8' }],
          [id, { kind: 'task', id: 't0' }],
          [id, { kind: 'issue', id: 'question' }],
          [id, { kind: 'thread', id: 'w2' }],
        ])
        const pair = button(/3 connections/)
        await pair.focus()
        await page.keyboard.press('Enter')
        const dialog = page.getByRole('dialog', { name: 'Office connections' })
        await dialog.waitFor()
        const text = await dialog.innerText()
        assert.match(text, /Kestrel is waiting on Atlas/)
        assert.match(text, /Handoff · Received/)
        assert.match(text, /Message · Sent/)
        await page.keyboard.press('Escape')
        await dialog.waitFor({ state: 'hidden' })
        assert.ok(await pair.evaluate((el) => el === document.activeElement))
        await pair.click()
        await dialog.getByRole('button', { name: /Handoff/ }).click()
        await pair.click()
        await dialog.getByRole('button', { name: /Dependency/ }).click()
        await button(/Atlas → Willow/).click()
        assert.deepEqual(await actions(), [
          [id, { kind: 'message', id: 'm|1' }],
          [id, { kind: 'task', id: 't1' }],
          [id, { kind: 'message', id: 'm|2' }],
        ])
        await page.getByTitle('Connection settings').click()
        await button('All connections').click()
        const all = await dialog.innerText()
        assert.ok(all.includes(id + ' note 11'))
        assert.match(all, /Acted on/)
        assert.ok(!all.includes(id + ' note 10'))
        await page.keyboard.press('Escape')
      }
    }
    assert.deepEqual(errors, [])
  },
)

test(
  'motion uses fresh traffic only and settings, dragging and repeated snapshots do not replay events',
  { timeout: 25000 },
  async (t) => {
    const app = await fixture(t)
    if (!app) return
    const { page, render, errors } = app
    await page.setViewportSize({ width: 1440, height: 900 })
    const p = project('Garden', 12)
    await render(p)
    const desk = () =>
      page
        .locator('.desk canvas')
        .first()
        .evaluate((el) => el.toDataURL())
    const rest = await desk()
    p.events.unshift({ id: 'profile', worker: 'w0', kind: 'worker', text: 'Updated worker profile' })
    await render(p)
    await page.waitForTimeout(140)
    assert.equal(await desk(), rest)
    await page.getByTitle('Connection settings').click()
    const layer = page.locator('.layer-pop').getByRole('button', { name: 'Dependencies' })
    await layer.click()
    assert.equal(await page.locator('.route[aria-haspopup=dialog]').innerText(), '2')
    await layer.click()
    await page.keyboard.press('Escape')
    assert.equal(await page.locator('.routes circle').count(), 0)
    // The SVG clock has already passed the end of any animation starting at zero.
    await page.waitForTimeout(1010)
    p.messages.unshift({
      id: 'later',
      from: 'w0',
      to: 'w1',
      kind: 'message',
      state: 'sent',
      text: 'Current question',
    })
    await render(p)
    const marker = page.locator('.office-traffic')
    assert.equal(await marker.count(), 0)
    confirmDelivery(p, p.messages[0])
    await render(p)
    const distance = await marker.evaluate((el) => {
      const animation = el.getAnimations()[0]
      const duration = animation.effect.getTiming().duration
      animation.pause()
      animation.currentTime = duration * 0.1
      const a = el.getBoundingClientRect()
      animation.currentTime = duration * 0.9
      const b = el.getBoundingClientRect()
      return Math.hypot(a.x - b.x, a.y - b.y)
    })
    assert.ok(distance > 30)
    await marker.waitFor({ state: 'detached' })
    await render(p)
    assert.equal(await marker.count(), 0)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    p.messages.unshift({
      id: 'silent',
      from: 'w1',
      to: 'w0',
      kind: 'handoff',
      state: 'received',
      text: 'New build',
    })
    confirmDelivery(p, p.messages[0])
    await render(p)
    assert.equal(await marker.count(), 0)
    const box = await page.locator('.select-agent').first().boundingBox()
    await page.mouse.move(box.x + 12, box.y + 30)
    await page.mouse.down()
    await page.mouse.move(box.x + 45, box.y + 60, { steps: 5 })
    await page.mouse.up()
    const actions = await page.evaluate(() => window.actions)
    assert.equal(actions.length, 1)
    assert.equal(actions[0][0], 'move')
    assert.equal(actions[0][1].id, 'w0')
    assert.deepEqual(errors, [])
  },
)

test(
  'saved messages and handoffs wait quietly for an assignment, then show normal receipts',
  { timeout: 20000 },
  async (t) => {
    const app = await fixture(t)
    if (!app) return
    const { page, render, errors } = app
    const p = project('Garden', 12)
    Object.assign(p, { name: 'Garden', workers: p.workers.slice(0, 3), tasks: [], issues: [], messages: [] })
    const saved = {
      id: 'note',
      from: 'w0',
      to: 'w1',
      text: 'Check schema',
      at: Date.now(),
      kind: 'message',
      state: 'sent',
      defer: true,
    }
    const handoff = { ...saved, id: 'patch', to: 'w2', kind: 'handoff', text: 'Review patch' }
    const removed = { ...saved, id: 'scratch', from: 'w2', text: 'Old notes' }
    const desks = () => page.locator('.desk canvas').evaluateAll((nodes) => nodes.map((el) => el.toDataURL()))
    const traffic = page.locator('.office-traffic')
    const button = (name) => page.getByRole('button', { name })
    await render(p)
    const rest = await desks()
    for (const m of [saved, handoff, removed]) {
      p.messages.unshift(m)
      p.events.unshift({ id: 'queued-' + m.id, worker: m.from, kind: m.kind, ref: m.id })
    }
    await render(p)
    assert.equal(await traffic.count(), 0)
    assert.deepEqual(await desks(), rest)
    await button(/Message · Next assignment · Check schema/).waitFor()
    await button(/Handoff · Next assignment · Review patch/).click()
    assert.deepEqual(await page.evaluate(() => window.actions.splice(0)), [
      [p.id, { kind: 'message', id: handoff.id }],
    ])

    removed.dismissed = true
    p.events.unshift({ id: 'dismiss', worker: removed.to, kind: 'message', ref: removed.id })
    await render(p)
    assert.equal(await traffic.count(), 0)
    assert.equal(await button(/Old notes/).count(), 0)
    assert.deepEqual(await desks(), rest)

    saved.attempt = 'turn'
    await render(p)
    await button(/Message · Sent · Check schema/).waitFor()
    assert.equal(await traffic.count(), 0)
    confirmDelivery(p, saved)
    await render(p)
    await button(/Message · Received · Check schema/).waitFor()
    assert.equal(await traffic.count(), 1)
    await traffic.waitFor({ state: 'detached' })
    await render(p)
    assert.equal(await traffic.count(), 0)
    assert.equal((await desks())[0], rest[0])
    saved.state = 'acted'
    await render(p)
    await button(/Message · Acted on · Check schema/).waitFor()
    assert.equal(await traffic.count(), 0)

    // Reservations, failures and already delivered notes retain the original defer flag.
    p.messages.push(
      { ...saved, id: 'reserved', text: 'Reserved', state: 'sent', receivedAt: undefined },
      { ...saved, id: 'read', text: 'Read', state: 'received' },
      { ...saved, id: 'failed', text: 'Stopped', state: 'sent', attempt: undefined, failed: true },
    )
    await page.setViewportSize({ width: 390, height: 844 })
    await render(p, 'messages')
    const receipt = (text) =>
      page.locator('.record').filter({ hasText: text }).locator('.receipt').innerText()
    assert.equal(await receipt(handoff.text), 'Next assignment')
    assert.equal(await receipt(removed.text), 'Dismissed')
    assert.equal(await receipt(saved.text), 'Acted on')
    assert.equal(await receipt('Reserved'), 'Sent')
    assert.equal(await receipt('Read'), 'Received')
    assert.equal(await receipt('Stopped'), 'Failed')
    await page.getByRole('searchbox').fill('Next assignment')
    assert.equal(await page.locator('.record').count(), 1)
    await button(/Review patch/).click()
    assert.deepEqual(await page.evaluate(() => window.actions), [[p.id, { kind: 'message', id: handoff.id }]])
    assert.deepEqual(errors, [])
  },
)

test(
  'Office, List and Feed prioritize live permissions and leave unrelated work available',
  { timeout: 25000 },
  async (t) => {
    const app = await fixture(t)
    if (!app) return
    const { page, render, errors } = app
    const p = project('Garden', 12)
    p.name = 'Garden'
    const atlas = p.workers[0],
      iris = p.workers[4],
      willow = p.workers[2]
    atlas.run = { task: 't0', turn: 'active' }
    iris.run = { turn: 'standalone', delivery: 'incoming' }
    willow.run = { task: 't2', turn: 'awaiting' }
    p.tasks[2].status = 'blocked'
    p.workers[5].archived = true
    p.tasks[10].status = 'completed'
    const permission = {
      id: 'permission',
      kind: 'permission',
      task: 't2',
      worker: willow.id,
      title: 'Allow formatter?',
      at: Date.now(),
    }
    const question = { ...permission, id: 'question', kind: 'question', title: 'Which data format?' }
    p.issues = [
      { ...permission, id: 'closed', closed: 'Decline' },
      { id: 'check', kind: 'check', title: 'Review CI', worker: 'w1', task: 't1' },
      { id: 'exchange', kind: 'exchange', title: 'Review exchange', worker: atlas.id },
      question,
      permission,
    ]
    const button = (name) => page.getByRole('button', { name })
    const activate = async (control, target) => {
      await control.focus()
      await page.keyboard.press('Enter')
      assert.deepEqual(await page.evaluate(() => window.actions.splice(0)), [[p.id, target]])
    }
    await render(p)
    const approval = { kind: 'issue', id: permission.id }
    await activate(button(/Willow · Review permission · Allow formatter.*2 open requests/), approval)
    assert.match(await button(/Open Atlas/).getAttribute('aria-description'), /^Working/)
    assert.match(await button(/Open Kestrel/).getAttribute('aria-description'), /^Waiting/)
    assert.match(await button(/Open Iris/).getAttribute('title'), /Reviewing message/)
    assert.doesNotMatch(await button(/Open Iris/).getAttribute('aria-description'), /Build Iris/)
    await render(p, 'feed')
    await activate(button(/Allow formatter.*Review permission/), approval)
    await page.setViewportSize({ width: 390, height: 844 })
    await render(p, 'list')
    const row = (name) =>
      page
        .locator('.thread-item')
        .filter({ has: page.getByRole('button', { name: name + ' Engineer', exact: true }) })
    await activate(button(/Needs you · Review permission · Willow/), approval)
    assert.match(await row('Kestrel').innerText(), /Waiting/)
    assert.match(await row('Atlas').innerText(), /Working/)
    assert.match(await row('Iris').innerText(), /Reviewing message/)
    assert.doesNotMatch(await row('Iris').innerText(), /Build Iris/)
    await activate(button('Reviewing message · Iris'), { kind: 'thread', id: iris.id, tab: 'messages' })
    await activate(button('Assign a task · Sage'), { kind: 'task', worker: 'w10' })
    const search = page.getByRole('searchbox')
    for (const [query, name] of [
      ['working', 'Iris'],
      ['waiting', 'Kestrel'],
      ['patch', 'Hazel'],
      ['Needs you', 'Willow'],
      ['permission', 'Willow'],
    ]) {
      await search.fill(query)
      assert.equal(await row(name).count(), 1)
    }
    await search.fill('')
    permission.closed = 'Decline'
    await render(p, 'list')
    await activate(button(/Needs you · Review · Willow · Which data format/), {
      kind: 'issue',
      id: question.id,
    })
    assert.equal(await button('Active').getAttribute('aria-pressed'), 'true')
    await button('Archived').click()
    assert.equal(
      await page.getByRole('button', { name: 'Archived', exact: true }).getAttribute('aria-pressed'),
      'true',
    )
    assert.equal(await page.locator('.thread-item button').count(), 1)
    assert.doesNotMatch(await page.locator('.records').innerText(), /Idle|Message/)
    await activate(button('Open archived thread · Brook'), { kind: 'thread', id: 'w5' })
    assert.deepEqual(errors, [])
  },
)

test('Office and List identify direct owners, deeper approvals and unrelated holds within a mission', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, render, errors } = app
  const p = project('Garden', 12)
  p.focused = 'run'
  p.missions = [
    { id: 'run', goal: 'Release', steps: ['t0', 't3', 't4'].map((task) => ({ task })) },
    { id: 'security', goal: 'Security', steps: [{ task: 'audit' }] },
  ]
  Object.assign(p.tasks[0], { status: 'waiting', deps: ['t1', 't2'] })
  Object.assign(p.tasks[1], { status: 'blocked', deps: [], parent: 't0' })
  Object.assign(p.tasks[2], { status: 'waiting', parent: 't0' })
  p.tasks[3].deps = ['t0']
  p.tasks.push({ id: 'audit', worker: 'w4', status: 'queued', title: 'Review session storage', deps: [] })
  p.issues = [
    { id: 'approval', worker: 'w1', task: 't1', kind: 'permission', title: 'Allow tests?' },
    { id: 'budget:audit', worker: 'w4', task: 'audit', kind: 'budget', title: 'Review Iris’s turn limit' },
  ]
  p.usage = { waits: [{ kind: 'turns', task: 'audit', worker: 'w4', root: 'audit' }] }
  p.messages = [
    {
      id: 'ask',
      task: 't2',
      from: 'w2',
      to: 'w6',
      text: 'Keep retired plans?',
      kind: 'question',
      state: 'received',
    },
  ]
  const button = (name) => page.getByRole('button', { name })
  const activate = async (control, target) => {
    await control.focus()
    await page.keyboard.press('Enter')
    assert.deepEqual(await page.evaluate(() => window.actions.splice(0)), [[p.id, target]])
  }
  const approval = { kind: 'issue', id: 'approval' }
  const budget = { kind: 'issue', id: 'budget:audit' }
  const reply = { kind: 'message', id: 'ask' }
  const row = (name) =>
    page
      .locator('.thread-item')
      .filter({ has: page.getByRole('button', { name: name + ' Engineer', exact: true }) })
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 })
    await render(p)
    await activate(
      button(
        /^Atlas · Waiting for Kestrel \+ Willow · Prerequisite · Build Kestrel · Review permission for Kestrel · Allow tests/,
      ),
      approval,
    )
    await activate(
      button(/^Nova · Waiting for Atlas · Prerequisite · Build Kestrel · Review permission for Kestrel/),
      approval,
    )
    await activate(button(/^Willow · Waiting for Orion · Reply pending · Keep retired plans/), reply)
    await activate(button(/^Iris · Review · Other task · Review session storage · Review Iris/), budget)
    assert.match(
      await button(/^Open Iris/).getAttribute('aria-description'),
      /Build Iris · Waiting for Atlas .*Allow tests.*Other task · Review session storage/,
    )
    await render(p, 'list')
    assert.equal(await page.locator('.thread-item').count(), 6)
    assert.match(await row('Atlas').innerText(), /Kestrel \+ Willow · Review permission for Kestrel/)
    assert.match(await row('Iris').innerText(), /Atlas · Review permission for Kestrel/)
    assert.match(await row('Iris').innerText(), /Other task/)
    assert.ok(
      await row('Atlas')
        .locator('.thread-reason')
        .evaluate((el) => el.scrollHeight <= el.clientHeight + 1),
    )
    assert.doesNotMatch(
      await row('Iris').locator('button.grow').getAttribute('aria-label'),
      /turn limit|storage/,
    )
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    await activate(
      button(
        /^Waiting · Nova · Waiting for Atlas · Prerequisite · Build Kestrel · Review permission for Kestrel · Allow tests/,
      ),
      approval,
    )
    await activate(button(/^Build Nova · Nova · Waiting for Atlas/), { kind: 'task', id: 't3' })
    await activate(button(/^Waiting · Willow · Waiting for Orion · Reply pending/), reply)
    await activate(button(/^Needs you · Review · Iris · Other task · Review session storage/), budget)
    const search = page.getByRole('searchbox')
    await search.fill('Kestrel')
    assert.equal(await page.locator('.thread-item').count(), 4)
    await search.fill('retired plans')
    assert.equal(await row('Willow').count(), 1)
    await search.fill('')
  }
  p.issues[0].closed = 'Approved'
  p.tasks[1].status = 'completed'
  p.id = 'Harbor'
  await render(p, 'list')
  await activate(button(/^Waiting · Atlas · Waiting for Willow · Build Willow/), { kind: 'task', id: 't2' })
  assert.equal(await button(/Allow tests/).count(), 0)
  assert.deepEqual(errors, [])
})

test('List status counts follow the searched mission and preserve keyboard access to reviews', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, render, errors } = app
  await page.addStyleTag({ content: '#root{container:workspace / inline-size}' })
  const p = project('Garden', 12)
  p.messages = []
  p.missions = [{ id: 'release', goal: 'Release', steps: ['t0', 't1', 't4'].map((task) => ({ task })) }]
  p.tasks[0].status = 'blocked'
  p.tasks[2].title = 'Check the waiting room'
  p.tasks[6].status = 'queued'
  p.tasks[7].status = 'interrupted'
  p.tasks[9].status = 'failed'
  p.workers[5].goal = { text: 'Document the waiting room', revision: 1, at: 1 }
  p.workers[11].archived = true
  p.tasks.push({ id: 'audit', worker: 'w4', status: 'queued', title: 'Check storage', deps: [] })
  p.issues = [
    { id: 'approval', kind: 'permission', title: 'Run tests?', worker: 'w0', task: 't0' },
    { id: 'task-check:t3', kind: 'check', title: 'Review check', worker: 'w3', task: 't3' },
    {
      id: 'budget:audit',
      kind: 'budget',
      title: 'Review limit',
      reason: 'All six audit turns used',
      worker: 'w4',
      task: 'audit',
    },
  ]
  p.usage = { waits: [{ kind: 'turns', worker: 'w4', task: 'audit', root: 'audit' }] }
  const menu = page.getByRole('combobox', { name: 'Filter agents by status' })
  const search = page.getByRole('searchbox', { name: /Search agents.*wait reason/ })
  const rows = page.locator('.thread-item')
  const names = () =>
    rows
      .locator('strong:first-child')
      .evaluateAll((els) => els.filter((el) => el.closest('button.inline')).map((el) => el.innerText.trim()))
  const options = () => menu.locator('option').allTextContents()
  const button = (name) => page.getByRole('button', { name, exact: true })
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    await render(p, 'list')
    assert.deepEqual(await options(), [
      'All statuses (11)',
      'Needs you (3)',
      'Waiting (4)',
      'Working (2)',
      'Idle (1)',
      'Queued (1)',
      'Failed (1)',
      'Interrupted (1)',
      'Queue paused (0)',
    ])
    assert.ok(
      await page
        .locator('.list-controls')
        .evaluate(
          (el) => el.clientHeight <= (innerWidth <= 390 ? 80 : 37) && el.scrollWidth <= el.clientWidth,
        ),
    )
    await menu.press('n')
    assert.deepEqual(await names(), ['Atlas', 'Nova', 'Iris'])
    await menu.press('Tab')
    assert.ok(await search.evaluate((el) => el === document.activeElement))
    await search.fill('six audit turns')
    assert.deepEqual(await names(), ['Iris'])
    assert.match(await rows.innerText(), /Other task · All six audit turns used/)
    await page.getByRole('button', { name: /^Needs you · Review · Iris/ }).press('Enter')
    assert.deepEqual(await page.evaluate(() => window.actions.splice(0)), [
      [p.id, { kind: 'issue', id: 'budget:audit' }],
    ])
    await search.fill('')
    await menu.selectOption('waiting')
    assert.deepEqual(await names(), ['Kestrel', 'Nova', 'Iris', 'Hazel'])
    await menu.selectOption('idle')
    assert.deepEqual(await names(), ['Brook'])
    p.focused = 'release'
    await render(p, 'list')
    assert.deepEqual((await options()).slice(0, 4), [
      'All statuses (3)',
      'Needs you (2)',
      'Waiting (2)',
      'Working (0)',
    ])
    await search.fill('Atlas')
    assert.equal(await rows.count(), 0)
    await button('Clear status filter').press('Enter')
    assert.equal(await menu.inputValue(), '')
    assert.ok(await menu.evaluate((el) => el === document.activeElement))
    assert.equal(await search.inputValue(), 'Atlas')
    assert.deepEqual(await names(), ['Atlas', 'Kestrel', 'Iris'])
    delete p.focused
    await search.fill('')
    await render(p, 'list')
    await menu.selectOption('working')
    assert.deepEqual(await names(), ['Willow', 'Sage'])
    await button('Archived').press('Enter')
    assert.equal(await menu.count(), 0)
    assert.deepEqual(await names(), ['River'])
    await button('Active').press('Enter')
    assert.equal(await menu.inputValue(), '')
  }
  await menu.selectOption('blocked')
  p.issues[0].closed = 'Accepted'
  p.tasks[0].status = 'working'
  await render(p, 'list')
  assert.deepEqual(await names(), ['Nova', 'Iris'])
  assert.equal((await options())[1], 'Needs you (2)')
  assert.deepEqual(errors, [])
})

test('List keeps a different task’s guidance review reachable during live work', async (t) => {
  const app = await fixture(t, { offline: true })
  if (!app) return
  const { page, render, errors } = app
  await page.addStyleTag({ content: '#root{container:workspace / inline-size}' })
  const p = project('Garden', 12)
  const worker = p.workers[2]
  const running = p.tasks[2]
  worker.run = { task: running.id, turn: 'live', activity: [{ kind: 'command', count: 2, since: 1 }] }
  const held = {
    id: 'guide',
    worker: worker.id,
    title: 'Publish guide',
    status: 'waiting',
    deps: [],
    moveNote: {
      worker: worker.id,
      attempt: 'source',
      holdForBrief: true,
      previewMatched: true,
      atMove: { revision: 1, decisions: [] },
    },
  }
  p.tasks = [running, held]
  p.messages = []
  p.notes = []
  p.briefRevision = 2
  p.issues = moveBriefAlerts(p)
  const menu = page.getByRole('combobox', { name: 'Filter agents by status' })
  const search = page.getByRole('searchbox')
  const row = page.locator('.thread-item').filter({ hasText: 'Willow' })
  const review = row.getByRole('button', { name: /Needs you .*Other task .*shared guidance.*Publish guide/i })
  const actions = () => page.evaluate(() => window.actions.splice(0))
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: 568 })
    await render(p, 'list')
    assert.equal(await menu.locator('[value=blocked]').innerText(), 'Needs you (1)')
    assert.equal(await menu.locator('[value=working]').innerText(), 'Working (1)')
    await menu.selectOption('blocked')
    assert.equal(await row.locator('.pill').innerText(), 'Working')
    assert.match(await row.locator('.thread-live').innerText(), /2 commands/)
    const current = row.locator('button.grow')
    assert.equal(await current.getAttribute('aria-label'), 'Build Willow · Willow')
    assert.ok(await row.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await current.press('Enter')
    await review.press('Enter')
    assert.deepEqual(await actions(), [
      [p.id, { kind: 'task', id: running.id }],
      [p.id, { kind: 'task', id: held.id }],
    ])
    for (const query of ['publish guide', 'recent decisions', '2 commands']) {
      await search.fill(query)
      assert.ok(await review.isVisible())
    }
    await search.fill('')
  }

  const message = structuredClone(p)
  message.workers[2].run = {
    turn: 'delivery',
    delivery: 'incoming',
    activity: [{ kind: 'message', count: 1, since: 2 }],
  }
  message.tasks.shift()
  await render(message, 'list')
  assert.match(await row.locator('.thread-live').innerText(), /1 message action/)
  await row.getByRole('button', { name: 'Reviewing message · Willow', exact: true }).press('Enter')
  await review.press('Enter')
  assert.deepEqual(await actions(), [
    [p.id, { kind: 'thread', id: worker.id, tab: 'messages' }],
    [p.id, { kind: 'task', id: held.id }],
  ])

  const queued = structuredClone(p)
  delete queued.workers[2].run
  for (const task of queued.tasks) task.status = 'queued'
  await render(queued, 'list')
  assert.equal(await row.locator('.pill').innerText(), 'Queued')
  assert.ok(await review.isVisible())
  // The existing delegation wait action still opens the shared-files owner.
  queued.tasks[0].delegatedWait = { task: 'child', worker: 'w1' }
  queued.tasks.push({
    id: 'child',
    parent: running.id,
    worker: 'w1',
    status: 'working',
    title: 'Tests',
    deps: [],
  })
  await menu.selectOption('')
  await render(queued, 'list')
  assert.equal(await review.count(), 0)
  await row
    .getByRole('button', { name: /^Queued · Willow · Waiting for Kestrel to release shared files/ })
    .press('Enter')
  assert.deepEqual(await actions(), [[p.id, { kind: 'task', id: 'child' }]])
  await render(p, 'list')
  await menu.selectOption('blocked')

  // The old key-up must not open a newly arrived permission instead.
  await review.focus()
  await page.keyboard.down('Space')
  p.issues.push({
    id: 'approval',
    kind: 'permission',
    worker: worker.id,
    task: running.id,
    title: 'Allow checks?',
  })
  await render(p, 'list')
  await page.keyboard.up('Space')
  assert.deepEqual(await actions(), [])
  await row.getByRole('button', { name: /Review permission.*Allow checks/ }).press('Enter')
  assert.deepEqual(await actions(), [[p.id, { kind: 'issue', id: 'approval' }]])
  p.issues.pop()

  for (const stale of [
    { activityStale: true },
    { tasks: [running, { ...held, worker: 'w1' }] },
    { tasks: [running, { ...held, status: 'completed' }] },
    { tasks: [running, held, { ...held }] },
    { focused: 'only', missions: [{ id: 'only', steps: [{ task: running.id }] }] },
  ]) {
    await render({ ...p, ...stale }, 'list')
    assert.equal(await review.count(), 0)
  }
  await render(p, 'list')
  assert.ok(await review.isVisible())
  held.moveNote.confirmedBrief = { revision: 2, decisions: [] }
  p.issues = moveBriefAlerts(p)
  await render(p, 'list')
  assert.equal(await row.count(), 0)
  await menu.selectOption('working')
  assert.match(await row.locator('.thread-live').innerText(), /2 commands/)
  assert.deepEqual(errors, [])
})

test('Office and List show paused agent queues alongside current work and reviews', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, render, errors } = app
  await page.addStyleTag({ content: '#root{container:workspace / inline-size}' })
  const button = (name) => page.getByRole('button', { name })
  const actions = () => page.evaluate(() => window.actions.splice(0))
  const menu = page.getByRole('combobox', { name: 'Filter agents by status' })
  const rows = page.locator('.thread-item')
  const search = page.getByRole('searchbox')
  const items = [
    ['Atlas', 'Working'],
    ['Kestrel', 'Waiting'],
    ['Brook', 'Idle'],
    ['Pixel', 'Queued'],
    ['Sage', 'Needs you'],
  ]
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 783 : 900 })
    const p = project('Garden', 15)
    p.paused = true // Project-wide hold is independent of per-agent pauses.
    p.workers[0].run = { task: 't0', turn: 'active' }
    p.tasks[7].status = 'queued'
    p.workers.push({ id: 'old', name: 'Former', archived: true, queuePaused: true, skin: 1 })
    for (const i of [0, 1, 5, 7, 10]) p.workers[i].queuePaused = true
    p.missions = [{ id: 'review', goal: 'Review', steps: [{ task: 't10' }] }]
    p.focused = 'review'
    await render(p)
    const marks = page.locator('.station :is(.queue-label, .queue-marker)')
    assert.equal(await marks.count(), 5)
    for (const [name, state] of items) {
      const agent = button('Open ' + name)
      assert.match(await agent.getAttribute('aria-description'), /Queue paused/)
      assert.equal(await agent.locator('.pill').innerText(), state)
    }
    assert.ok(
      await marks.evaluateAll((marks) =>
        marks.every((mark) => {
          const a = mark.getBoundingClientRect()
          const station = mark.closest('.station')
          const center = document.elementFromPoint(a.left + a.width / 2, a.top + a.height / 2)
          return (
            a.width > 0 &&
            a.height > 0 &&
            station.querySelector('.select-agent').contains(center) &&
            [...station.querySelectorAll('.thought, .mission-mark, .pill')].every((target) => {
              const b = target.getBoundingClientRect()
              return a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom
            })
          )
        }),
      ),
    )
    await button('Open Atlas').click()
    await button(/Approve release/).click()
    assert.deepEqual(await actions(), [
      [p.id, { kind: 'thread', id: 'w0' }],
      [p.id, { kind: 'issue', id: 'question' }],
    ])

    await render(p, 'list')
    await menu.selectOption('paused')
    assert.equal(await menu.locator('option:checked').innerText(), 'Queue paused (1)')
    assert.equal(await rows.count(), 1)
    delete p.focused
    await render(p, 'list')
    assert.equal(await menu.locator('option:checked').innerText(), 'Queue paused (5)')
    assert.equal(await rows.count(), 5)
    for (const [name, state] of items) {
      const row = rows.filter({ has: button(name + ' Engineer') })
      assert.equal(await row.locator('.pill').innerText(), state)
      assert.equal(await row.locator('.queue-label').innerText(), 'Queue paused')
    }
    await button('Atlas Engineer').press('Enter')
    await menu.selectOption('blocked')
    await button(/Needs you · Review · Sage/).click()
    assert.deepEqual(await actions(), [
      [p.id, { kind: 'thread', id: 'w0' }],
      [p.id, { kind: 'issue', id: 'question' }],
    ])
    await search.fill('queue paused')
    await menu.selectOption('working')
    assert.equal(await rows.count(), 1)
    await menu.selectOption('paused')
    await search.fill('Sage')
    p.workers[10].queuePaused = false
    await render(p, 'list')
    assert.equal(await menu.locator('option:checked').innerText(), 'Queue paused (0)')
    assert.equal(await rows.count(), 0)
    await button('Clear status filter').click()
    assert.equal(await rows.locator('.pill').innerText(), 'Needs you')
    assert.equal(await rows.locator('.queue-label').count(), 0)
  }
  assert.deepEqual(errors, [])
})

test(
  'follow one worker’s open holds, exchanges and recent receipts without switching identities',
  { timeout: 35000 },
  async (t) => {
    const app = await fixture(t, { hasTouch: true, offline: true })
    if (!app) return
    const { page, render, errors } = app
    const dialog = page.getByRole('dialog', { name: 'Office connections' })
    const select = dialog.getByRole('combobox', { name: 'Filter connections by agent' })
    const rows = dialog.locator('.office-links-list button')
    const button = (name) => dialog.getByRole('button', { name })
    const trigger = page.getByTitle('Connection settings')
    const pick = async () => {
      await trigger.press('Enter')
      await page.getByRole('button', { name: 'All connections' }).press('Enter')
      assert.ok(await select.evaluate((el) => el === document.activeElement))
      await select.selectOption('w1')
    }
    const fits = async () =>
      assert.deepEqual(
        await dialog.evaluate((el) => {
          const box = el.getBoundingClientRect()
          if (box.top < 0 || box.bottom > innerHeight || box.width > innerWidth) return ['dialog']
          return [el, ...el.querySelectorAll('div')]
            .filter((node) => node.scrollWidth > node.clientWidth + 1)
            .map((node) => node.className)
        }),
        [],
      )
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: width === 320 ? 620 : 820 })
      const p = project('trace-' + width, 15)
      p.tasks[2].parent = 't1'
      p.issues.push({ id: 'allow', kind: 'permission', worker: 'w0', task: 't0', title: 'Allow formatter?' })
      const now = Date.now()
      const receipt = { from: 'w1', to: 'w13', kind: 'message', at: now - 3600000, state: 'acted' }
      p.messages.push(
        { ...receipt, id: 'old', text: 'Previous note', actedAt: now - 600000 },
        { ...receipt, id: 'latest', text: 'Latest note', to: 'w0', actedAt: now - 10000 },
        {
          ...receipt,
          id: 'ask',
          kind: 'question',
          state: 'received',
          task: 't1',
          text: 'Which API version?',
        },
        {
          ...receipt,
          id: 'patch',
          kind: 'handoff',
          state: 'sent',
          defer: true,
          from: 'w2',
          to: 'w1',
          text: 'Patch for later',
        },
        {
          ...receipt,
          id: 'failed',
          state: 'sent',
          failed: true,
          from: 'w8',
          to: 'w1',
          text: 'Retry delivery',
        },
      )
      await page.evaluate((dark) => {
        localStorage.setItem('relay:prefs', JSON.stringify({ theme: dark ? 'dark' : 'light' }))
        window.dispatchEvent(new StorageEvent('storage', { key: 'relay:prefs' }))
      }, width === 390)
      await render(p)
      await pick()
      assert.equal(await select.locator('option:checked').innerText(), 'Kestrel (11)')
      assert.equal(await rows.count(), 11)
      assert.match(await rows.first().innerText(), /Review permission/)
      const text = await dialog.locator('.office-links-list').innerText()
      assert.match(text, /From Willow[\s\S]*Handoff · Next assignment/)
      assert.match(text, /To Parker[\s\S]*Question · Received · Reply pending/)
      assert.match(text, /From Hazel[\s\S]*Message · Failed/)
      assert.ok(text.indexOf('Retry delivery') < text.indexOf('Which API version?'))
      assert.match(text, /Nova is waiting on Kestrel/)
      assert.doesNotMatch(text, /note 10|note 11/)
      await fits()
      await button('Acted on 2').press('Enter')
      assert.equal(await rows.count(), 2)
      assert.match(await rows.first().innerText(), /Latest note/)
      assert.ok(await rows.first().locator('time').getAttribute('title'))
      await button('Open 9').click()
      assert.equal(await rows.count(), 9)
      await button(/Patch for later/).tap()
      await pick()
      await button(/Which API version/).press('Enter')
      await pick()
      await button(/Kestrel is waiting on Atlas/).click()
      await pick()
      await button(/Kestrel delegated to Willow/).click()
      await pick()
      await page.keyboard.press('Tab')
      assert.ok(await button('Open Kestrel’s thread').evaluate((el) => el === document.activeElement))
      await page.keyboard.press('Enter')
      assert.deepEqual(await page.evaluate(() => window.actions.splice(0)), [
        [p.id, { kind: 'message', id: 'patch' }],
        [p.id, { kind: 'message', id: 'ask' }],
        [p.id, { kind: 'issue', id: 'allow' }],
        [p.id, { kind: 'task', id: 't2' }],
        [p.id, { kind: 'thread', id: 'w1' }],
      ])
      await pick()
      await button('Open 9').click()
      p.tasks[1].status = p.tasks[2].status = 'completed'
      for (const m of p.messages)
        if (m.from === 'w1' || m.to === 'w1') Object.assign(m, { state: 'acted', failed: false })
      await render(p)
      await dialog.getByText('No open connections.').waitFor()
      assert.equal(await select.inputValue(), 'w1')
      await button('Acted on 8').click()
      assert.equal(await rows.count(), 8)
      p.workers[13].name = 'IntegrationInfrastructure'.repeat(3)
      await render(p)
      await fits()
      p.workers[1].archived = true
      p.workers[0].name = 'Kestrel'
      await render(p)
      assert.equal(await select.inputValue(), 'w1')
      await dialog.getByText('No visible connections for Kestrel.').waitFor()
      assert.equal(await button('Open Kestrel’s thread').count(), 0)
      await fits()
      await button('Show all connections').click()
      assert.equal(await select.inputValue(), '')
      assert.ok((await rows.count()) > 0)
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'hidden' })
      assert.ok(await trigger.evaluate((el) => el === document.activeElement))
    }
    assert.deepEqual(errors, [])
  },
)

test('Office receipts update without animating a queued, failed or hidden send', async (t) => {
  const app = await fixture(t, { offline: true })
  if (!app) return
  const { page, render, errors } = app
  await page.setViewportSize({ width: 1440, height: 900 })
  const p = project('Receipts', 12)
  Object.assign(p, { workers: p.workers.slice(0, 2), tasks: [], issues: [], messages: [] })
  const traffic = page.locator('.office-traffic')
  const route = page.locator('.route')
  const desks = () => page.locator('.desk canvas').evaluateAll((nodes) => nodes.map((el) => el.toDataURL()))
  const read = async (state, label) => {
    await render(p)
    assert.equal(await route.getAttribute('data-receipt'), state)
    assert.equal(await route.getAttribute('data-caption'), label + ' →')
    assert.match(await route.getAttribute('aria-label'), new RegExp('Atlas → Kestrel · Handoff · ' + label))
  }
  await render(p)
  const rest = await desks()
  const m = {
    id: 'note',
    from: 'w0',
    to: 'w1',
    kind: 'handoff',
    state: 'sent',
    at: Date.now(),
    text: 'Review contract',
    canWithdraw: true,
    withdrawalVersion: 'v1',
  }
  p.messages.push(m)
  p.events.push({ id: 'saved', worker: m.from, kind: 'handoff', ref: m.id })
  await read('queued', 'Queued')
  assert.equal(await traffic.count(), 0)
  assert.deepEqual(await desks(), rest)
  await route.focus()
  m.attempt = 'turn'
  await read('sent', 'Sent')
  assert.equal(await traffic.count(), 0)
  confirmDelivery(p, m)
  await read('received', 'Received')
  assert.equal(await traffic.count(), 1)
  m.failed = true
  await read('failed', 'Failed')
  assert.equal(await traffic.count(), 0)
  assert.ok(await route.evaluate((el) => el === document.activeElement))
  await route.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.actions.splice(0)), [
    [p.id, { kind: 'message', id: m.id }],
  ])

  await page.getByTitle('Connection settings').click()
  const layer = page.locator('.layer-pop').getByRole('button', { name: 'Handoffs' })
  await layer.click()
  m.failed = false
  m.state = 'sent'
  m.attempt = 'retry'
  await render(p)
  confirmDelivery(p, m)
  await render(p)
  assert.equal(await route.count(), 0)
  await layer.click()
  await page.keyboard.press('Escape')
  await read('received', 'Received')
  assert.equal(await traffic.count(), 0)
  m.state = 'acted'
  await read('acted', 'Acted on')
  assert.equal(await traffic.count(), 0)
  m.dismissed = true
  await render(p)
  assert.equal(await route.count(), 0)

  p.demo = true
  const demo = { ...m, id: 'demo', dismissed: false, state: 'received' }
  p.messages = [demo]
  p.events.unshift({ id: 'demo-command', worker: m.to, kind: 'command' })
  await read('received', 'Received')
  assert.equal(await traffic.count(), 0)
  assert.deepEqual(await desks(), rest)
  assert.deepEqual(errors, [])
})

test('the map and picker surface a pending reply before ordinary delegation and completed traffic', async (t) => {
  const app = await fixture(t, { offline: true, hasTouch: true, reducedMotion: 'reduce' })
  if (!app) return
  const { page, render, errors } = app
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: width > 700 ? 900 : 740 })
    const p = project('Review' + width, 12)
    const at = Date.now() - 60000
    p.workers = p.workers.slice(0, 4)
    p.tasks = p.tasks.slice(0, 2)
    Object.assign(p.tasks[1], { parent: 't0', deps: [], status: 'working' })
    p.issues = [{ id: 'review', worker: 'w2', kind: 'permission', title: 'Allow checks?' }]
    const question = {
      id: 'api',
      from: 'w1',
      to: 'w0',
      kind: 'question',
      state: 'received',
      at,
      receivedAt: at + 100,
      text: 'Is the schema final?',
    }
    p.messages = [
      {
        ...question,
        id: 'prior',
        from: 'w0',
        to: 'w1',
        kind: 'handoff',
        state: 'acted',
        actedAt: at + 30000,
        text: 'Updated contract',
      },
      question,
      { ...question, id: 'other', from: 'w2', to: 'w3', kind: 'message', text: 'Check tests' },
    ]
    await render(p)
    const pair = page.getByRole('button', {
      name: /3 connections · Kestrel → Atlas · Question · Received · Reply pending/,
    })
    assert.equal(await pair.getAttribute('data-caption'), 'Reply pending ←')
    const overlaps = await page.locator('.route').evaluateAll((nodes) => {
      const others = [...document.querySelectorAll('.worker-tag,.thought,.route,.tools')]
      return nodes.some((node) => {
        const a = node.getBoundingClientRect()
        return others.some((other) => {
          const b = other.getBoundingClientRect()
          return (
            other !== node && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
          )
        })
      })
    })
    assert.equal(overlaps, false)
    const activate = (el) => (width === 1440 ? el.press('Enter') : el.tap())
    await activate(pair)
    const first = page.locator('.office-links-list button').first()
    assert.match(await first.innerText(), /Kestrel → Atlas[\s\S]*Question · Received · Reply pending/)
    assert.match(await first.locator('time').getAttribute('title'), /^Received /)
    await activate(first)
    assert.deepEqual(await page.evaluate(() => window.actions.splice(0)), [
      [p.id, { kind: 'message', id: question.id }],
    ])
    // An actionable request on the child must still win over its conversation.
    p.issues.push({ id: 'access', task: 't1', worker: 'w1', kind: 'permission', title: 'Allow formatting?' })
    await render(p)
    const approval = page.getByRole('button', { name: /3 connections .*Review permission/ })
    await activate(approval)
    await activate(first)
    assert.deepEqual(await page.evaluate(() => window.actions.splice(0)), [
      [p.id, { kind: 'issue', id: 'access' }],
    ])
  }
  assert.deepEqual(errors, [])
})

test('Office flags only verified Inbox answers and preserves permission priority and exact receipts', async (t) => {
  const app = await fixture(t, { offline: true })
  if (!app) return
  const { page, render, errors } = app
  const route = page.locator('.route')
  const rows = page.locator('.office-links-list button')
  const at = Date.now() - 60000
  const q = {
    id: 'ask',
    kind: 'question',
    from: 'w1',
    to: 'w0',
    at,
    receivedAt: at + 10,
    state: 'received',
    text: 'Keep the old URL?',
  }
  const issue = {
    id: 'question',
    kind: 'question',
    worker: q.from,
    message: q.id,
    peerQuestion: true,
    at: at + 20,
    title: q.text,
  }
  const caption = 'Kestrel → Atlas · Question · Received · Answer in Inbox'
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 720 : 900 })
    const p = project('Inbox' + width, 12)
    // A vertical route in the left aisle has room for just the icon.
    if (width === 320) p.workers.splice(3, 0, p.workers.splice(1, 1)[0])
    else p.workers.length = 4
    p.tasks = []
    p.messages = [q]
    p.issues = []
    if (width === 320)
      await page.evaluate(() => {
        localStorage.setItem('relay:prefs', JSON.stringify({ theme: 'dark' }))
        window.dispatchEvent(new StorageEvent('storage', { key: 'relay:prefs' }))
      })
    await render(p)
    assert.match(await route.getAttribute('aria-label'), /Received · Reply pending/)
    assert.equal(await route.locator('.lucide-inbox').count(), 0)
    p.issues = [issue]
    await render(p)
    assert.equal(await route.getAttribute('aria-label'), caption + ' · ' + q.text)
    assert.equal(await route.getAttribute('data-inbox'), 'primary')
    assert.equal(await route.getAttribute('data-caption'), width === 320 ? null : 'Answer in Inbox ←')
    assert.equal(await route.locator('.lucide-inbox').count(), 1)
    assert.equal(await page.locator('.office-traffic').count(), 0)
    const visit = async (control, target) => {
      await control.press('Enter')
      assert.deepEqual(await page.evaluate(() => window.actions.splice(0)), [[p.id, target]])
    }
    const receipt = { kind: 'message', id: q.id }
    await visit(route, receipt)
    p.messages.push({
      ...q,
      kind: 'message',
      from: 'w0',
      to: 'w1',
      id: 'other',
      text: 'Tests passed',
      receivedAt: at + 100,
    })
    await render(p)
    assert.equal(await route.getAttribute('aria-label'), '2 connections · ' + caption)
    assert.equal(await route.innerText(), '2')
    assert.equal(await route.locator('.lucide-inbox').count(), 1)
    await route.press('Enter')
    assert.equal(
      await page
        .getByRole('button', {
          name: /Kestrel → Atlas.*Question · Received · Answer in Inbox.*Keep the old URL/,
        })
        .count(),
      1,
    )
    assert.equal(await rows.first().locator('.lucide-inbox').count(), 1)
    assert.ok(await rows.first().evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await visit(rows.first(), receipt)

    p.tasks = [
      { id: 'lead', worker: 'w0', title: 'Release', status: 'waiting', deps: [] },
      { id: 'child', parent: 'lead', worker: 'w1', title: 'Test', status: 'blocked', deps: [] },
    ]
    p.issues.push({ id: 'permit', kind: 'permission', task: 'child', worker: 'w1', title: 'Run checks?' })
    await render(p)
    const label = await route.getAttribute('aria-label')
    assert.match(label, /3 connections .*Review permission/)
    assert.ok(label.endsWith(caption))
    assert.equal(await route.getAttribute('data-inbox'), 'included')
    assert.equal(await route.locator('.lucide-inbox').count(), 0)
    await route.press('Enter')
    assert.match(await rows.first().innerText(), /Review permission/)
    await visit(rows.first(), { kind: 'issue', id: 'permit' })
    await route.press('Enter')
    await visit(rows.nth(1), receipt)
    p.issues.push({ ...issue, id: 'ambiguous' })
    await render(p)
    assert.doesNotMatch(await route.getAttribute('aria-label'), /Answer in Inbox/)
    assert.equal(await route.getAttribute('data-inbox'), null)
    assert.equal(await page.locator('.office-traffic').count(), 0)
  }
  assert.deepEqual(errors, [])
})

test('Office and Map surface the paused return trip and open its exact receipt', async (t) => {
  const app = await fixture(t, { offline: true, hasTouch: true })
  if (!app) return
  const { page, render, errors } = app
  const at = Date.now() - 60000
  const question = {
    id: 'q',
    from: 'w1',
    to: 'w0',
    task: 't1',
    kind: 'question',
    text: 'Ship it?',
    state: 'acted',
    result: 'Yes',
    at,
    actedAt: at + 1000,
  }
  const sent = { from: 'w0', to: 'w1', kind: 'message', state: 'sent', at: question.actedAt }
  const reply = { ...sent, id: 'answer', replyTo: question.id, resume: question.task, text: 'Yes' }
  const note = {
    id: 'note',
    from: 'w1',
    to: 'w0',
    kind: 'message',
    text: 'Lint passed',
    state: 'received',
    at: at + 2000,
    receivedAt: at + 3000,
  }
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width > 700 ? 900 : 780 })
    const activate = (el) => (width === 1440 ? el.click() : el.tap())
    for (const view of ['office', 'map']) {
      const p = project('Paused reply ' + width + view, 12)
      p.workers = p.workers.slice(0, 2)
      const kestrel = p.workers[1]
      kestrel.queuePaused = true
      p.tasks = p.tasks.slice(0, 2)
      Object.assign(p.tasks[1], { status: 'queued', deps: [] })
      p.issues = []
      p.messages = [note, reply, question]
      const map = view === 'map'
      const edge = page.locator(map ? '.team-map-link' : '.route')
      const rows = page.locator(map ? '.mi-list[data-detail] .mi-row' : '.office-links-list button')
      const states = rows.locator(map ? '.mi-state' : 'small')
      const refresh = async () => {
        await render(p, view)
        assert.equal(await page.locator('.office-traffic').count(), 0)
      }
      await refresh()
      const paused = 'Reply · Sent · Queue paused'
      assert.match(await edge.getAttribute('aria-label'), /Atlas → Kestrel · Reply · Sent · Queue paused/)
      if (map) {
        assert.match(await edge.innerText(), /Paused/)
        assert.equal(await page.locator('.mi-row .mi-state').innerText(), paused)
      } else if (width === 1440) assert.equal(await edge.getAttribute('data-caption'), 'Queue paused →')
      await activate(edge)
      assert.deepEqual(await states.allInnerTexts(), [paused, 'Message · Received', 'Question · Acted on'])
      await activate(rows.first())
      assert.deepEqual(await page.evaluate(() => window.actions.splice(0)), [
        [p.id, { kind: 'message', id: reply.id }],
      ])

      // Leave the pair open while the queue changes. Resuming isn't a delivery.
      if (!map) await activate(edge)
      kestrel.queuePaused = false
      await refresh()
      const resumed = await edge.getAttribute('aria-label')
      assert.match(resumed, /Kestrel → Atlas · Message · Received/)
      assert.doesNotMatch(resumed, /Queue paused/)
      if (map) assert.match(await edge.innerText(), /Message/)
      else if (width === 1440) assert.equal(await edge.getAttribute('data-caption'), 'Received ←')
      assert.deepEqual(await states.allInnerTexts(), [
        'Message · Received',
        'Reply · Sent',
        'Question · Acted on',
      ])

      kestrel.queuePaused = true
      p.tasks[1].parent = 't0'
      p.issues = [
        { id: 'access', task: 't1', worker: kestrel.id, kind: 'permission', title: 'Allow checks?' },
      ]
      await refresh()
      assert.match(await states.first().innerText(), /Review permission/)
      assert.equal(await states.nth(1).innerText(), paused)

      // A paused queue must not overwrite a more specific delivery state.
      delete p.tasks[1].parent
      p.issues = [{ id: 'effort', kind: 'effort', worker: kestrel.id, message: reply.id }]
      p.messages = [
        question,
        reply,
        { ...sent, id: 'binding', text: 'Checking', attempt: 'run' },
        { ...sent, id: 'saved', text: 'Read next', defer: true, reservedFor: 't1' },
      ]
      await refresh()
      assert.deepEqual(await states.allInnerTexts(), [
        'Reply · On hold',
        'Message · Sent',
        'Message · Reserved for task',
        'Question · Acted on',
      ])
    }
  }
  assert.deepEqual(errors, [])
})

test('paused questions, replies and retries stay still through bind and unconfirmed submission', async (t) => {
  const app = await fixture(t, { offline: true })
  if (!app) return
  const { page, render, errors } = app
  const p = project('Paused', 12)
  Object.assign(p, { workers: p.workers.slice(0, 2), tasks: [], issues: [], messages: [] })
  const traffic = page.locator('.office-traffic')
  const desks = () => page.locator('.desk canvas').evaluateAll((nodes) => nodes.map((el) => el.toDataURL()))
  await render(p)
  const rest = await desks()
  for (const input of [
    { id: 'ask', kind: 'question' },
    { id: 'reply', kind: 'message', replyTo: 'previous' },
    {
      id: 'retry',
      kind: 'handoff',
      receivedAt: Date.now() - 60000,
      attempts: [{ id: 'old', status: 'failed' }],
    },
  ]) {
    const m = { ...input, from: 'w0', to: 'w1', text: 'Check lint', state: 'sent', at: Date.now() }
    p.messages = [m]
    p.events = [{ id: 'send-' + m.id, kind: m.kind, ref: m.id, worker: m.from }]
    p.paused = true
    delete p.workers[1].run
    await render(p)
    const receipt = input.id === 'retry' ? 'retry' : 'sent'
    const route = page.locator('.route')
    assert.equal(await route.getAttribute('data-receipt'), receipt)
    if (receipt === 'retry') {
      assert.match(await route.getAttribute('aria-label'), /Handoff · Retry pending/)
      await page.getByTitle('Connection settings').press('Enter')
      await page.getByRole('button', { name: 'All connections' }).press('Enter')
      const row = page.locator('.office-links-list button')
      assert.match(await row.innerText(), /Retry pending/)
      assert.match(await row.locator('time').getAttribute('aria-label'), /^Previously received /)
      await row.press('Enter')
      assert.deepEqual(await page.evaluate(() => window.actions.splice(0)), [
        [p.id, { kind: 'message', id: m.id }],
      ])
    }
    assert.equal(await traffic.count(), 0)
    assert.deepEqual(await desks(), rest)
    p.paused = false
    m.attempt = 'binding'
    p.workers[1].run = { key: m.attempt, delivery: m.id }
    await render(p)
    assert.equal(await route.getAttribute('data-receipt'), receipt)
    assert.equal(await traffic.count(), 0)
    p.workers[1].run.settings = {}
    await render(p)
    assert.equal(await traffic.count(), 0)
    confirmDelivery(p, m)
    await render(p)
    assert.equal(await traffic.count(), 1)
    m.state = 'acted'
    await render(p)
    assert.equal(await traffic.count(), 0)
  }
  assert.deepEqual(errors, [])
})

test('Find agent jumps to a stable live desk by name or role and leaves opening chat explicit', async (t) => {
  const app = await fixture(t, { offline: true, hasTouch: true, reducedMotion: 'reduce' })
  if (!app) return
  const { page, render, errors } = app
  const find = page.getByRole('button', { name: 'Find agent', exact: true })
  const search = page.getByRole('combobox', { name: 'Find agent by name or role' })
  const dialog = page.getByRole('dialog', { name: 'Find agent' })
  const selected = dialog.getByRole('option', { selected: true })
  const actions = () => page.evaluate(() => window.actions.splice(0))
  const prefs = () => page.evaluate(() => localStorage.getItem('relay:prefs'))
  const focus = (el) => el.evaluate((node) => node === document.activeElement)
  const checkTarget = async (name) => {
    const desk = page.getByRole('button', { name: new RegExp('^Open ' + name + ' ·') })
    assert.ok(await focus(desk))
    assert.ok(
      await desk.evaluate((el) => {
        const rect = el.getBoundingClientRect()
        const area = document.querySelector('.pan').getBoundingClientRect()
        const zoom = document.querySelector('.zoom').getBoundingClientRect()
        const tools = document.querySelector('.layers').getBoundingClientRect()
        return (
          rect.left >= area.left - 1 &&
          rect.right <= area.right + 1 &&
          rect.top >= area.top - 1 &&
          rect.bottom <= zoom.top &&
          zoom.right < tools.left &&
          el.closest('[data-located]') &&
          el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
        )
      }),
    )
    assert.deepEqual(await actions(), [])
    return desk
  }
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: width === 1440 ? 800 : 740 })
    const p = project('Find' + width, 15)
    p.workers[0].role = 'Aurora team lead'
    for (const name of ['Rae', 'Jade', 'Shay', 'Robin', 'Aurora']) {
      p.workers.push({
        id: 'w' + p.workers.length,
        name,
        role: name === 'Aurora' ? 'Accessibility specialist' : 'Test specialist',
        skin: 0,
        chat: [],
      })
    }
    p.workers.push({ ...p.workers[19], id: 'retired', name: 'Archived Aurora', archived: true })
    await render(p)
    const before = await prefs()
    await find.press('Enter')
    assert.ok(await focus(search))
    assert.equal(await dialog.getByRole('option').count(), 20)
    await search.fill('AURORA')
    assert.equal(await dialog.getByRole('option').count(), 2)
    assert.match(await selected.innerText(), /^Aurora/)
    await search.fill('not a match')
    await search.press('Enter')
    await dialog.getByText('No matching agents').waitFor()
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    assert.ok(await focus(find))

    const atlas = page.getByRole('button', { name: /^Open Atlas ·/ })
    await atlas.press('/')
    await search.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    assert.ok(await focus(atlas))
    await atlas.press('/')
    await search.fill('specialist')
    await search.press('ArrowUp')
    assert.match(await selected.innerText(), /Aurora/)
    await search.press('ArrowDown')
    assert.match(await selected.innerText(), /Rae/)
    await search.press('ArrowUp')
    assert.ok(
      await selected.evaluate(
        (el) => el.getBoundingClientRect().bottom <= el.parentElement.getBoundingClientRect().bottom + 1,
      ),
    )
    assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth))
    if (width === 1440) {
      await page.keyboard.down('Enter')
      await page.keyboard.down('Enter')
      await page.keyboard.up('Enter')
    } else await selected.tap()
    const desk = await checkTarget('Aurora')
    assert.equal(await prefs(), before)
    assert.ok((await desk.boundingBox()).width >= 145)
    if (width < 400) assert.equal(await page.getByTitle('Fit to view').innerText(), 'Fit')
    if (width === 1440) await desk.press('Enter')
    else await desk.tap()
    assert.deepEqual(await actions(), [[p.id, { kind: 'thread', id: 'w19' }]])
    await page.getByTitle('Fit to view').click()
    await page.locator('.office[data-fit]').waitFor()
    assert.equal(await page.locator('[data-located]').count(), 0)
  }
  assert.deepEqual(errors, [])
})

test('Find agent preserves custom layout, zoom and mission scope across live roster changes', async (t) => {
  const app = await fixture(t, { offline: true })
  if (!app) return
  const { page, render, errors } = app
  await page.setViewportSize({ width: 390, height: 730 })
  const p = project('Telescope', 12)
  p.workers[11].pos = { x: 97, y: 100 }
  p.missions = [{ id: 'schema', goal: 'Build schema', at: 1, steps: [{ task: 't11' }] }]
  p.focused = 'schema'
  p.messages.push({
    id: 'intent',
    task: 't11',
    kind: 'handoff',
    state: 'received',
    from: 'w0',
    to: 'w11',
    text: 'Hidden handoff',
  })
  const settings = JSON.stringify({ projectViews: { Telescope: { hiddenLayers: ['handoff'], zoom: 1.3 } } })
  await page.evaluate((value) => localStorage.setItem('relay:prefs', value), settings)
  await render(p)
  const find = page.getByRole('button', { name: 'Find agent' })
  const search = page.getByRole('combobox', { name: 'Find agent by name or role' })
  const selected = page.getByRole('option', { selected: true })
  await find.click()
  await page.getByRole('option', { name: /River.*Mission stage 1/ }).waitFor()
  await page.getByRole('option', { name: /Hazel.*Outside this mission/ }).click()
  const hazel = page.getByRole('button', { name: /^Open Hazel ·/ })
  assert.ok(await hazel.evaluate((el) => el === document.activeElement))
  assert.equal(await page.locator('.office').getAttribute('data-mission'), 'schema')
  assert.equal(await page.locator('.route').count(), 0)
  await hazel.press('Escape')
  assert.ok(await find.evaluate((el) => el === document.activeElement))
  await find.press('Enter')
  await search.fill('engineer')
  await search.press('ArrowDown')
  assert.match(await selected.innerText(), /River/)
  p.workers.reverse()
  await render(p)
  assert.match(await selected.innerText(), /River/)
  await search.press('Enter')
  assert.equal(await page.getByTitle('Reset zoom').innerText(), '130%')
  const river = page.getByRole('button', { name: /^Open River ·/ })
  assert.ok(
    await river.evaluate((el) => {
      const box = el.getBoundingClientRect()
      return (
        document.activeElement === el &&
        box.bottom <= document.querySelector('.zoom').getBoundingClientRect().top &&
        box.right <= innerWidth + 1
      )
    }),
  )
  assert.equal(await page.locator('.office').getAttribute('data-mission'), 'schema')
  assert.equal(await page.locator('.route').count(), 0)
  assert.equal(await page.evaluate(() => localStorage.getItem('relay:prefs')), settings)
  await find.click()
  await search.fill('river')
  p.workers[0].archived = true
  await render(p)
  await search.press('Enter')
  assert.equal(await selected.count(), 0)
  assert.ok(await search.isVisible())
  await search.fill('engineer')
  const highlighted = await selected.innerText()
  p.workers.find((w) => highlighted.includes(w.name)).archived = true
  await render(p)
  await search.press('Enter')
  await page.getByText('Agent unavailable. Choose another.').waitFor()
  await render(project('Other', 12))
  assert.equal(await search.count(), 0)
  assert.equal(await page.locator('[data-located]').count(), 0)
  assert.deepEqual(await page.evaluate(() => window.actions), [])
  assert.deepEqual(errors, [])
})

test('Office traces one agent across pointer changes without hiding desks, permissions or the selected mission', async (t) => {
  const app = await fixture(t, { hasTouch: true, offline: true })
  if (!app) return
  const { page, render, errors } = app
  const trigger = page.getByTitle('Connection settings')
  const dialog = page.getByRole('dialog', { name: 'Office connections' })
  const select = dialog.getByRole('combobox')
  const trace = dialog.getByRole('button', { name: 'Trace in Office' })
  const root = page.locator('[data-trace="source"] .select-agent')
  const peers = page.locator('[data-trace="peer"] .select-agent')
  const bar = page.locator('.trace-bar')
  const paths = page.locator('.routes g')
  const traffic = page.locator('.office-traffic')
  const desk = page.getByRole('button', { name: 'Open Sage · Engineer' })
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 457 : 810 })
    const p = project('scope' + width, 15)
    p.tasks[2].parent = 't1'
    p.messages.push({ ...p.messages[0], id: 'prior', state: 'acted', text: 'Historical exchange' })
    p.issues[0].kind = 'permission'
    p.missions = [
      { id: 'm1', goal: 'Release', steps: [{ task: 't1' }] },
      { id: 'm2', goal: 'Docs', steps: [{ task: 't6' }] },
    ]
    const press = (el) => (width === 1440 ? el.press('Enter') : el.tap())
    await page.evaluate((dark) => {
      localStorage.setItem('relay:prefs', JSON.stringify({ theme: dark ? 'dark' : 'light' }))
      window.dispatchEvent(new StorageEvent('storage', { key: 'relay:prefs' }))
    }, width === 390)
    await render(p)
    assert.equal(await bar.count(), 0)
    const total = await paths.count()
    await press(trigger)
    await press(page.getByRole('button', { name: 'All connections' }))
    assert.equal(await trace.count(), 0)
    await select.selectOption('w1')
    await press(dialog.getByRole('button', { name: 'Open 6' }))
    if (width === 1440) {
      await page.keyboard.press('Tab')
      await page.keyboard.press('Tab')
      assert.ok(await trace.evaluate((el) => el === document.activeElement))
    }
    await press(trace)
    await bar.waitFor()
    assert.equal(await paths.count(), 4)
    assert.equal(await peers.count(), 4)
    assert.equal(await page.locator('.station').count(), 15)
    assert.ok(await root.evaluate((el) => el === document.activeElement))
    assert.match(await root.getAttribute('aria-label'), /Kestrel/)
    assert.match(await peers.first().getAttribute('aria-description'), /Direct connection to Kestrel/)
    assert.equal(await traffic.count(), 0)
    if (width === 320) {
      // The fourth row is under the floating toolbar in a short phone room.
      await page.getByRole('button', { name: 'Open Echo · Engineer' }).focus()
      await page.keyboard.press('Tab')
      assert.ok(await desk.evaluate((el) => el === document.activeElement))
      assert.ok(
        (await desk.boundingBox()).y + (await desk.boundingBox()).height <
          (await page.locator('.zoom').boundingBox()).y,
      )
    }
    await desk.hover()
    assert.deepEqual(
      await paths.evaluateAll((nodes) => nodes.map((n) => n.getAttribute('opacity'))),
      Array(4).fill('1'),
    )
    assert.match(await bar.innerText(), /4 peers · 6 open/)
    const pair = page.getByRole('button', { name: /3 connections/ })
    await press(pair)
    assert.equal(await dialog.locator('.office-links-list button').count(), 3)
    assert.doesNotMatch(await dialog.innerText(), /Historical exchange/)
    await page.keyboard.press('Escape')
    await press(page.getByRole('button', { name: /Sage · Review permission/ }))
    await press(desk)
    assert.deepEqual(await page.evaluate(() => window.actions.splice(0)), [
      [p.id, { kind: 'issue', id: 'question' }],
      [p.id, { kind: 'thread', id: 'w10' }],
    ])
    await press(bar.getByRole('button', { name: /View connections for Kestrel/ }))
    assert.equal(await select.inputValue(), 'w1')
    assert.equal(await dialog.getByRole('button', { name: 'Open 6' }).getAttribute('aria-pressed'), 'true')
    await page.keyboard.press('Escape')
    assert.equal(await paths.count(), 4)

    p.focused = 'm1'
    p.workers[1].name = 'Infrastructure'.repeat(6)
    await render(p)
    assert.equal(await page.locator('.office').getAttribute('data-mission'), 'm1')
    assert.equal(await paths.count(), 2)
    assert.match(await bar.innerText(), /Infrastructure.*2 peers · 2 open/s)
    assert.ok(await bar.evaluate((el) => el.scrollWidth === el.clientWidth))
    p.focused = 'm2'
    await render(p)
    assert.equal(await paths.count(), 0)
    assert.match(await bar.innerText(), /0 open shown/)
    assert.match(await root.getAttribute('aria-description'), /Outside this mission/)
    p.focused = undefined
    await render(p)
    assert.equal(await paths.count(), 4)
    p.workers[1].archived = true
    p.workers[8].name = p.workers[1].name
    await render(p)
    assert.equal(await paths.count(), 0)
    assert.equal(await root.count(), 0)
    assert.match(await bar.innerText(), /Archived/)
    await press(bar.getByRole('button', { name: /View connections for Infrastructure/ }))
    assert.equal(await select.inputValue(), 'w1')
    assert.match(await select.locator('option:checked').innerText(), /Infrastructure/)
    assert.equal(await trace.count(), 0)
    await page.keyboard.press('Escape')
    await press(bar.getByRole('button', { name: 'End trace' }))
    assert.ok(await trigger.evaluate((el) => document.activeElement === el))
    assert.equal(await bar.count(), 0)
    assert.ok((await paths.count()) > 0 && (await paths.count()) < total)
    assert.equal(await traffic.count(), 0)
  }
  assert.deepEqual(errors, [])
})

test('Office tracing follows hidden layers and fresh receipts, including a last-row desk on a small phone', async (t) => {
  const app = await fixture(t, { hasTouch: true, offline: true, viewport: { width: 320, height: 568 } })
  if (!app) return
  const { page, render, errors } = app
  const p = project('layers', 15)
  const note = { id: 'target', from: 'w14', to: 'w13', state: 'sent', kind: 'handoff', text: 'Draft review' }
  p.messages.push(note)
  const trigger = page.getByTitle('Connection settings')
  const bar = page.locator('.trace-bar')
  const traffic = page.locator('.office-traffic')
  const routes = page.locator('.routes g')
  const start = async () => {
    await trigger.tap()
    await page.getByRole('button', { name: 'All connections' }).tap()
    const dialog = page.getByRole('dialog', { name: 'Office connections' })
    await dialog.getByRole('combobox').selectOption('w14')
    await dialog.getByRole('button', { name: /^Open 1$/ }).tap()
    await dialog.getByRole('button', { name: 'Trace in Office' }).tap()
  }
  await render(p)
  await start()
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-trace="source"] .select-agent')
    return (
      el &&
      el === document.activeElement &&
      el.getBoundingClientRect().bottom < document.querySelector('.zoom').getBoundingClientRect().top
    )
  })
  await trigger.tap()
  const handoffs = page.locator('.layer-pop').getByRole('button', { name: 'Handoffs' })
  await handoffs.tap()
  assert.equal(await routes.count(), 0)
  assert.match(await bar.innerText(), /0 open shown/)
  await bar.getByRole('button', { name: /connection layers hidden/ }).waitFor()
  confirmDelivery(p, note)
  await render(p)
  assert.equal(await traffic.count(), 0)
  await handoffs.tap()
  await page.keyboard.press('Escape')
  assert.equal(await routes.count(), 1)
  assert.equal(await traffic.count(), 0)
  note.state = 'acted'
  await render(p)
  assert.equal(await routes.count(), 0)
  assert.match(await bar.innerText(), /0 open shown/)
  const other = { ...note, id: 'other', from: 'w4', state: 'received' }
  p.messages.push(other)
  confirmDelivery(p, other)
  await render(p)
  assert.equal(await traffic.count(), 0)
  p.messages.push({ ...note, id: 'new', to: 'w12', state: 'received', text: 'Completed patch' })
  confirmDelivery(p, p.messages.at(-1))
  await render(p)
  assert.equal(await traffic.count(), 1)
  assert.equal(await routes.count(), 1)
  await page.locator('[data-trace="source"] .select-agent').press('Escape')
  assert.equal(await bar.count(), 0)
  assert.equal(await traffic.count(), 1)
  await start()
  const update = async (name) => {
    await bar.getByRole('button', { name: /View connections for Sophie/ }).tap()
    const dialog = page.getByRole('dialog', { name: 'Office connections' })
    await dialog.getByRole('button', { name }).tap()
    await dialog.getByRole('button', { name: 'Trace in Office' }).tap()
  }
  await update('Acted on 1')
  assert.equal(await page.locator('.route').getAttribute('data-receipt'), 'acted')
  assert.match(await bar.innerText(), /1 peer · 1 acted on/)
  await update('All 2')
  assert.match(await bar.innerText(), /2 peers · 2 links/)
  assert.equal(await traffic.count(), 0)
  // A crowded aisle can lack space for its badge. Keep the real exchange reachable.
  await bar.getByRole('button', { name: /View connections for Sophie/ }).tap()
  const links = page.locator('.office-links-list')
  assert.equal(await links.locator('button').count(), 2)
  await links.getByRole('button', { name: /To Ash.*Completed patch/ }).tap()
  assert.deepEqual(await page.evaluate(() => window.actions.splice(0)), [
    [p.id, { kind: 'message', id: 'new' }],
  ])
  await render({ ...p, id: 'another' })
  assert.equal(await bar.count(), 0)
  assert.ok((await routes.count()) > 1)
  assert.equal(await traffic.count(), 0)
  assert.deepEqual(await page.evaluate(() => window.actions), [])
  assert.deepEqual(errors, [])
})

test('Connections inspects the real blocking task, its review, and outstanding delegate without an extra action on messages', async (t) => {
  const app = await fixture(t, { hasTouch: true, offline: true })
  if (!app) return
  const { page, render, errors } = app
  const dialog = page.getByRole('dialog', { name: 'Office connections' })
  const select = dialog.getByRole('combobox')
  const trace = dialog.locator('.office-wait-chain')
  const toggle = trace.locator('summary')
  const routes = page.getByTitle('Connection settings')
  const actions = () => page.evaluate(() => window.actions.splice(0))
  for (const width of [1440, 390, 320]) {
    const mobile = width < 700
    const use = (el) => (mobile ? el.tap() : el.press('Enter'))
    await page.setViewportSize({ width, height: width === 320 ? 568 : 810 })
    const p = project('gates' + width, 12)
    const [a, b, c, d] = p.tasks
    a.deps = [b.id]
    a.status = 'waiting'
    b.deps = [c.id]
    c.status = 'blocked'
    d.status = 'completed'
    p.issues = [
      { id: 'allow', kind: 'permission', worker: c.worker, task: c.id, title: 'Read schema?', at: 2 },
    ]
    p.messages.push({ ...p.messages[0], id: 'unrelated', to: 'w6', state: 'acted' })
    p.missions = [{ id: 'partial', goal: 'API', steps: [{ task: a.id }] }]
    await render(p)
    const choose = async () => {
      await use(routes)
      await use(page.getByRole('button', { name: p.focused ? 'Mission connections' : 'All connections' }))
      assert.equal(await trace.count(), 0)
      await select.selectOption('w0')
    }
    await choose()
    await use(dialog.getByRole('button', { name: 'Acted on 1' }))
    assert.equal(await trace.count(), 0)
    await use(dialog.getByRole('button', { name: /^Open \d+$/ }))
    assert.match(await toggle.innerText(), /Atlas → Kestrel → Willow/)
    assert.equal(await trace.getAttribute('open'), null)
    await use(toggle)
    const item = (name) => trace.getByRole('button', { name })
    await item(/Review permission · Read schema/).waitFor()
    assert.equal(await trace.locator('div').count(), 3)
    assert.ok(
      await dialog.evaluate(
        (el) => el.scrollWidth === el.clientWidth && el.getBoundingClientRect().bottom <= innerHeight,
      ),
    )
    if (mobile) await use(item(/Build Willow/))
    else {
      for (let i = 0; i < 3; i++) await page.keyboard.press('Tab')
      assert.ok(await item(/Build Willow/).evaluate((el) => el === document.activeElement))
      await page.keyboard.press('Enter')
    }
    assert.deepEqual(await actions(), [[p.id, { kind: 'task', id: c.id }]])
    await choose()
    await use(toggle)
    await use(item(/Review permission · Read schema/))
    assert.deepEqual(await actions(), [[p.id, { kind: 'issue', id: 'allow' }]])
    await choose()
    await use(toggle)
    Object.assign(d, { parent: a.id, deps: [], status: 'working' })
    await render(p)
    assert.match(await toggle.innerText(), /4 tasks · Willow needs you/)
    await item(/Delegated by #1.*Build Nova/).waitFor()
    p.issues[0].closed = 'Approved'
    c.status = 'completed'
    await render(p)
    assert.equal(await item(/Read schema|Build Willow/).count(), 0)
    await use(item(/Build Nova/))
    assert.deepEqual(await actions(), [[p.id, { kind: 'task', id: d.id }]])
    d.status = 'cancelled'
    c.status = 'blocked'
    p.focused = 'partial'
    await render(p)
    await choose()
    await use(toggle)
    assert.match(await trace.innerText(), /External prerequisite for #1/)
    assert.equal(await item(/Build Willow/).count(), 0)
    await page.keyboard.press('Escape')
    assert.ok(await routes.evaluate((el) => el === document.activeElement))
    p.focused = undefined
    await render(p)
    await use(routes)
    await use(page.locator('.layer-pop').getByRole('button', { name: 'Dependencies' }))
    await use(page.getByRole('button', { name: 'All connections' }))
    await select.selectOption('w0')
    assert.equal(await trace.count(), 0)
    await use(dialog.locator('.office-links-list').getByRole('button', { name: /To Kestrel.*note 0$/ }))
    assert.deepEqual(await actions(), [[p.id, { kind: 'message', id: 'm|0' }]])
  }
  assert.deepEqual(errors, [])
})

test('Office previews reported turns separately from safe thread history and opens only the chosen activity', async (t) => {
  const app = await fixture(t, { offline: true, hasTouch: true, reducedMotion: 'reduce' })
  if (!app) return
  const { page, render, errors } = app
  const button = (name) => page.getByRole('button', { name, exact: true })
  const dialog = page.getByRole('dialog', { name: 'Agent activity' })
  const select = dialog.getByRole('combobox')
  const phase = dialog.getByRole('status')
  const focused = (el) => el.evaluate((node) => node === document.activeElement)
  const actions = () => page.evaluate(() => window.actions.splice(0))
  const worker = button('Open Atlas · Engineer')
  const preview = button('Activity for Atlas')
  const toolbar = button('Agent activity')
  const open = button('Open thread activity')
  const old = Date.UTC(2024, 0, 1)
  for (const width of [1440, 390, 320]) {
    const p = project('Room' + width, 15)
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
    const w = p.workers[0]
    const run = { turn: 'turn', task: 't0' }
    w.run = run
    p.workers[10].run = { turn: 'other', task: 't10' }
    Object.assign(p.issues[0], { kind: 'permission', task: 't10' })
    const log = (kind, text, n) => ({
      worker: w.id,
      id: 'event' + n,
      kind,
      text,
      at: old + n,
      ref: 'secret-id',
      detail: 'secret payload',
    })
    p.events = [
      log('command', 'Running command', 1),
      log('file', 'File change completed', 2),
      log('command', 'secret command', 3),
      log('reply', 'secret reply', 4),
      log('task', 'secret prompt', 5),
      log('tool', 'secret tool', 6),
      { ...log('command', 'Command failed', 7), worker: 'w1' },
      log('command', 'Command declined', 1e19),
    ]
    await render(p)
    assert.ok(
      await page.evaluate(
        () =>
          document.querySelector('.zoom').getBoundingClientRect().right <
          document.querySelector('.layers').getBoundingClientRect().left,
      ),
    )
    assert.equal(await page.locator('.desk-pulse').count(), 1)
    assert.equal(await worker.getAttribute('aria-keyshortcuts'), 'A')
    await worker.focus()
    await page.keyboard.press('a')
    assert.ok(await focused(select))
    assert.equal(await select.inputValue(), w.id)
    assert.equal(await phase.innerText(), 'Assignment turn active')
    assert.equal(await dialog.locator('time').count(), 4)
    assert.equal(
      await dialog.locator('time').last().getAttribute('datetime'),
      new Date(old + 1).toISOString(),
    )
    assert.match(await dialog.innerText(), /Command event/)
    assert.match(await dialog.innerText(), /File edit completed/)
    assert.doesNotMatch(await dialog.innerHTML(), /secret|Command failed|Command declined/)
    assert.ok(
      await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight),
    )
    await page.keyboard.press('Escape')
    assert.ok(await focused(worker))
    await preview.tap()
    assert.equal(await select.inputValue(), w.id)
    p.events.unshift(log('note', 'Saved a finding', 8), log('command', 'Command finished', 9))
    w.run = { ...run, finishing: true }
    await render(p)
    assert.equal(await phase.innerText(), 'Recording results')
    assert.equal(await dialog.locator('time').count(), 5)
    assert.match(await dialog.locator('li').first().innerText(), /Command finished/)
    delete w.run
    p.events = [log('command', 'Running command', 1)]
    await render(p)
    assert.equal(await phase.innerText(), 'No active turn reported')
    assert.match(await dialog.innerText(), /Command started/)
    await page.keyboard.press('Escape')
    assert.equal(await preview.count(), 0)
    assert.ok(await focused(toolbar))
    await toolbar.tap()
    assert.equal(await select.inputValue(), 'w10')
    assert.equal(await phase.innerText(), 'Awaiting permission')
    await select.selectOption('w2')
    p.workers[2].archived = true
    await render(p)
    assert.equal(await select.inputValue(), '')
    assert.equal(await open.count(), 0)
    await select.selectOption('w0')
    assert.deepEqual(await actions(), [])
    await open.tap()
    assert.deepEqual(await actions(), [[p.id, { kind: 'thread', id: w.id, tab: 'activity' }]])
    await worker.press('Enter')
    assert.deepEqual(await actions(), [[p.id, { kind: 'thread', id: w.id }]])
  }
  assert.deepEqual(errors, [])
})

test('Desk activity handles reservations, receipt evidence, demo and project switches', async (t) => {
  const app = await fixture(t, { offline: true })
  if (!app) return
  const { page, render, errors } = app
  const p = project('Solo', 12)
  const w = p.workers[0]
  p.workers = [w]
  p.tasks = []
  const m = p.messages[1]
  p.messages = [m]
  p.events = [{ id: 'm', kind: 'message', worker: w.id, ref: m.id, at: 12345, text: 'Private payload' }]
  w.run = { delivery: m.id }
  await render(p)
  const dialog = page.getByRole('dialog', { name: 'Agent activity' })
  const phase = dialog.getByRole('status')
  await page.getByRole('button', { name: 'Agent activity' }).press('Enter')
  assert.equal(await phase.innerText(), 'Preparing turn')
  assert.equal(await dialog.locator('li').count(), 0)
  m.receivedAt = 12345
  w.run.turn = 'accepted'
  await render(p)
  assert.equal(await phase.innerText(), 'Message turn active')
  assert.match(await dialog.innerText(), /Handoff received/)
  assert.doesNotMatch(await dialog.innerText(), /Private payload/)
  p.events.unshift({
    id: 'r',
    kind: 'reply',
    worker: w.id,
    ref: m.id,
    at: 12346,
    text: 'Finished reviewing message',
  })
  await render(p)
  assert.match(await dialog.innerText(), /Message review ended/)
  assert.doesNotMatch(await dialog.innerText(), /Reply recorded/)
  w.run.stopIssue = 'uncertain'
  await render(p)
  assert.equal(await phase.innerText(), 'Stop unconfirmed')
  await render({ ...p, id: 'Demo', demo: true })
  assert.equal(await dialog.count(), 0)
  assert.equal(await page.locator('.desk-pulse').count(), 0)
  await page.getByRole('button', { name: 'Agent activity' }).press('Enter')
  assert.equal(await phase.innerText(), 'Simulated agent')
  assert.deepEqual(await page.evaluate(() => window.actions), [])
  assert.deepEqual(errors, [])
})

test('Office shows only reported operations, ordered by latest open group with its oldest start', async (t) => {
  const app = await fixture(t, { offline: true, hasTouch: true, reducedMotion: 'reduce' })
  if (!app) return
  const { page, render, errors } = app
  const { observeItem, liveActivity } = await import('../server/live-items.mjs')
  const agent = page.getByRole('button', { name: 'Open Atlas · Engineer' })
  const badge = page.getByRole('button', { name: 'Activity for Atlas' })
  const modal = page.getByRole('dialog', { name: 'Agent activity' })
  const groups = modal.getByRole('list', { name: 'Open operations' })
  const phase = modal.getByRole('status').locator('strong')
  const at = Date.UTC(2026, 0, 10)
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
    const p = project('Team' + width, 15)
    const worker = p.workers[0]
    const r = (worker.run = { turn: 'turn', task: 't0' })
    p.events = Array.from({ length: 5 }, (_, i) => ({
      id: 'event' + i,
      worker: worker.id,
      kind: 'command',
      text: 'Running command',
      at: at - i,
      detail: 'private command',
    }))
    const items = [
      'commandExecution',
      'webSearch',
      'fileChange',
      'relay_team',
      'relay_ack',
      'mcpToolCall',
      'commandExecution',
    ].map((type, i) => ({
      type: type.startsWith('relay') ? 'dynamicToolCall' : type,
      tool: type,
      id: 'private-' + i,
      command: 'private argument',
    }))
    const event = (i, done = false) => {
      observeItem(r, r.turn, items[i], done, at + i * 1000)
      r.activity = liveActivity(r)
    }
    items.forEach((_, i) => event(i))
    await render(p)
    assert.equal(await badge.getAttribute('data-operation'), 'command')
    assert.equal(await badge.innerText(), '7')
    assert.match(await agent.getAttribute('aria-description'), /Open now · 2 commands, 1 tool call/)
    assert.doesNotMatch(await badge.getAttribute('title'), /private|relay_team|mcpToolCall/)
    assert.ok(await badge.evaluate((el) => el.getAnimations({ subtree: true }).length === 0))
    if (width === 1440) await agent.press('a')
    else await badge.tap()
    assert.equal(await phase.innerText(), 'Assignment turn active')
    assert.match(await modal.getByRole('heading', { name: /Open now/ }).innerText(), /Open now · 7/)
    const labels = await groups.locator('li > span').allTextContents()
    assert.deepEqual(labels, [
      '2 commands',
      '1 tool call',
      '1 message action',
      '1 context lookup',
      '1 file change',
      '1 web search',
    ])
    assert.equal(await groups.locator('time').first().getAttribute('datetime'), new Date(at).toISOString())
    assert.doesNotMatch(await modal.innerHTML(), /private|relay_team|mcpToolCall/)
    assert.ok(
      await modal.evaluate((el) => el.scrollWidth === el.clientWidth && el.scrollHeight <= el.clientHeight),
    )
    if (width === 320) {
      const region = modal.getByRole('region', { name: 'Activity details' })
      await region.press('End')
      await page.waitForFunction(() => document.querySelector('.desk-activity-scroll').scrollTop > 0)
      assert.ok(
        await modal.getByRole('button', { name: 'Open thread activity' }).evaluate((el) => {
          const b = el.getBoundingClientRect()
          return (
            b.bottom <= innerHeight &&
            el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2))
          )
        }),
      )
    }
    event(6, true)
    event(6)
    await render(p)
    assert.match(await groups.getByRole('listitem').first().innerText(), /1 tool call/)
    await page.keyboard.press('Escape')
    assert.equal(await badge.getAttribute('data-operation'), 'tool')
    assert.equal(await badge.innerText(), '6')
    for (let i = 0; i < 6; i++) event(i, true)
    await render(p)
    assert.equal(await badge.getAttribute('data-operation'), null)
    assert.doesNotMatch(await agent.getAttribute('aria-description'), /Open now/)
    assert.deepEqual(await page.evaluate(() => window.actions), [])
  }
  assert.deepEqual(errors, [])
})

test('Reported activity yields to current input, approval, held tasks and ending turns', async (t) => {
  const app = await fixture(t, { offline: true })
  if (!app) return
  const { page, render, errors } = app
  const p = project('Guards', 12)
  const agent = page.getByRole('button', { name: 'Open Atlas · Engineer' })
  const dialog = page.getByRole('dialog', { name: 'Agent activity' })
  const live = dialog.getByRole('list', { name: 'Open operations' })
  const w = p.workers[0]
  const activity = [{ kind: 'file', count: 1, since: 1234, detail: 'sensitive' }]
  w.run = { turn: 'run', task: 't0', activity }
  const issue = {
    id: 'hold',
    kind: 'permission',
    worker: w.id,
    turn: 'run',
    task: 't0',
    title: 'Allow updates?',
  }
  p.issues = [issue]
  const checkHeld = async (label) => {
    await render(p)
    assert.equal(await dialog.getByRole('status').innerText(), label)
    assert.equal(await live.count(), 0)
  }
  await render(p)
  assert.equal(await page.getByRole('button', { name: 'Activity for Atlas' }).count(), 0)
  await agent.press('a')
  await checkHeld('Awaiting permission')
  issue.kind = 'input'
  await checkHeld('Awaiting input')
  issue.kind = 'question'
  await checkHeld('Awaiting decision')
  issue.task = 'unrelated'
  await render(p)
  assert.equal(await live.count(), 1)
  p.tasks[0].status = 'waiting'
  await checkHeld('Assignment waiting')
  p.tasks[0].status = 'blocked'
  await checkHeld('Assignment blocked')
  p.tasks[0].status = 'working'
  for (const [flags, label] of [
    [{ stop: 'cancel' }, 'Stop requested'],
    [{ stopIssue: 'uncertain' }, 'Stop unconfirmed'],
    [{ checkingStop: true }, 'Checking stop request'],
    [{ finishing: true }, 'Recording results'],
    [{ checking: true }, 'Checking prerequisites'],
    [{ turn: undefined }, 'Preparing turn'],
  ]) {
    w.run = { turn: 'run', task: 't0', activity, ...flags }
    await checkHeld(label)
  }
  w.run = {
    turn: 'run',
    activity: [
      { kind: 'sensitive', count: 1, since: 1234 },
      { kind: 'file', count: 0, since: 1234 },
      { kind: 'command', count: 1, since: 1e19 },
    ],
  }
  await checkHeld('Turn active')
  assert.doesNotMatch(await dialog.innerHTML(), /sensitive/)
  delete w.run
  await checkHeld('No active turn reported')
  assert.deepEqual(errors, [])
})

test('List shows searchable live operations without replacing waits, permissions or worker actions', async (t) => {
  const app = await fixture(t, { offline: true, hasTouch: true, reducedMotion: 'reduce' })
  if (!app) return
  const { page, render, errors } = app
  await page.addStyleTag({ content: '#root{container:workspace / inline-size}' })
  const list = page.locator('.thread-item')
  const row = (name) => list.filter({ has: page.locator('button.inline strong', { hasText: name }) })
  const live = (name) => row(name).locator('.thread-live')
  const search = page.getByRole('searchbox')
  const actions = () => page.evaluate(() => window.actions.splice(0))
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
    const p = project('Studio' + width, 15)
    p.name = 'Studio'
    const item = (kind, count = 1) => ({ kind, count, since: 1000, details: 'synthetic-private-argument' })
    const run = (i, ...activity) => (p.workers[i].run = { turn: 'turn' + i, task: 't' + i, activity })
    const atlas = run(0, item('command', 2), item('tool'))
    run(1, item('command'))
    run(2, item('file'))
    p.workers[2].queuePaused = true
    p.tasks[2].files = 'src/widgets.ts'
    p.workers[6].run = { turn: 'delivery', delivery: 'peer', activity: [item('message')] }
    run(7, item('lookup')).stop = 'cancel'
    run(9, item('lookup')).finishing = true
    run(10, item('tool'))
    Object.assign(p.issues[0], { kind: 'permission', task: 't10' })
    run(11, item('search')).turn = undefined
    run(12, item('command'))
    p.workers[12].archived = true
    await render(p, 'list')
    assert.equal(await list.locator('.thread-live').count(), 3)
    assert.ok(await live('Atlas').locator('svg').isVisible())
    assert.match(
      await live('Atlas').innerText(),
      width === 320 ? /2 commands\s*\+1/ : /2 commands · 1 tool call/,
    )
    const thread = row('Atlas').locator('button.inline')
    const task = row('Atlas').locator('button.grow')
    for (const el of [thread, task]) {
      assert.match(await el.getAttribute('aria-description'), /Open now · 2 commands, 1 tool call/)
      assert.doesNotMatch(await el.getAttribute('title'), /synthetic-private/)
    }
    assert.match(await row('Willow').innerText(), /Queue paused/)
    assert.match(await live('Willow').innerText(), /1 file change/)
    assert.equal(await row('Willow').locator('.thread-files').innerText(), 'src/widgets.ts')
    assert.match(await live('Orion').innerText(), /1 message action/)
    assert.doesNotMatch(await page.locator('.records').innerHTML(), /synthetic-private/)
    assert.ok(
      await list.evaluateAll((rows) =>
        rows.every((row) => {
          const rect = row.getBoundingClientRect()
          return (
            row.scrollWidth <= row.clientWidth &&
            [...row.querySelectorAll('button,.thread-live')].every((el) => {
              const b = el.getBoundingClientRect()
              return (
                !b.width ||
                (b.left >= rect.left - 1 && b.right <= rect.right + 1 && b.bottom <= rect.bottom + 1)
              )
            })
          )
        }),
      ),
    )
    await thread.press('Enter')
    await task.tap()
    await row('Kestrel').locator('.thread-review').tap()
    await row('Sage').locator('.thread-review').press('Enter')
    await row('Orion').locator('button.grow').tap()
    assert.deepEqual(await actions(), [
      [p.id, { kind: 'thread', id: 'w0' }],
      [p.id, { kind: 'task', id: 't0' }],
      [p.id, { kind: 'task', id: 't0' }],
      [p.id, { kind: 'issue', id: 'question' }],
      [p.id, { kind: 'thread', id: 'w6', tab: 'messages' }],
    ])
    await search.fill('tool call')
    assert.equal(await list.count(), 1)
    assert.match(await live('Atlas').innerText(), /1 tool call/)
    atlas.activity = []
    await render(p, 'list')
    assert.equal(await list.count(), 0)
    await search.fill('')
    assert.equal(await live('Atlas').count(), 0)
    assert.match(await row('Atlas').innerText(), /Studio/)
    await render({ ...p, demo: true }, 'list')
    assert.equal(await list.locator('.thread-live').count(), 0)
    p.focused = 'ship'
    p.missions = [{ id: 'ship', goal: 'Release', steps: [{ task: 't0' }] }]
    p.tasks[0].status = 'queued'
    p.tasks.push({ id: 'side', worker: 'w0', title: 'Onboarding', status: 'working', deps: [] })
    atlas.task = 'side'
    atlas.activity = [item('command', 2), item('lookup', 3), item('search')]
    await render(p, 'list')
    assert.match(await task.getAttribute('aria-label'), /Other work · Onboarding/)
    assert.match(await task.getAttribute('aria-description'), /2 commands, 3 context lookups, 1 web search/)
    if (width < 400) assert.match(await live('Atlas').innerText(), /2 commands\s*\+4/)
    assert.equal(await live('Willow').count(), 0)
  }
  assert.deepEqual(errors, [])
})

test('Map separates a recorded dismissal from the question receipt and keeps its exact route', async (t) => {
  const app = await fixture(t, { offline: true, viewport: { width: 320, height: 568 } })
  if (!app) return
  const { page, render, errors } = app
  const p = project('Dismissals', 12)
  p.workers = p.workers.slice(0, 2)
  p.tasks = []
  p.issues = []
  const at = Date.now()
  const question = {
    id: 'ask',
    kind: 'question',
    task: 'former',
    from: 'w0',
    to: 'w1',
    text: 'Use the release build?',
    state: 'acted',
    at,
    result: 'Yes',
  }
  const reason = 'The original assignment moved to another worker. Delivery was not confirmed.'
  const reply = {
    id: 'answer',
    kind: 'message',
    replyTo: question.id,
    resume: question.task,
    from: 'w1',
    to: 'w0',
    state: 'sent',
    at,
    text: 'Yes',
    dismissed: true,
    dismissReason: reason,
  }
  const own = {
    id: 'direct',
    kind: 'question',
    missionQuestion: 'm',
    from: null,
    to: 'w0',
    at,
    state: 'sent',
    text: 'Check this build?',
    dismissed: true,
    dismissReason: 'Dismissed a retry held by a turn limit.',
  }
  p.messages = [own, reply, question]
  await render(p, 'map')
  assert.equal(await page.getByText(reason, { exact: false }).count(), 0)
  await page.locator('.team-map-link').press('Enter')
  const row = page.locator('.mi-list[data-detail] .mi-row')
  assert.equal(await row.locator('.mi-state').innerText(), 'Question · Acted on')
  assert.equal(await row.getByText('Reply dismissed · ' + reason, { exact: true }).count(), 1)
  assert.ok(await row.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await row.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.actions.splice(0)), [
    [p.id, { kind: 'message', id: question.id }],
  ])
  // An ambiguous or live reply, or missing historical reason, cannot explain this question.
  for (const messages of [
    [reply, { ...reply, id: 'other' }],
    [{ ...reply, dismissed: false }],
    [{ ...reply, dismissReason: undefined }],
  ]) {
    p.messages = [own, ...messages, question]
    await render(p, 'map')
    assert.doesNotMatch(
      await page.locator('.mi-list[data-detail]').innerText(),
      /Reply dismissed|Delivery was not confirmed/,
    )
  }
  await page.getByRole('button', { name: 'Focus participant Atlas' }).press('Enter')
  await page.getByText('Mission questions (1)').press('Enter')
  const direct = page.locator('.mi-questions button')
  assert.equal(await direct.getByText(own.dismissReason, { exact: true }).count(), 1)
  await direct.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.actions), [[p.id, { kind: 'message', id: own.id }]])
  assert.deepEqual(errors, [])
})

test('Office distinguishes same-name desks, finder and message targets after a reorder', async (t) => {
  const app = await fixture(t, { offline: true, viewport: { width: 320, height: 700 } })
  if (!app) return
  const { page, render, errors } = app
  const button = (name) => page.getByRole('button', { name, exact: true })
  const base = { name: 'Alex', role: 'Engineer', skin: 0, chat: [] }
  const lead = { ...base, id: 'lead-123456', lead: true }
  const api = { ...base, id: 'api-501111', accountId: 'work' }
  const qa = { ...base, id: 'qa-501111' }
  const robin = { ...base, id: 'r', name: 'Robin' }
  const p = {
    id: 'same-name',
    workers: [lead, api, qa, robin, { ...robin, id: 'old', archived: true }],
    messages: [],
    tasks: [],
    issues: [],
    events: [],
  }
  await render(p)
  assert.equal(await button('Open Robin · Engineer').count(), 1)
  for (const suffix of ['123456', 'api-501111', 'qa-501111']) {
    const name = 'Alex · ' + suffix
    const desk = button('Open ' + name + ' · Engineer')
    assert.equal(await desk.count(), 1)
    const owner = desk.locator('.desk-owner > span')
    assert.equal(await owner.innerText(), name)
    assert.ok(await owner.evaluate((el) => el.scrollWidth <= el.clientWidth))
  }
  await button('Find agent').press('Enter')
  const search = page.getByRole('combobox', { name: 'Find agent by name or role' })
  await search.fill('alex')
  await search.press('ArrowDown')
  p.workers.reverse()
  await render(p)
  const selected = page.getByRole('option', {
    name: 'Alex · api-501111 · Engineer · Idle',
    selected: true,
    exact: true,
  })
  assert.equal(await selected.count(), 1)
  assert.ok(await selected.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await search.press('Enter')
  const desk = button('Open Alex · api-501111 · Engineer')
  assert.ok(await desk.evaluate((el) => el === document.activeElement))
  await page.keyboard.press('Enter')
  await desk.press('a')
  const activity = page.getByRole('combobox', { name: 'Activity for agent' })
  assert.equal(await activity.inputValue(), api.id)
  await activity.selectOption({ label: 'Alex · qa-501111 · Engineer' })
  await button('Open thread activity').press('Enter')
  await button('Draft a message between agents').press('Enter')
  await button('Choose sender Alex · qa-501111 · Engineer').press('Enter')
  api.role = 'Reviewer'
  await render(p)
  await button('Choose recipient Alex · api-501111 · Reviewer').press('Enter')
  assert.deepEqual(await page.evaluate(() => window.actions), [
    [p.id, { kind: 'thread', id: api.id }],
    [p.id, { kind: 'thread', id: qa.id, tab: 'activity' }],
    [p.id, { kind: 'message', worker: qa.id, source: api.id }],
  ])
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  // A suffix shared across missions must keep its full link to the original worker.
  p.focused = 'm'
  p.tasks = [lead, api].map((w, i) => ({
    id: 't' + i,
    worker: w.id,
    title: 'Build',
    status: 'queued',
    deps: [],
  }))
  p.missions = [{ id: 'm', goal: 'Build', at: 1, steps: p.tasks.map((t) => ({ task: t.id })) }]
  await render(p)
  assert.equal(await button('Open Alex · api-501111 · Reviewer').count(), 1)
  assert.equal(await button('Open Alex · Engineer').count(), 1)
  p.tasks[1].worker = qa.id
  await render(p)
  assert.equal(await button('Open Alex · qa-501111 · Engineer').count(), 1)
  assert.equal(await button('Open Alex · Reviewer').count(), 1)
  assert.equal(await button('Open Alex · 501111 · Engineer').count(), 0)
  await render({ ...p, demo: true, focused: undefined })
  assert.equal(await button('Open Alex · Engineer').count(), 2)
  assert.deepEqual(errors, [])
})
