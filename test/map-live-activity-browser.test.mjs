// Offline Chromium, simulated host activity. No command or provider is run.
import assert from 'node:assert/strict'
import test from 'node:test'
import { mapBoard } from './helpers/map-board.mjs'

function assign(p) {
  delete p.demo
  p.issues = []
  const names = ['Nova', 'Rio', 'Scout', 'Pip', 'Luna']
  p.workers = names.map((name, skin) => ({ name, id: name, skin, role: 'Developer', chat: [] }))
  p.tasks = [
    'Coordinate sign-in',
    'Build sign-in dialog',
    'Review sign-in flow',
    'Test keyboard access',
    'Check mobile screens',
  ].map((title, i) => ({
    id: 'task' + i,
    title,
    worker: names[i],
    status: i < 4 ? 'working' : 'queued',
    deps: [],
    at: Date.now(),
  }))
  p.messages = [
    {
      id: 'q',
      kind: 'question',
      from: 'Rio',
      to: 'Scout',
      task: 'task1',
      at: Date.now(),
      state: 'received',
      text: 'Can we keep both sign-in options?',
    },
  ]
  p.missions = [
    { id: 'audit', goal: 'Audit', at: 1, steps: p.tasks.slice(0, 3).map((t) => ({ task: t.id })) },
  ]
  p.events = [
    {
      worker: 'Rio',
      kind: 'command',
      text: 'Running command',
      detail: 'private argument',
      at: Date.now() - 2000,
    },
  ]
  const op = (kind, count = 1) => ({ kind, count, since: Date.now() - 20000, detail: 'private operation' })
  p.workers[0].lead = true
  p.workers[0].run = { turn: 'a', task: 'task0', activity: [op('message'), op('lookup', 2)] }
  p.workers[1].run = {
    turn: 'b',
    task: 'task1',
    activity: [op('file', 2), op('command'), op('secret'), op('web', -2)],
  }
  p.workers[2].run = { turn: 'c', task: 'task2', activity: [op('search')] }
  p.workers[3].run = { turn: 'd', task: 'task3', activity: [op('command')] }
}

test('Live headings track only reported open operations and preserve the assignment, context and return focus', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, button, project: p, show, errors } = app
  assign(p)
  await show()
  const cards = page.locator('.map-card-live')
  const rio = button('Activity for Rio')
  const dialog = page.getByRole('dialog', { name: 'Agent activity' })
  assert.equal(await cards.count(), 0)
  await button('Customize map').click()
  await button('Live').click()
  await button('Done').click()
  assert.equal(await cards.count(), 4)
  assert.match(await rio.innerText(), /2 file changes.*\+1.*Build sign-in dialog/s)
  assert.match(await rio.getAttribute('aria-description'), /2 file changes, 1 command/)
  assert.match(await button('Activity for Nova').innerText(), /1 message action.*\+2/s)
  assert.equal(await button('Activity for Luna').count(), 0)
  await rio.press('Enter')
  await dialog.waitFor()
  assert.match(await dialog.innerText(), /Open now · 3/)
  assert.match(await dialog.innerText(), /Command started/)
  assert.doesNotMatch(await dialog.innerText(), /private|secret/)
  p.workers[1].run.stop = { task: 'task1' }
  await show()
  assert.match(await dialog.innerText(), /Stop requested/)
  assert.equal(await dialog.getByRole('list', { name: 'Open operations' }).count(), 0)
  await page.keyboard.press('Escape')
  await rio.and(page.locator(':focus')).waitFor()
  assert.match(await rio.innerText(), /Stop requested/)
  assert.doesNotMatch(await rio.innerText(), /file changes/)
  await rio.click()
  delete p.workers[1].run
  p.tasks[1].status = 'completed'
  await show()
  assert.match(await dialog.innerText(), /No active turn reported/)
  await button('Close agent activity').click()
  await button('Focus Rio').and(page.locator(':focus')).waitFor()
  assert.equal(await rio.count(), 0)
  await button('Activity for Nova').click()
  await dialog.getByRole('combobox').selectOption('Pip')
  await button('Open thread activity').click()
  assert.deepEqual(await page.evaluate(() => window.opened.splice(0)), [
    { kind: 'thread', id: 'Pip', tab: 'activity' },
  ])
  await button('Replay messages').click()
  assert.equal(await cards.count(), 0)
  await button('Close replay').click()
  await button('Connect').click()
  assert.equal(await cards.count(), 0)
  await page.keyboard.press('Escape')
  await button('Files').click()
  assert.equal(await cards.count(), 3)
  assert.deepEqual(errors, [])
})

test('Live cards respect mission, per-agent overrides, stale records and compact phone sizes', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, button, project: p, show, errors } = app
  assign(p)
  const refresh = () => show(p, 'audit')
  await refresh()
  await page.setViewportSize({ width: 320, height: 670 })
  await button('Customize map').click()
  await button('Live').click()
  await page.getByText('Compact cards', { exact: true }).click()
  await button('Customize individual cards').click()
  const settings = page.getByRole('dialog', { name: 'Individual cards' })
  await settings.getByRole('combobox', { name: 'Agent card' }).selectOption('Nova')
  await settings.locator('select').nth(1).selectOption('task')
  await page.keyboard.press('Escape')
  await button('Done').click()
  assert.equal(await button('Activity for Nova').count(), 0)
  const rio = button('Activity for Rio')
  await rio.tap()
  const dialog = page.getByRole('dialog', { name: 'Agent activity' })
  await dialog.waitFor()
  assert.equal(await dialog.getByRole('option').count(), 3)
  assert.equal(await dialog.getByRole('option', { name: /Luna/ }).count(), 0)
  p.activityStale = true
  await refresh()
  assert.match(await dialog.innerText(), /reconnecting/)
  assert.doesNotMatch(await dialog.innerText(), /2 file changes/)
  await button('Close agent activity').tap()
  assert.equal(await page.locator('.map-card-live').count(), 0)
  p.activityStale = false
  p.workers.push({ ...p.workers[1], archived: true })
  await refresh()
  assert.equal(await rio.count(), 0)
  assert.equal(await button('Activity for Scout').count(), 1)
  assert.deepEqual(await page.evaluate(() => window.opened), [])
  assert.deepEqual(errors, [])
})
