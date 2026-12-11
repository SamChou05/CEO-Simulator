// Offline Chromium. Generated projects and message receipts, no agent calls.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

async function setup(t, extra) {
  const app = await chatProject(t, ({ p, ari, scout, first }) => {
    p.workers = [ari, scout, first]
    const rule = { from: ari.id, to: scout.id, fromAccount: 'default', toAccount: 'default' }
    const task = {
      id: 'build',
      title: 'Build checkout',
      at: 1,
      worker: ari.id,
      status: 'completed',
      deps: [],
    }
    p.tasks = [
      task,
      {
        ...task,
        id: 'polish',
        title: 'Polish checkout',
        completionUpdate: {
          ...rule,
          id: 'choice',
          mode: 'once',
          note: 'Ready',
          includeResult: false,
          defer: false,
        },
      },
    ]
    p.missions = [{ id: 'review', at: 1, goal: 'Review', steps: [{ id: 'stage', task: 'build' }] }]
    let at = 10
    const send = (id, data) => ({
      id: id.replaceAll(' ', '-'),
      text: id,
      state: 'acted',
      kind: 'message',
      from: ari.id,
      to: scout.id,
      at: ++at,
      ...data,
    })
    p.messages = [
      send('Publish now?', { kind: 'question', task: 'build', result: 'Use staging' }),
      send('Use staging', {
        kind: 'handoff',
        from: scout.id,
        to: ari.id,
        replyTo: 'Publish-now?',
        resume: 'build',
        state: 'sent',
      }),
      send('Check navigation', { kind: 'handoff', to: first.id, defer: true, state: 'sent' }),
      send('Check sizes?', { kind: 'question', to: first.id, state: 'received', createdByUser: true }),
      send('Earlier rule', { ...rule, task: 'build', completionRule: 'previous' }),
      send('Extra review', {
        ...rule,
        to: first.id,
        task: 'build',
        completionRule: 'review',
        defer: true,
        state: 'sent',
      }),
      send('Share once', { ...rule, task: 'polish', completionRule: 'choice', oneTime: true }),
      send('Ordinary message', { task: 'build' }),
    ]
    extra?.({ p, ari, scout, first, send, rule })
  })
  if (!app) return
  const { page, actions, errors } = app
  t.after(() => {
    assert.deepEqual(errors, [])
    assert.deepEqual(actions, [])
  })
  const map = page.locator('.team-map')
  const button = (name) => map.getByRole('button', { name, exact: true })
  await button('Messages').click()
  const filter = map.getByRole('combobox', { name: 'Filter messages' })
  const options = () => filter.locator('optgroup option').allTextContents()
  const edge = map.locator('.team-map-link')
  const rows = map.locator('.mi-row')
  return { ...app, map, filter, options, button, edge, rows }
}

const totals = [
  'Questions · 2',
  'Replies · 1',
  'Handoffs · 2',
  'Automatic task updates · 3',
  'Standing rule updates · 2',
  'One-time updates · 1',
]

test('Map types count exact receipts by pair, agent and mission, including a handoff that replies', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, filter, options, edge, rows, button } = app
  assert.deepEqual(await options(), totals)
  await filter.press('q')
  assert.equal(await filter.inputValue(), 'Questions')
  assert.equal(await edge.count(), 2)
  await button('Focus Scout Park').press('Enter')
  assert.deepEqual(await options(), [
    'Questions · 1',
    'Replies · 1',
    'Handoffs · 1',
    'Automatic task updates · 2',
    'Standing rule updates · 1',
    'One-time updates · 1',
  ])
  await button('Clear selection').click()
  await filter.selectOption('Replies')
  await edge.press('Enter')
  assert.equal(await rows.count(), 1)
  assert.match(await rows.innerText(), /Scout Park → Ari[\s\S]*Handoff · Reply[\s\S]*Use staging/)
  await filter.selectOption('Automatic')
  assert.equal(await rows.count(), 2)
  assert.doesNotMatch((await rows.allInnerTexts()).join(' '), /Use staging|Ordinary message/)
  await button('Clear selection').click()
  await filter.selectOption('Handoffs')
  assert.equal(await edge.count(), 2)
  await page.getByLabel('Mission filter').selectOption('review')
  await button('Messages').click()
  assert.equal(await filter.inputValue(), 'All')
  assert.deepEqual(await options(), [
    'Questions · 1',
    'Replies · 1',
    'Handoffs · 1',
    'Automatic task updates · 2',
    'Standing rule updates · 2',
    'One-time updates · 0',
  ])
  await filter.selectOption('OneTime')
  assert.equal(await edge.count(), 0)
  await filter.selectOption('Replies')
  assert.match(await rows.innerText(), /Use staging/)
})

