import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

function fixture({ p, ari, scout, first, second }) {
  p.workers = p.workers.filter((w) => w.provider !== 'claude')
  p.completionRules = [
    {
      id: 'idle',
      from: ari.id,
      to: second.id,
      fromAccount: 'default',
      toAccount: 'default',
      defer: true,
      note: 'Check this work.',
    },
  ]
  p.tasks = [{ id: 'design', worker: ari.id, at: 1, title: 'Design checkout', status: 'waiting', deps: [] }]
  p.missions = [{ id: 'audit', goal: 'Audit', at: 1, steps: [{ id: 'first', task: 'design' }] }]
  const send = (id, from, to, extra) => ({
    id,
    from: from?.id,
    to: to.id,
    text: id,
    kind: 'message',
    state: 'sent',
    at: 100,
    ...extra,
  })
  p.messages = [
    send('ask', ari, scout, {
      kind: 'question',
      state: 'received',
      at: 20,
      receivedAt: 30,
      task: 'design',
      text: 'Which checkout?',
    }),
    send('history', scout, ari, { state: 'received', at: 80, receivedAt: 90 }),
    send('answered', first, second, { state: 'acted', kind: 'question', at: 110, actedAt: 120 }),
    send('reply', second, first, { replyTo: 'answered', at: 120, text: 'Report sent' }),
    send('next', ari, first, { kind: 'handoff', defer: true, task: 'design', at: 40 }),
    send('held', scout, first, { at: 160 }),
    send('failed', second, scout, { failed: true }),
    send('cancelled', ari, second, { defer: true, deliveryHold: 'cancelled' }),
    send('withdrawn', ari, first, { withdrawnAt: 120, defer: true }),
    send('dismissed', ari, scout, { dismissed: true }),
    send('retired', { id: 'old' }, first),
    send('private', null, first, { createdByUser: true }),
  ]
  p.issues = [{ id: 'limit', worker: first.id, kind: 'effort', title: 'Budget hold', message: 'held' }]
}

async function messages(page) {
  const map = page.locator('.team-map')
  const button = (name) => map.getByRole('button', { name, exact: true })
  const edge = map.locator('.team-map-link')
  const rows = map.locator('.mi-row')
  const filter = map.getByRole('combobox', { name: 'Filter messages' })
  await button('Messages').click()
  const options = () => filter.locator('option').allTextContents()
  return { map, button, edge, rows, filter, options }
}

