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
        import {missionScope} from './src/missions/scope'
        const root = createRoot(document.getElementById('root'))
        window.opened = []
        window.show = ([p, accounts, mission]) => flushSync(() => root.render(
          <TeamMap p={p} scope={missionScope(p, mission)} accounts={accounts} motion={false} open={panel => window.opened.push(panel)}/>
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

const geometry = (page) =>
  page.evaluate(() => ({
    cards: [...document.querySelectorAll('.map-card')].map((el) => el.getBoundingClientRect().toJSON()),
    routes: [...document.querySelectorAll('.team-map-hit')].map((el) => el.getAttribute('d')),
  }))

test('Team map looks up Codex accounts independently of checkout sharing', { timeout: 25000 }, async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, show } = app
  const main = { id: 'default', provider: 'codex', name: 'Default', online: true, signedIn: true }
  const work = { ...main, id: 'work', name: 'Studio West', online: false }
  const other = { ...main, id: 'lab', name: 'Lab-' + 'Engineering'.repeat(10), signedIn: false }
  const accounts = [main, work, other]
  const p = demo()
  const button = (name) => page.getByRole('button', { name, exact: true })
  const finder = button('Find agents by account')
  const query = page.getByRole('searchbox', { name: 'Search accounts and agents' })
  const card = (name) => page.locator('.map-card').filter({ has: button('Focus ' + name) })
  const inspector = page.getByRole('complementary', { name: 'Map inspector' })
  await show(p, accounts)
  assert.equal(await finder.count(), 0)
  p.demo = false
  p.cwd = '/fixture/orbit'
  await show(p, [main])
  assert.equal(await finder.count(), 0)
  assert.equal(await page.locator('.map-card-account').count(), 0)
  const before = await geometry(page)
  assert.equal(before.routes.length, 6)

  const [, nova, bolt, fern, pip] = p.workers
  nova.accountId = work.id
  nova.run = { ...nova.run, turn: 'current', settings: { model: 'Alpha', effort: 'high' } }
  nova.nextSettings = { model: 'Beta', effort: 'medium' }
  bolt.accountId = other.id
  fern.accountId = 'removed-id'
  Object.assign(pip, { accountId: work.id, cwd: '/fixture/separate', branch: p.branch })
  await show(p, accounts)
  assert.deepEqual(await geometry(page), before)
  assert.match(await card('Atlas').innerText(), /Default/)
  assert.match(await button('Focus Nova').getAttribute('aria-description'), /Studio West · Offline/)
  assert.match(await card('Bolt').innerText(), /Signed out/)
  assert.match(await card('Fern').innerText(), /Unavailable/)
  assert.doesNotMatch(await card('Fern').innerText(), /Default|removed-id/)

  await finder.press('Enter')
  await query.fill('WEST')
  const results = page.getByRole('dialog').getByRole('button', { name: /Studio West/ })
  assert.equal(await results.count(), 2)
  await query.fill('west nova')
  await query.press('Enter')
  assert.equal(await button('Focus Nova').getAttribute('aria-pressed'), 'true')
  assert.match(await inspector.innerText(), /Studio West · Offline/)
  const settings = inspector.getByLabel('Turn settings')
  assert.match(await settings.innerText(), /Current turn\s+Alpha · high reasoning/)
  assert.match(await settings.innerText(), /Next turn\s+Settings unknown/)
  assert.doesNotMatch(await settings.innerText(), /Beta|medium reasoning/)
  work.online = true
  work.models = [{ id: 'Beta', efforts: ['medium'] }]
  await show(p, accounts)
  assert.match(await settings.innerText(), /Next turn\s+Beta · medium reasoning/)
  assert.match(await inspector.innerText(), /different accounts share files/)
  assert.deepEqual(await page.evaluate(() => window.opened), [])

  // The same Codex account can own two agents in different worktrees.
  await button('Files').click()
  const files = page.getByRole('region', { name: 'Agents by checkout' })
  const shared = files.getByRole('region', { name: /Project checkout/ })
  assert.equal(await shared.getByText('Studio West', { exact: true }).count(), 1)
  assert.equal(await files.getByText('Studio West', { exact: true }).count(), 2)
  await finder.click()
  await query.fill('pip')
  await results.click()
  assert.doesNotMatch(await inspector.innerText(), /Shared checkout|different accounts share files/)
  await button('Open thread').click()
  assert.deepEqual(await page.evaluate(() => window.opened), [{ kind: 'thread', id: pip.id }])

  await page.setViewportSize({ width: 320, height: 568 })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  await button('All').click()
  await finder.click()
  await query.fill('engineering')
  const result = page.getByRole('dialog').getByRole('button', { name: /Bolt.*Lab-.*Signed out/ })
  assert.equal(await result.getAttribute('title'), 'Bolt · ' + other.name + ' · Signed out')
  const bounds = await result.evaluate((el) => {
    const name = el.querySelector('strong')
    return {
      height: el.offsetHeight,
      nameHeight: name.offsetHeight,
      nameFits: name.scrollWidth <= name.clientWidth,
      rowFits: el.scrollWidth <= el.clientWidth,
    }
  })
  assert.ok(bounds.height <= 60 && bounds.nameHeight <= 20, JSON.stringify(bounds))
  assert.ok(bounds.nameFits && bounds.rowFits)
  await query.press('Enter')
  assert.ok((await inspector.innerText()).includes(other.name))
  const clipped = await page
    .locator('.team-map-top, .map-card-focus, .mi-scroll')
    .evaluateAll((rows) =>
      rows
        .filter(
          (el) => el.scrollWidth > el.clientWidth + 1 || el.getBoundingClientRect().right > innerWidth + 1,
        )
        .map((el) => el.className),
    )
  assert.deepEqual(clipped, [])

  // An account disappearing during a search cannot redirect to Default.
  await finder.click()
  await query.fill('Studio')
  await show(p, [main, other])
  await page.getByText('No matching agents on this map.').waitFor()
  await query.press('Enter')
  assert.ok(await query.isVisible())
  await query.press('Escape')
  assert.ok(await finder.evaluate((el) => document.activeElement === el))
  assert.match(await card('Nova').innerText(), /Unavailable/)
  assert.equal(await button('Focus Bolt').getAttribute('aria-pressed'), 'true')

  // A project can outlive its account configuration.
  await show(p)
  assert.match(await card('Atlas').innerText(), /Default/)
  assert.match(await card('Nova').innerText(), /Unavailable/)
  assert.doesNotMatch(await inspector.innerText(), /Default|Engineering/)
})

