import assert from 'node:assert/strict'
import test from 'node:test'
import { mapBoard } from './helpers/map-board.mjs'

function denseMap(p) {
  p.workers = Array.from({ length: 40 }, (_, i) => ({
    id: 'agent-' + i,
    name: 'Agent ' + i,
    role: 'Reviewer',
    chat: [],
    skin: i % 8,
  }))
  p.issues = []
  p.events = []
  p.tasks = [
    { id: 'source', worker: 'agent-0', title: 'Prepare data', at: 1, status: 'working', deps: [] },
    { id: 'blocked', worker: 'agent-8', title: 'Check output', at: 2, status: 'waiting', deps: ['source'] },
    {
      id: 'delegated',
      worker: 'agent-9',
      title: 'Check labels',
      at: 3,
      status: 'working',
      deps: [],
      parent: 'source',
    },
  ]
  p.completionRules = ['default', 'previous'].map((fromAccount, i) => ({
    id: 'rule-' + i,
    from: 'agent-0',
    to: 'agent-' + (10 + i),
    fromAccount,
    toAccount: 'default',
    defer: true,
  }))
  const message = (from, to) => ({
    id: from + '-' + to,
    from: 'agent-' + from,
    to: 'agent-' + to,
    text: 'Report ' + from + ' to ' + to,
    at: 10 + from,
    kind: 'message',
    state: 'received',
  })
  p.messages = p.workers.flatMap((_, i) => [message(i, (i + 1) % 40), message(i, (i + 2) % 40)])
  p.messages.push(
    { ...message(1, 0), kind: 'question' },
    { ...message(4, 3), state: 'sent', failed: true },
    { ...message(7, 6), kind: 'handoff', state: 'sent', defer: true },
  )
}

test('Priority draws just five of 84 routes for 40 agents and keeps hidden receipts reachable', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, button, project, show, load, errors } = app
  denseMap(project)
  await show()
  const lines = page.locator('.team-map-hit')
  const rows = page.locator('.mi-list .mi-row')
  const customize = button('Customize map')
  const focus = page.getByRole('switch', { name: 'Focus connections' })
  assert.equal(await lines.count(), 84)
  await customize.press('Enter')
  assert.equal(await button('All lines').getAttribute('aria-pressed'), 'true')
  await button('Priority').press('Space')
  assert.equal(await page.locator('.map-line-options output').innerText(), '5 of 84 lines')
  await button('Done').click()
  assert.equal(await lines.count(), 5)
  assert.equal(await rows.count(), 84)
  assert.equal(await page.locator('.team-map-node').count(), 40)
  assert.equal(await page.locator('.team-map-lines [marker-start]').count(), 0)
  assert.equal(await page.locator('.team-map-link[data-kind=dependency]').count(), 1)
  assert.equal(await page.locator('.team-map-link[data-rule=review]').count(), 1)
  assert.deepEqual(
    await page
      .locator('.team-map-link[data-pending]')
      .evaluateAll((nodes) => nodes.map((node) => node.dataset.pending).sort()),
    ['Blocked', 'Deferred', 'Unanswered'],
  )
  await load()
  assert.equal(await lines.count(), 5)
  await button('Find agent').click()
  const query = page.getByRole('searchbox', { name: 'Search agents' })
  await query.fill('Agent 29')
  await query.press('Enter')
  assert.equal(await lines.count(), 4)
  assert.equal(await rows.count(), 4)
  await customize.click()
  await focus.uncheck()
  await button('Done').click()
  assert.equal(await lines.count(), 9)
  await rows.filter({ hasText: 'Report 29 to 30' }).press('Enter')
  assert.equal(await lines.count(), 6)
  assert.equal(await page.locator('.team-map-lines g[data-direct=true]').count(), 1)
  assert.equal(await rows.count(), 1)
  assert.match(await rows.innerText(), /Report 29 to 30/)
  await button('Replay messages').click()
  assert.equal(await lines.count(), 1)
  await button('Close replay').click()
  await button('Clear selection').click()
  await button('Messages').click()
  assert.equal(await lines.count(), 3)
  assert.equal(await rows.count(), 80)
  await button('Connection matrix').click()
  const matrix = page.getByRole('dialog', { name: 'Connection matrix' })
  await matrix.getByRole('button', { name: 'Agent 0 → Agent 2 · 1 message', exact: true }).waitFor()
  await page.keyboard.press('Escape')
  const filter = page.getByRole('combobox', { name: 'Filter messages' })
  await filter.selectOption('Pending')
  assert.equal(await lines.count(), 3)
  assert.equal(await rows.count(), 3)
  await filter.selectOption('All')
  project.messages = project.messages.slice(0, 80)
  await show()
  assert.equal(await lines.count(), 0)
  assert.equal(await rows.count(), 80)
  await customize.click()
  await button('Reset style').click()
  assert.ok(await focus.isChecked())
  await button('Done').click()
  assert.equal(await lines.count(), 80)
  assert.deepEqual(await page.evaluate(() => window.opened), [])
  assert.deepEqual(errors, [])
})

test('Old map styles keep their focus and colors, and Priority fits on a narrow screen', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, button, load, errors } = app
  await page.setViewportSize({ width: 320, height: 568 })
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'dark'
    localStorage.setItem(
      'relay:map-appearance:v1',
      JSON.stringify({
        focusConnections: false,
        heading: 'role',
        grid: 'plain',
        tone: 'mint',
        avatars: true,
        model: true,
        account: true,
        checkout: true,
      }),
    )
  })
  await load()
  await button('Customize map').tap()
  assert.equal(await button('Mint canvas').getAttribute('aria-pressed'), 'true')
  assert.equal(await button('All lines').getAttribute('aria-pressed'), 'true')
  assert.equal(await page.getByRole('switch', { name: 'Focus connections' }).isChecked(), false)
  await button('Priority').tap()
  assert.equal(await button('Priority').getAttribute('aria-pressed'), 'true')
  assert.ok(await page.locator('.map-look-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await page.keyboard.press('Escape')
  await button('Customize map').and(page.locator(':focus')).waitFor()
  assert.match(await button('Customize map').getAttribute('aria-description'), /Priority lines/)
  assert.deepEqual(errors, [])
})
