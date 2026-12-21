import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { demo as makeDemo } from '../server/demo.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, makeProject, id } from '../server/store.mjs'

async function fixture(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium for Team map checks')
    return
  }
  t.after(() => browser.close())
  const bundle = await build({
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
        import './src/office.css'
        import {TeamMap} from './src/office/TeamMap'
        const root = createRoot(document.getElementById('root'))
        window.opened = []
        window.show = (p, motion=false) => flushSync(() => root.render(
          <TeamMap p={p} motion={motion} open={panel => window.opened.push(panel)}/>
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
  const output = (ext) => bundle.outputFiles.find((file) => file.path.endsWith(ext)).text
  const page = await browser.newPage({ viewport: { width: 1100, height: 760 } })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', (route) => route.abort())
  await page.setContent(
    '<!doctype html><meta name="viewport" content="width=device-width">' +
      '<body style="margin:0"><div id="root" class="desk-space"></div>',
  )
  await page.addStyleTag({ content: output('.css') + '#root{display:flex;width:100%;height:100dvh}' })
  await page.addScriptTag({ content: output('.js') })
  const p = makeDemo()
  await page.evaluate(async (project) => {
    window.show(project)
    await document.fonts.ready
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
  }, p)
  const map = page.locator('.team-map[aria-label="Team map"]')
  await map.waitFor()
  const opened = () => page.evaluate(() => window.opened.splice(0))
  return { p, page, map, opened, errors }
}

// Four Atlas delegations share their routes with messages. The fifth work
// route is Pip's dependency, while Fern's handoff to Nova has no work edge.
const shared = ['Atlas Bolt', 'Atlas Fern', 'Atlas Nova', 'Atlas Pip']
const routes = {
  All: [...shared, 'Bolt Pip', 'Fern Nova'],
  Work: [...shared, 'Bolt Pip'],
  Messages: [...shared, 'Fern Nova'],
}

function pair(map, endpoints) {
  const [a, b] = endpoints.split(' ')
  const name = new RegExp(`(?=.*\\b${a}\\b)(?=.*\\b${b}\\b)`)
  return map.locator('.team-map-link').and(map.getByRole('button', { name }))
}

const filter = (map, name) => map.getByRole('button', { name, exact: true })

async function checkRoutes(map, selected, expected = routes[selected]) {
  for (const name of Object.keys(routes))
    assert.equal(await filter(map, name).getAttribute('aria-pressed'), String(name === selected))
  const paths = await map
    .locator('.team-map-lines .team-map-hit')
    .evaluateAll((rows) => rows.map((path) => (path.getTotalLength() > 0 ? path.getAttribute('d') : null)))
  assert.equal(paths.length, expected.length)
  assert.ok(paths.every(Boolean))
  assert.equal(new Set(paths).size, paths.length)
  assert.equal(await map.locator('.team-map-link').count(), expected.length)
  for (const endpoints of expected)
    assert.ok(await pair(map, endpoints).isVisible(), `${selected} should connect ${endpoints}`)
}

test('Team map filters real Orbit routes and opens their exact records', { timeout: 30000 }, async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { p, page, map, opened, errors } = app
  const cards = map.locator('.map-card')
  assert.equal(await cards.count(), p.workers.length)
  for (const w of p.workers) {
    const card = cards.filter({ has: page.getByRole('button', { name: `Focus ${w.name}`, exact: true }) })
    assert.ok(
      await card.getByRole('button', { name: `Open ${w.name} conversation`, exact: true }).isVisible(),
    )
  }
  await checkRoutes(map, 'All')
  for (const name of ['Work', 'Messages', 'All']) {
    await filter(map, name).press('Space')
    await checkRoutes(map, name)
  }
  assert.deepEqual(await opened(), [])

  const inspector = map.locator('.team-map-inspector')
  const issue = p.issues.find((row) => row.worker === 'Bolt')
  const focus = cards.getByRole('button', { name: 'Focus Bolt', exact: true })
  // Reach a card using real tab stops, including when route labels come first.
  const focused = () => focus.evaluate((el) => el === document.activeElement)
  const stops = await map.getByRole('button').count()
  for (let i = 0; i < stops && !(await focused()); i++) await page.keyboard.press('Tab')
  assert.ok(await focused())
  await page.keyboard.press('Enter')
  assert.equal(await focus.getAttribute('aria-pressed'), 'true')
  await inspector.getByText('Bolt', { exact: true }).waitFor()
  await checkRoutes(map, 'All', ['Atlas Bolt', 'Bolt Pip'])
  assert.deepEqual(await opened(), [])
  await inspector.getByRole('button', { name: /^Review question/ }).press('Enter')
  await cards.getByRole('button', { name: 'Open Bolt conversation' }).press('Enter')
  assert.deepEqual(await opened(), [
    { kind: 'issue', id: issue.id },
    { kind: 'thread', id: 'Bolt' },
  ])
  const clear = inspector.getByRole('button', { name: 'Clear selection' })
  await clear.click()
  assert.equal(await focus.getAttribute('aria-pressed'), 'false')

  // One line represents two independent destinations. Selecting it must
  // reveal both records without navigating until a specific row is chosen.
  const nova = p.tasks.find((task) => task.worker === 'Nova')
  const note = p.messages.find((message) => message.from === 'Atlas' && message.to === 'Nova')
  const link = pair(map, 'Atlas Nova')
  await link.click()
  assert.equal(await link.getAttribute('aria-pressed'), 'true')
  await inspector.getByRole('heading', { name: 'Connection details' }).waitFor()
  assert.deepEqual(await opened(), [])
  await inspector.getByRole('button', { name: /Atlas delegated to Nova/ }).click()
  await inspector.getByRole('button', { name: /Atlas → Nova/ }).click()
  assert.deepEqual(await opened(), [
    { kind: 'task', id: nova.id },
    { kind: 'message', id: note.id },
  ])
  await page.keyboard.press('Escape')
  await checkRoutes(map, 'All')
  assert.equal(await link.getAttribute('aria-pressed'), 'false')

  await page.setViewportSize({ width: 320, height: 568 })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  await filter(map, 'Work').click()
  await cards.getByRole('button', { name: 'Focus Pip', exact: true }).click()
  await checkRoutes(map, 'Work', ['Atlas Pip', 'Bolt Pip'])
  await inspector.getByRole('button', { name: /^Waiting for Bolt/ }).click()
  await inspector.getByRole('button', { name: 'Open thread', exact: true }).click()
  assert.deepEqual(await opened(), [
    { kind: 'issue', id: issue.id },
    { kind: 'thread', id: 'Pip' },
  ])
  // The graph may pan inside its own viewport. The page and inspector must fit.
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  assert.ok(
    await inspector.evaluate((el) => {
      const rect = el.getBoundingClientRect()
      return (
        rect.left >= -1 &&
        rect.right <= innerWidth + 1 &&
        rect.top >= -1 &&
        rect.bottom <= innerHeight + 1 &&
        el.scrollWidth <= el.clientWidth + 1
      )
    }),
  )
  assert.deepEqual(errors, [])
})

test('map follows accepted Coordinator turns and reverse deliveries on a shared route', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, map, errors } = app
  const store = new Store(':memory:')
  t.after(() => store.close())
  const project = makeProject('Offline', '/fixture', 'main')
  project.workers = ['Atlas', 'Bolt', 'Inbox'].map((name, skin) => ({
    id: name,
    name,
    skin,
    role: 'Engineer',
    codex: name,
    lead: skin === 0,
    chat: [],
  }))
  store.save(project)
  const start = Promise.withResolvers()
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  client.rpc = async (method, args) => {
    if (method !== 'turn/start') return {}
    return args.threadId === 'Bolt' ? start.promise : { turn: { id: id() } }
  }
  const c = new Coordinator(store, client, undefined, { observeCheckout: () => ({ dirty: false }) })
  c.bind = async () => {}
  const [p] = c.projects
  const [lead, child, inbox] = p.workers
  const act = (type, fields) => c.action({ type, project: p.id, key: id(), ...fields })
  const update = async () => {
    await flush()
    const packet = c.snapshot().projects[0]
    await page.evaluate((data) => window.show(data, true), packet)
    return packet
  }
  const marker = map.locator('.office-traffic')
  await act('task', { worker: lead.id, title: 'Lead release' })
  await act('pauseWorker', { worker: child.id, paused: true, expectedRevision: 0 })
  await update()
  const moved = await c.agent(p, lead, 'relay_delegate', { to: child.name, goal: 'Check tests' })
  await update()
  assert.equal(await marker.count(), 0)
  await act('reassign', { id: moved.task, worker: inbox.id })
  const redirected = await update()
  assert.ok(redirected.workers[2].run.turn)
  assert.deepEqual(redirected.tasks.find((t) => t.id === moved.task).delegationOrigin, {
    from: lead.id,
    to: child.id,
    reassigned: true,
  })
  assert.doesNotMatch(await map.innerText(), /Atlas delegated to Inbox/)
  assert.equal(await marker.count(), 0, 'the lead never delegated to Inbox')
  await act('pauseWorker', { worker: child.id, paused: false, expectedRevision: 1 })
  await c.agent(p, lead, 'relay_delegate', { to: child.name, goal: 'Check release' })
  const binding = await update()
  assert.ok(binding.workers[1].run.key && !binding.workers[1].run.turn)
  assert.equal(await marker.count(), 0)
  start.resolve({ turn: { id: id() } })
  const accepted = await update()
  const assignment = accepted.tasks.find((row) => row.id === child.run.task)
  assert.deepEqual(assignment.delegationOrigin, { from: lead.id, to: child.id })
  const started = accepted.events.find((e) => e.ref === assignment.id && e.startedAttempt)
  assert.equal(started.startedAttempt, child.run.key)
  assert.equal(started.worker, child.id)
  assert.equal(await marker.count(), 1)

  // The question keeps the arrow pointing to Bolt. The new handoff
  // from Bolt needs to travel in the opposite direction on this path.
  await c.agent(p, lead, 'relay_send', { to: child.id, kind: 'question', text: 'Ready?' })
  await update()
  await c.agent(p, child, 'relay_send', { to: lead.id, kind: 'handoff', text: 'Patch' })
  const packet = await update()
  const [message] = packet.messages
  const receipt = packet.events.find((e) => e.ref === message.id && e.worker === message.to)
  assert.equal(receipt.kind, 'message')
  assert.ok(receipt.at && receipt.at === message.receivedAt)
  assert.equal(message.attempt, packet.workers[0].run.key)
  assert.equal(await marker.count(), 1)
  assert.ok(
    await marker.evaluate((el) => {
      const path = el.closest('g').querySelector('.team-map-hit')
      const origin = path.getPointAtLength(0)
      const dest = path.getPointAtLength(path.getTotalLength())
      const svg = path.ownerSVGElement.getBoundingClientRect()
      const [animation] = el.getAnimations()
      animation.pause()
      function near(time, point) {
        animation.currentTime = time
        const rect = el.getBoundingClientRect()
        return (
          Math.hypot(rect.x + rect.width / 2 - svg.x - point.x, rect.y + rect.height / 2 - svg.y - point.y) <
          12
        )
      }
      return (
        el.style.offsetRotate === 'reverse' &&
        near(0, dest) &&
        near(animation.effect.getTiming().duration, origin)
      )
    }),
  )
  await pair(map, 'Atlas Bolt').click()
  assert.match(await map.locator('.team-map-inspector').innerText(), /Patch/)
  assert.deepEqual(errors, [])
})