test('Map cards lead with current work and keep the owner and account readable', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, show } = app
  const p = demo()
  p.demo = false
  p.cwd = '/fixture/orbit'
  const [lead, , , idle, peer] = p.workers
  const task = p.tasks.find((task) => task.worker === lead.id)
  task.title = 'Restore sign-in for expired sessions and add coverage for ' + 'LegacyClient'.repeat(8)
  lead.name = 'Alexandria from the authentication team'
  lead.accountId = 'studio'
  lead.cwd = '/fixture/worktree'
  lead.branch = 'feature/' + 'session-recovery-'.repeat(5)
  lead.run = { task: task.id, settings: { model: 'LongModelName'.repeat(5), effort: 'high' } }
  const account = { id: 'studio', name: 'Engineering'.repeat(8), online: true, signedIn: false }
  p.tasks.find((task) => task.worker === idle.id).status = 'completed'
  // This turn handles a delivery while a different assignment waits.
  peer.run = { delivery: p.messages.find((message) => message.to === peer.id).id }
  const focus = (w) => page.getByRole('button', { name: 'Focus ' + w.name, exact: true })

  for (const width of [1100, 300]) {
    await page.setViewportSize({ width, height: 760 })
    await show(p, [account])
    assert.equal(await focus(idle).locator('.map-card-task').textContent(), idle.role)
    assert.equal(await focus(peer).locator('.map-card-task').textContent(), 'Reviewing message')
    const button = focus(lead)
    assert.equal(await button.locator('.map-card-task').textContent(), task.title)
    const description = await button.getAttribute('aria-description')
    for (const text of [task.title, 'Team lead', 'Working', account.name, 'Signed out', lead.branch])
      assert.ok(description.includes(text), text)

    const layout = await button.evaluate((el) => {
      const task = el.querySelector('.map-card-task')
      const owner = el.querySelector('.map-card-name strong')
      const rows = Array.from(el.children, (child) => child.getBoundingClientRect())
      const rect = el.getBoundingClientRect()
      return {
        taskFirst: task === el.firstElementChild,
        prominent: parseFloat(getComputedStyle(task).fontSize) > parseFloat(getComputedStyle(owner).fontSize),
        twoLines: task.clientHeight === 2 * parseFloat(getComputedStyle(task).lineHeight),
        fits: el.scrollWidth === el.clientWidth && el.scrollHeight === el.clientHeight,
        separate: rows.every(
          (row, i) => row.top >= (rows[i - 1]?.bottom ?? rect.top) && row.bottom <= rect.bottom,
        ),
      }
    })
    for (const [rule, met] of Object.entries(layout)) assert.ok(met, rule + ' at ' + width)
  }
  await page.getByRole('button', { name: 'Open ' + lead.name + ' conversation' }).press('Enter')
  assert.deepEqual(await page.evaluate(() => window.opened), [{ kind: 'thread', id: lead.id }])
})