test('Automatic updates use the selected history in replay and a named layout, never planned updates or damaged records', async (t) => {
  const app = await setup(t, ({ p, send, rule, first }) => {
    p.tasks.push({ ...p.tasks[1], id: 'future', status: 'queued' })
    const auto = { ...rule, task: 'build', completionRule: 'removed' }
    p.messages.push(
      send('Invalid time', { ...auto, at: -1 }),
      send('Wrong recipient', {
        ...auto,
        task: 'polish',
        completionRule: 'choice',
        oneTime: true,
        to: first.id,
      }),
      send('No source', { ...auto, task: 'future' }),
      send('Lost choice', { ...auto, task: 'polish' }),
      send('Missing account', { ...auto, fromAccount: undefined }),
      send('Personal', { ...auto, createdByUser: true }),
      send('Bad question', { ...auto, kind: 'question' }),
      send('Withdrawn', { ...auto, withdrawnAt: 35 }),
      send('Misaddressed', { replyTo: 'Check-sizes?', kind: 'handoff' }),
      send('Dangling', { replyTo: 'missing' }),
      send('Duplicate', { kind: 'question' }),
      send('Duplicate', { kind: 'handoff' }),
      send('Private', { kind: 'question', from: undefined }),
      send('Dismissed', { kind: 'handoff', dismissed: true }),
    )
  })
  if (!app) return
  const { page, map, filter, options, button, edge, rows, p, publish } = app
  assert.deepEqual(await options(), totals)
  await filter.selectOption('Automatic')
  await button('Replay messages').click()
  const replay = map.getByRole('group', { name: 'Message replay' })
  assert.equal(await replay.getByRole('slider').getAttribute('max'), '3')
  assert.match(await replay.innerText(), /Earlier rule/)
  await button('Next message').click()
  assert.match(await replay.innerText(), /Extra review/)
  await button('Next message').click()
  assert.match(await replay.innerText(), /Share once/)
  await button('Close replay').click()
  assert.equal(await filter.inputValue(), 'Automatic')
  await filter.selectOption('OneTime')
  assert.match(await rows.innerText(), /Share once/)
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  await page.keyboard.press('ControlOrMeta+,')
  await click('Workspace')
  await page.getByLabel('Layout name', { exact: true }).fill('Review once')
  await click('Save layout')
  await click('Close settings')
  const [saved] = await page.evaluate(() => JSON.parse(localStorage.getItem('relay:workspace-layouts:v1')))
  assert.deepEqual(saved.map.view, { layer: 'Messages', filter: 'OneTime' })
  assert.ok(!JSON.stringify(saved).includes('Share once'))
  await filter.selectOption('Standing')
  assert.equal(await edge.count(), 2)
  await page.keyboard.press('ControlOrMeta+k')
  const input = page.getByRole('combobox', { name: 'Search workspace' })
  await input.fill('Review once')
  await page.getByRole('option', { name: /Review once.*Saved layout.*One-time updates/ }).waitFor()
  await input.press('Enter')
  await rows.filter({ hasText: 'Share once' }).waitFor()
  assert.equal(await filter.inputValue(), 'OneTime')
  p.activityStale = true
  await publish()
  await map.getByText('Message types unavailable until the Map refreshes.').waitFor()
  assert.equal(await edge.count(), 0)
  assert.equal(await filter.locator('optgroup option:disabled').count(), 6)
  await filter.selectOption('All')
})

test('Kind filters stay keyboard accessible on a short window and a 320 px phone', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, map, button, filter } = app
  // A custom layout adds Reset alongside the filter on the same row.
  await button('Move Ari').press('ArrowLeft')
  await button('Reset layout').waitFor()
  for (const [width, height] of [
    [688, 350],
    [390, 844],
    [320, 568],
  ]) {
    await page.setViewportSize({ width, height })
    for (const name of ['Automatic', 'Questions', 'OneTime', 'Standing', 'Replies', 'Handoffs']) {
      await filter.selectOption(name)
      const fits = await map.locator('.map-edit-bar').evaluate((el) => {
        const title = el.querySelector('.map-message-filter span')
        return (
          el.scrollWidth <= el.clientWidth &&
          el.clientHeight < 48 &&
          title.clientWidth > 0 &&
          title.scrollWidth <= title.clientWidth
        )
      })
      assert.ok(fits, name + ' at ' + width)
    }
  }
  await filter.selectOption('All')
  assert.equal(await filter.inputValue(), 'All')
  await filter.press('q')
  assert.equal(await filter.inputValue(), 'Questions')
  await filter.press('Escape')
  assert.ok(await filter.evaluate((el) => document.activeElement === el))
  assert.equal(await button('Messages').getAttribute('aria-pressed'), 'true')
})