test('stale, idle, blocked and ambiguous receipts stay quiet through recovery', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, p, errors } = app
  p.demo = false
  p.tasks = []
  p.issues = []
  p.messages = []
  p.events = []
  const show = (snapshot = p) =>
    page.evaluate((data) => {
      window.show(data, true)
      return document.querySelectorAll('.team-map-lines .office-traffic').length
    }, snapshot)
  const [sender, recipient] = p.workers
  function receive(from = sender, to = recipient, at = Date.now()) {
    const key = id()
    const m = {
      from: from.id,
      to: to.id,
      kind: 'handoff',
      id: id(),
      text: 'Update',
      at,
      state: 'received',
      receivedAt: at,
      attempt: key,
    }
    p.messages.unshift(m)
    p.events.unshift({ id: id(), at, kind: 'message', worker: to.id, ref: m.id })
    to.run = { key, turn: id(), delivery: m.id }
    return m
  }
  assert.equal(await show(), 0)
  receive(sender, recipient, Date.now() - 60000)
  assert.equal(await show(), 0)
  receive()
  delete recipient.run
  assert.equal(await show(), 0)
  receive()
  p.issues = [{ id: id(), worker: recipient.id, kind: 'approval', title: 'Confirm' }]
  assert.equal(await show(), 0)
  p.issues = []
  assert.equal(await show(), 0)
  receive()
  p.events[0].worker = sender.id
  assert.equal(await show(), 0)
  receive()
  p.events[0].at--
  assert.equal(await show(), 0)
  receive()
  recipient.run.key = 'a different run'
  assert.equal(await show(), 0)
  receive()
  receive(recipient, sender)
  assert.equal(await show(), 2, 'one confirmed delivery in each direction')
  const paths = await page.locator('.team-map-lines .office-traffic').evaluateAll((arrows) => {
    return arrows.map((el) => {
      const animation = el.getAnimations()[0]
      animation.pause()
      const at = (t) => {
        animation.currentTime = animation.effect.getTiming().duration * t
        const { x, y, width, height } = el.getBoundingClientRect()
        return [x + width / 2, y + height / 2]
      }
      return { start: at(0), crossing: at(0.5), end: at(1), direction: el.style.offsetRotate }
    })
  })
  const distance = ([x, y], [u, v]) => Math.hypot(x - u, y - v)
  assert.deepEqual(paths.map(({ direction }) => direction).sort(), ['auto', 'reverse'])
  assert.ok(distance(paths[0].start, paths[1].end) < 20)
  assert.ok(distance(paths[1].start, paths[0].end) < 20)
  assert.ok(distance(paths[0].start, paths[1].start) > 35)
  assert.ok(distance(paths[0].crossing, paths[1].crossing) >= 15, JSON.stringify(paths))
  assert.equal(await show({ ...p, activityStale: true }), 0)
  receive()
  assert.equal(await show(), 0, 'first snapshot after reconnect')
  const current = receive()
  assert.equal(await show(), 1)
  current.failed = true
  assert.equal(await show(), 0)
  current.failed = false
  assert.equal(await show(), 0, 'clearing a failure does not create a delivery')
  receive()
  assert.equal(await show({ ...p, id: 'different-project' }), 0)
  assert.equal(await show(), 0)
  assert.deepEqual(errors, [])
})