test('card labels and avatar pins follow this turn, including an unknown or stale model', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, show } = app
  const p = demo()
  p.demo = false
  const worker = p.workers[0]
  const card = page.getByRole('button', { name: 'Focus ' + worker.name, exact: true })
  const row = card.locator('.model-hint')
  const pin = () => card.locator('canvas').evaluate((canvas) => canvas.toDataURL())
  worker.run = { turn: 'a', settings: { model: 'gpt-5.3-codex', effort: 'high' } }
  worker.nextSettings = { model: 'gpt-6', effort: 'low' }
  await show(p)
  const original = await pin()
  assert.equal(await row.getAttribute('title'), 'Current turn · gpt-5.3-codex · high reasoning')
  assert.match(await card.getAttribute('aria-description'), /Current turn · gpt-5.3-codex · high reasoning/)
  assert.doesNotMatch(await card.innerText(), /gpt-6|low|Fast/)
  worker.nextSettings.effort = 'medium'
  await show(p)
  assert.equal(await pin(), original)
  assert.equal(await row.getAttribute('title'), 'Current turn · gpt-5.3-codex · high reasoning')

  delete worker.run.settings
  await show(p)
  assert.equal(await row.count(), 0, 'an unknown current model cannot inherit a later default')
  const plain = await pin()
  assert.notEqual(plain, original)
  delete worker.run
  await show(p)
  assert.equal(await row.count(), 0, 'no profile available to confirm the projection')
  const primary = {
    id: 'default',
    name: 'Default',
    provider: 'codex',
    online: true,
    signedIn: true,
    models: [{ id: 'gpt-6', efforts: ['medium'] }],
  }
  await show(p, [primary])
  assert.equal(await row.getAttribute('title'), 'Next turn · gpt-6 · medium reasoning')
  const next = await pin()
  assert.notEqual(next, original)
  assert.notEqual(next, plain)

  await page.setViewportSize({ width: 320, height: 580 })
  worker.nextSettings.model = 'long-id-'.repeat(40)
  await show(p, [{ id: 'secondary', name: 'Studio', online: true, signedIn: true }])
  assert.equal(await row.count(), 0, 'a different profile cannot confirm the default model')
  primary.models[0].id = worker.nextSettings.model
  await show(p, [primary, { ...primary, id: 'secondary', name: 'Studio' }])
  assert.equal(
    await card.evaluate(
      (el) => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1,
    ),
    true,
  )
  assert.equal(await row.locator('b').innerText(), 'medium')
  p.activityStale = true
  await show(p, [primary])
  assert.equal(await pin(), plain)
  assert.equal(await row.count(), 0)
})