test('Messages filters individual deliveries, preserves direction and opens a complete receipt from a filtered pair', async (t) => {
  const app = await chatProject(t, fixture)
  if (!app) return
  const { page, errors, actions } = app
  const { map, button, edge, rows, filter, options } = await messages(page)
  assert.deepEqual(await options(), [
    'All messages · 9',
    'Pending · 6',
    'Awaiting reply · 1',
    'Awaiting delivery · 1',
    'Blocked · 3',
    'Deferred · 1',
    'Starred · 0',
    'Questions · 2',
    'Replies · 1',
    'Handoffs · 1',
    'Automatic task updates · 0',
    'Standing rule updates · 0',
    'One-time updates · 0',
  ])
  await filter.press('p')
  assert.equal(await filter.inputValue(), 'Pending')
  assert.equal(await rows.count(), 6)
  assert.equal(await edge.count(), 6)
  assert.equal(await map.locator('.team-map-lines [marker-start]').count(), 0)
  assert.equal(await map.locator('.team-map-link[data-pending="Blocked"]').count(), 3)
  assert.equal(await map.locator('.map-card').count(), 4)
  const text = (await rows.allInnerTexts()).join(' ')
  assert.doesNotMatch(text, /history|answered|withdrawn|dismissed|retired|private|Completion rule/)
  assert.match(text, /Reply pending/)
  assert.match(text, /On hold/)
  assert.match(text, /Needs assignment/)
  await button('Focus Ari').press('Enter')
  assert.equal((await options())[1], 'Pending · 3')
  await filter.selectOption('Waiting')
  await map.getByText('No matching messages').waitFor()
  assert.equal(await button('Focus Ari').getAttribute('aria-pressed'), 'true')
  await button('Clear selection').click()
  assert.equal(await rows.count(), 1)
  assert.match(await rows.innerText(), /Morgan · 222222 → Morgan · 111111[\s\S]*Reply · Sent/)
  await edge.press('Enter')
  assert.equal(await map.locator('.mi-row:focus').count(), 1)
  assert.equal((await options())[0], 'All messages · 2')
  await button('View conversation').click()
  const chat = map.locator('.pair-panel')
  assert.match(await chat.innerText(), /Report sent/)
  assert.doesNotMatch(await chat.innerText(), /answered/)
  await button('Back to links').click()
  await rows.click()
  await page.getByRole('dialog').getByRole('button', { name: 'Show on Map' }).click()
  const exact = map.locator('.mi-row[aria-current="true"]:focus')
  await exact.waitFor()
  assert.match(await exact.innerText(), /Report sent/)
  assert.equal(await filter.inputValue(), 'All')
  assert.equal(await rows.count(), 2)
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('Pending follows the mission and live receipts through replay, phone layout and layer changes', async (t) => {
  const app = await chatProject(t, fixture)
  if (!app) return
  const { page, p, publish, errors } = app
  const { map, button, filter, edge, options } = await messages(page)
  await filter.selectOption('Blocked')
  await page.getByLabel('Mission filter').selectOption('audit')
  await button('Messages').click()
  assert.equal(await filter.inputValue(), 'All')
  assert.deepEqual(await options(), [
    'All messages · 2',
    'Pending · 2',
    'Awaiting reply · 1',
    'Awaiting delivery · 0',
    'Blocked · 0',
    'Deferred · 1',
    'Starred · 0',
    'Questions · 1',
    'Replies · 0',
    'Handoffs · 1',
    'Automatic task updates · 0',
    'Standing rule updates · 0',
    'One-time updates · 0',
  ])
  await filter.selectOption('Pending')
  await button('Replay messages').press('Enter')
  const replay = map.getByRole('group', { name: 'Message replay' })
  assert.equal(await replay.getByRole('slider').getAttribute('aria-valuetext'), '1 of 2')
  assert.match(await replay.innerText(), /Which checkout/)
  await button('Play messages').click()
  assert.equal(
    await map
      .locator('.team-map-lines g > path:first-child')
      .evaluate((el) => getComputedStyle(el).animationName),
    'none',
  )
  await button('Close replay').click()
  assert.equal(await filter.inputValue(), 'Pending')
  await filter.selectOption('Unanswered')
  await page.setViewportSize({ width: 320, height: 568 })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  await edge.press('Enter')
  assert.match(await map.locator('.mi-row:focus').innerText(), /Which checkout/)
  await page.keyboard.press('Escape')
  assert.equal(await edge.evaluate((el) => document.activeElement === el), true)
  const bar = map.locator('.map-edit-bar')
  assert.ok(await bar.evaluate((el) => el.clientHeight < 48 && el.scrollWidth <= el.clientWidth))
  await filter.selectOption('Deferred')
  assert.match(await edge.getAttribute('aria-label'), /Handoff · Next assignment/)
  const update = p.messages.find((m) => m.id === 'next')
  Object.assign(update, { state: 'received', attempt: 'run', receivedAt: 180 })
  await publish()
  await edge.waitFor({ state: 'detached' })
  assert.equal((await options())[5], 'Deferred · 0')
  assert.equal(await filter.inputValue(), 'Deferred')
  await button('Work').click()
  assert.equal(await filter.count(), 0)
  await button('Messages').click()
  assert.equal(await filter.inputValue(), 'All')
  assert.equal(await edge.count(), 2)
  assert.deepEqual(errors, [])
})

test('Blocked distinguishes the exact account wait, paused queues and delivery limits from later sends', async (t) => {
  const app = await chatProject(t, ({ p, ari, scout }) => {
    p.workers = [ari, scout]
    scout.accountId = 'work'
    const first = {
      id: 'head',
      from: ari.id,
      to: scout.id,
      at: 10,
      kind: 'message',
      state: 'sent',
      text: 'First',
    }
    p.messages = [{ ...first, id: 'later', at: 11, text: 'Later' }, first]
  })
  if (!app) return
  const { page, p, scout, errors } = app
  const { map, filter, edge, rows, options } = await messages(page)
  const work = { id: 'work', provider: 'codex', name: 'Studio', online: false, signedIn: true }
  const primary = { ...work, id: 'default', name: 'Home', online: true }
  const refresh = () =>
    page.evaluate((s) => window.publish(s), {
      projects: [p],
      online: true,
      signedIn: true,
      models: [],
      accounts: [primary, work],
    })
  await refresh()
  await filter.selectOption('Blocked')
  assert.equal((await options())[4], 'Blocked · 1')
  assert.match(await edge.getAttribute('aria-label'), /Account offline/)
  await edge.press('Enter')
  assert.match(await rows.innerText(), /First/)
  assert.equal(await map.locator('.mi-recovery').count(), 1)
  scout.queuePaused = true
  await refresh()
  await rows.filter({ hasText: 'Queue paused' }).first().waitFor()
  assert.equal(await rows.count(), 2)
  assert.equal(await map.locator('.mi-recovery').count(), 0)
  work.online = true
  scout.queuePaused = false
  p.paused = true
  p.messages[0].attempt = 'already-running'
  await refresh()
  await rows.filter({ hasText: 'Project paused' }).waitFor()
  assert.equal(await rows.count(), 1)
  p.paused = false
  p.usage = { waits: [{ kind: 'peer', worker: scout.id, message: 'head', reason: 'Peer limit reached' }] }
  await refresh()
  await rows.filter({ hasText: 'Peer limit reached' }).waitFor()
  p.activityStale = true
  await refresh()
  await map.getByText('Pending status unavailable').waitFor()
  assert.equal((await options())[1], 'Pending · —')
  assert.equal(await edge.count(), 0)
  p.activityStale = false
  delete p.usage
  p.messages.push({ ...p.messages[1] })
  p.messages[0].receivedAt = 123
  await refresh()
  await filter.selectOption('Pending')
  await rows.filter({ hasText: 'Retry pending' }).waitFor()
  assert.equal((await options())[1], 'Pending · 1')
  assert.deepEqual(errors, [])
})

test('restore a named layer and message filter only on the matching Map, without saving an inspected pair', async (t) => {
  const app = await chatProject(t, fixture)
  if (!app) return
  const { page, actions, errors } = app
  const { button, filter, edge, options } = await messages(page)
  const click = async (name) => page.getByRole('button', { name, exact: true }).click()
  const settings = async () => {
    await page.keyboard.press('ControlOrMeta+,')
    await click('Workspace')
  }
  async function save(name) {
    await settings()
    await page.getByLabel('Layout name', { exact: true }).fill(name)
    await click('Save layout')
    await click('Close settings')
  }
  async function quick() {
    await page.keyboard.press('ControlOrMeta+k')
    const input = page.getByRole('combobox', { name: 'Search workspace' })
    await input.fill('Queue watch')
    await page.getByRole('option', { name: /Queue watch.*Saved layout.*Blocked/ }).waitFor()
    await input.press('Enter')
  }
  await filter.selectOption('Blocked')
  await edge.first().click()
  await save('Queue watch')
  const [saved] = await page.evaluate(() => JSON.parse(localStorage.getItem('relay:workspace-layouts:v1')))
  assert.deepEqual(saved.map.view, { layer: 'Messages', filter: 'Blocked' })
  assert.ok(!JSON.stringify(saved).includes('Which checkout'))
  await button('Work').click()
  await quick()
  await filter.waitFor()
  assert.equal(await filter.inputValue(), 'Blocked')
  assert.equal(await edge.count(), 3)
  assert.equal(await button('Clear selection').count(), 0)
  await filter.selectOption('All')
  await button('Rules 1').click()
  await save('Connection setup')
  await click('Office')
  await quick()
  await filter.waitFor()
  assert.equal(await filter.inputValue(), 'Blocked')
  await settings()
  await click('Restore layout Connection setup')
  await button('New rule').waitFor()
  await page.getByLabel('Mission filter').selectOption('audit')
  await button('Messages').click()
  await filter.selectOption('Unanswered')
  await quick()
  await page.getByRole('combobox', { name: 'Search workspace' }).waitFor({ state: 'hidden' })
  assert.equal(await filter.inputValue(), 'Unanswered')
  assert.equal((await options())[0], 'All messages · 2')
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})