test('Only a newly confirmed delivery moves and the map follows the receipt', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { p, page, map, errors } = app
  await filter(map, 'Messages').click()
  // Compare updates within the same project and the same selected layer.
  p.demo = false
  const handoff = p.messages.find((m) => m.from === 'Fern' && m.to === 'Nova')
  const update = async (state) => {
    handoff.state = state
    if (state === 'received') {
      const at = Date.now()
      const key = 'attempt-' + p.events.length
      Object.assign(handoff, { attempt: key, receivedAt: at })
      p.workers.find((w) => w.id === handoff.to).run = { key, turn: 'confirmed', delivery: handoff.id }
      p.events.unshift({ id: 'event-' + key, kind: 'message', at, ref: handoff.id, worker: handoff.to })
    }
    return page.evaluate((project) => {
      window.show(project, true)
      return document.querySelectorAll('.team-map-lines .office-traffic').length
    }, p)
  }
  const link = pair(map, 'Fern Nova')
  assert.equal(await update('sent'), 0)
  assert.match(await link.getAttribute('aria-label'), /Sent/)
  assert.equal(await update('received'), 1)
  assert.match(await link.getAttribute('aria-label'), /Received/)
  assert.equal(await update('acted'), 0)
  assert.match(await link.getAttribute('aria-label'), /Acted on/)
  await filter(map, 'Work').click()
  await filter(map, 'Messages').click()
  assert.equal(await map.locator('.office-traffic').count(), 0)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  assert.equal(await update('sent'), 0)
  assert.equal(await update('received'), 0)
  await link.click()
  p.workers.find((w) => w.name === 'Fern').archived = true
  await update('received')
  assert.equal(await link.count(), 0)
  assert.equal(await map.getByRole('heading', { name: 'Connection details' }).count(), 0)
  assert.deepEqual(errors, [])
})