test('selected Map receipts show the exact account wait and keep recovery separate', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, show } = app
  const primary = { id: 'default', provider: 'codex', name: 'Home', online: true, signedIn: true }
  const work = { ...primary, id: 'work', name: 'Studio', online: false }
  const accounts = [primary, work]
  const p = demo()
  const sender = { id: 'sender', name: 'Alex', role: 'Developer', skin: 1, chat: [] }
  const owner = { ...sender, id: 'recipient', accountId: 'work' }
  const first = {
    id: 'first',
    kind: 'message',
    from: sender.id,
    to: owner.id,
    at: 10,
    state: 'sent',
    text: 'Check build',
  }
  const later = { ...first, id: 'later', at: 11, text: 'Also check lint' }
  Object.assign(p, {
    demo: false,
    paused: false,
    workers: [sender, owner],
    tasks: [],
    issues: [],
    messages: [later, first],
  })
  const inspector = page.getByRole('complementary', { name: 'Map inspector' })
  const row = (text) => inspector.locator('.mi-row').filter({ hasText: text })
  const recovery = inspector.locator('.mi-recovery')
  const refresh = () => show(p, accounts)
  await refresh()
  assert.equal(await recovery.count(), 0)
  await page.locator('.team-map-link').press('Enter')
  assert.match(await row(first.text).innerText(), /Message · Sent · Account offline/)
  assert.doesNotMatch(await row(later.text).innerText(), /Account offline/)
  assert.equal(await recovery.count(), 1)
  await row(first.text).press('Enter')
  await inspector.getByRole('button', { name: /Connection settings · Alex · ipient/ }).press('Space')
  await recovery.focus()
  await page.keyboard.down('Space')
  owner.threadAccountMismatch = true
  await refresh()
  await page.keyboard.up('Space')
  assert.match(await row(first.text).innerText(), /Thread account mismatch/)
  await recovery.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.opened), [
    { kind: 'message', id: first.id },
    { kind: 'settings', tab: 'account' },
    { kind: 'thread', id: owner.id },
  ])
  delete owner.threadAccountMismatch
  owner.queuePaused = true
  await refresh()
  assert.match(await row(first.text).innerText(), /Queue paused/)
  assert.equal(await recovery.count(), 0)
  owner.queuePaused = false
  p.issues = [{ kind: 'effort', id: 'hold', worker: owner.id, message: first.id }]
  await refresh()
  assert.match(await row(first.text).innerText(), /On hold/)
  assert.equal(await recovery.count(), 0)
  p.issues = []
  p.messages = [first]
  p.cwd = '/fixture'
  p.tasks = [
    {
      id: 'gate',
      title: 'Check',
      worker: sender.id,
      status: 'waiting',
      deps: [],
      requireCheck: true,
      checkRuns: [{ worker: sender.id, cwd: p.cwd, status: 'running' }],
    },
  ]
  await refresh()
  assert.equal(await recovery.count(), 0)
  p.tasks = []
  for (const [change, label] of [
    [{ receivedAt: 12 }, 'Retry pending'],
    [{ state: 'received' }, 'Received'],
    [{ state: 'acted' }, 'Acted on'],
    [{ defer: true }, 'Next assignment'],
    [{ attempt: 'pending' }, 'Sent'],
    [{ attempts: [{ id: 'before' }] }, 'Sent'],
  ]) {
    p.messages = [{ ...first, ...change }]
    await refresh()
    assert.ok((await row(first.text).innerText()).includes(label))
    assert.equal(await recovery.count(), 0)
  }
  const task = { id: 'job', title: 'Verify release', worker: owner.id, status: 'queued', at: 1, deps: [] }
  const question = {
    ...first,
    id: 'q',
    kind: 'question',
    from: owner.id,
    to: sender.id,
    task: task.id,
    state: 'acted',
    result: 'Yes',
    text: 'Ready?',
  }
  const reply = { ...later, id: task.id, replyTo: 'q', resume: task.id, text: 'Yes' }
  p.tasks = [task]
  p.messages = [reply, question]
  work.accountChanged = true
  await page.setViewportSize({ width: 320, height: 640 })
  await refresh()
  assert.match(await row(reply.text).innerText(), /Reply · Sent · Sign-in changed/)
  assert.doesNotMatch(await row(question.text).innerText(), /Sign-in changed/)
  assert.ok(await recovery.isVisible())
  assert.ok(await inspector.locator('.mi-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth))
  // Overview may prioritize the task. The reply still waits for the same account.
  p.events = [
    { kind: 'task', ref: task.id, at: 10, text: 'Moved “Verify release” to the front of the queue' },
  ]
  for (const deadline of [undefined, 4]) {
    task.deadline = deadline
    await refresh()
    assert.match(await row(reply.text).innerText(), /Reply · Sent · Sign-in changed/)
    assert.match(await recovery.getAttribute('aria-label'), /Sign-in changed/)
    assert.doesNotMatch(await row(reply.text).innerText(), /Prioritized|Overdue/)
  }
  p.events = []
  delete task.deadline
  for (const extra of [
    { activityStale: true },
    { paused: true },
    { storageHold: { id: 'hold' } },
    { tasks: [{ ...task, worker: sender.id }] },
    { messages: [reply, question, { ...reply, id: 'other' }] },
    { messages: [reply, { ...question, result: 'No' }] },
    { workers: [sender, owner, { ...sender }] },
    { usage: { waits: [{ kind: 'capacity', worker: owner.id, message: reply.id }] } },
  ]) {
    await show({ ...p, ...extra }, accounts)
    assert.equal(await recovery.count(), 0)
    assert.doesNotMatch((await row(reply.text).allInnerTexts()).join(' '), /Sign-in changed/)
  }
  await show(p, [...accounts, work])
  assert.equal(await recovery.count(), 0)
  delete work.accountChanged
  work.online = true
  await refresh()
  assert.equal(await recovery.count(), 0)
  assert.match(await row(reply.text).innerText(), /Reply · Sent/)
})

test('paging a Map pair keeps pending exchanges, keyboard focus and mission boundaries intact', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, show } = app
  await page.setViewportSize({ width: 320, height: 640 })
  const p = demo()
  const accounts = ['default', 'work'].map((id) => ({
    id,
    name: id,
    provider: 'codex',
    online: id === 'default',
    signedIn: id === 'default',
  }))
  const [a, b] = p.workers
  a.accountId = 'work'
  const job = { id: 'job', worker: a.id, title: 'Inspect release', status: 'queued', at: 1, deps: [] }
  const question = {
    id: 'ask',
    from: a.id,
    to: b.id,
    task: job.id,
    kind: 'question',
    text: 'Ready?',
    result: 'Go ahead',
    state: 'acted',
    at: 2,
  }
  const reply = {
    id: 'answer',
    replyTo: question.id,
    resume: job.id,
    from: b.id,
    to: a.id,
    kind: 'message',
    text: question.result,
    state: 'sent',
    at: 3,
  }
  const past = (i) => ({
    id: 'past' + i,
    task: job.id,
    from: a.id,
    to: b.id,
    kind: 'message',
    text: 'Update ' + i,
    state: 'acted',
    at: i + 4,
  })
  Object.assign(p, {
    demo: false,
    workers: [a, b],
    events: [],
    issues: [],
    tasks: [job],
    missions: [{ id: 'launch', goal: 'Launch', steps: [{ task: job.id }] }],
    messages: [
      { ...past(999), task: undefined, text: 'Other mission' },
      ...Array.from({ length: 86 }, (_, i) => past(86 - i)),
      reply,
      question,
    ],
  })
  const refresh = () => show(p, accounts, 'launch')
  await refresh()
  const inspector = page.locator('.map-inspector')
  const rows = inspector.locator('.mi-row')
  const more = inspector.getByRole('button', { name: /Show more/ })
  const edge = page.locator('.team-map-link')
  const key = page.keyboard
  const pending = b.name + ' → ' + a.name + ' · Reply · Sent · Launch · Stage 1'
  const pastLabel = a.name + ' → ' + b.name + ' · Message · Acted on · Launch · Stage 1'
  const summary = [pending, pastLabel, pastLabel, '85 more links']
  assert.equal(await edge.getAttribute('title'), summary.join('\n'))
  const namedEdge = page.getByRole('button', { name: 'Reply · ' + summary.join(' '), exact: true })
  assert.equal(await namedEdge.count(), 1)
  await namedEdge.press('Enter')
  assert.equal(await rows.count(), 42)
  assert.equal(await inspector.getByText('Other mission').count(), 0)
  assert.ok(await inspector.getByText('Ready?').isVisible())
  assert.match(await page.locator(':focus').innerText(), /Reply · Sent · .*Stage 1 · Account offline/)
  await key.press('Enter')
  await key.press('Tab')
  await key.press('Space')
  await more.press('Enter')
  const focused = page.locator(':focus .mi-snippet')
  assert.equal(await focused.innerText(), 'Update 46')
  // Push the exact focused row past the second page. It must still open by ID.
  p.messages.unshift(...Array.from({ length: 45 }, (_, i) => past(150 - i)))
  await refresh()
  assert.ok((await edge.getAttribute('aria-label')).endsWith('130 more links'))
  assert.equal(await focused.innerText(), 'Update 46')
  await key.press('Enter')
  await more.press('Space')
  assert.equal(await focused.innerText(), 'Update 51')
  await more.press('Enter')
  assert.equal(await more.count(), 0)
  assert.equal(await rows.count(), 133)
  assert.equal(await inspector.getByText('Other mission').count(), 0)
  assert.ok(await inspector.locator('.mi-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await key.press('Escape')
  assert.ok(await edge.evaluate((el) => el === document.activeElement))
  await key.press('Enter')
  assert.equal(await rows.count(), 42)
  p.messages = [reply, question]
  await refresh()
  const pairTitle = pending + '\n' + a.name + ' → ' + b.name + ' · Question · Acted on · Launch · Stage 1'
  assert.equal(await edge.getAttribute('title'), pairTitle)
  assert.equal(await edge.getAttribute('aria-label'), 'Reply · ' + pairTitle)
  assert.deepEqual(await page.evaluate(() => window.opened), [
    { kind: 'message', id: reply.id },
    { kind: 'settings', tab: 'account' },
    { kind: 'message', id: 'past46' },
  ])
})