test('Resizing the map from desktop to laptop keeps agent cards and inspector in view', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { map, page } = app
  for (const height of [910, 648]) {
    await page.setViewportSize({ width: 1050, height })
    await page.waitForFunction(() => {
      const stage = document.querySelector('.team-map-stage')
      const viewport = document.querySelector('.team-map-viewport')
      return (
        stage.clientHeight === viewport.clientHeight &&
        viewport.getBoundingClientRect().bottom <= innerHeight + 1
      )
    })
    const bounds = await map
      .locator('.team-map-node, .team-map-link, .team-map-inspector')
      .evaluateAll((items) => items.map((el) => el.getBoundingClientRect().bottom))
    assert.equal(bounds.length, 12)
    assert.ok(bounds.every((bottom) => bottom <= height + 1))
  }
})

test('keyboard edges focus the first receipt once and restore the edge on Escape or Clear', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { p, map, page, opened, errors } = app
  p.workers = Array.from({ length: 12 }, (_, i) => ({
    id: 'agent' + i,
    name: 'Writer' + i,
    role: 'Writer',
    skin: i % 5,
    chat: [],
  }))
  p.workers[1].queuePaused = true
  p.tasks = []
  p.events = []
  p.issues = []
  p.messages = [
    { id: 'old', from: 'agent0', to: 'agent1', text: 'Await release', kind: 'message', state: 'sent', at: 1 },
    {
      id: 'new',
      from: 'agent1',
      to: 'agent0',
      text: 'Seen',
      kind: 'message',
      state: 'received',
      at: 2,
      receivedAt: 3,
    },
  ]
  const show = () => page.evaluate((data) => window.show(data), p)
  const edge = pair(map, 'Writer0 Writer1')
  const rows = map.locator('.mi-list[data-detail] .mi-row')
  const focused = (el) => el.evaluate((node) => node === document.activeElement)
  const key = page.keyboard
  for (const width of [1100, 320]) {
    await page.setViewportSize({ width, height: 600 })
    p.workers[1].queuePaused = true
    await show()
    await edge.focus()
    await key.down('Enter')
    await rows.first().waitFor()
    assert.ok(await focused(rows.first()))
    await key.down('Enter')
    await key.up('Enter')
    assert.deepEqual(await opened(), [])
    // A newer receipt sorting first must not capture the next activation.
    p.workers[1].queuePaused = false
    await show()
    assert.match(await rows.last().innerText(), /Await release/)
    assert.ok(await focused(rows.last()))
    await key.press('Space')
    assert.deepEqual(await opened(), [{ kind: 'message', id: 'old' }])
    await key.press('Escape')
    assert.ok(await focused(edge))
    await key.press('Space')
    assert.ok(await focused(rows.first()))
    assert.deepEqual(await opened(), [])
    await key.press('Enter')
    assert.deepEqual(await opened(), [{ kind: 'message', id: 'new' }])
    await filter(map, 'Clear selection').press('Enter')
    assert.ok(await focused(edge))
    await edge.click()
    await rows.first().waitFor()
    assert.ok(await focused(edge))
    await filter(map, 'Clear selection').click()
    assert.deepEqual(await opened(), [])
  }
  assert.deepEqual(errors, [])
})
