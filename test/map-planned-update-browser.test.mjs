import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'
import { mapBoard } from './helpers/map-board.mjs'

// Synthetic assignments and receipts, including a plan awaiting human review.
// No coordinator action or provider call is needed.
function configure({ p, ari, scout }) {
  p.workers = [ari, scout]
  const at = Date.now() - 10000
  p.tasks = [
    {
      id: 'build',
      worker: ari.id,
      title: 'Check the accessibility tree',
      deps: [],
      review: true,
      status: 'blocked',
      at,
      result: 'Private report not yet approved',
      completionUpdate: {
        mode: 'once',
        id: 'one',
        from: ari.id,
        to: scout.id,
        fromAccount: 'default',
        toAccount: 'default',
        includeResult: true,
        defer: true,
        note: 'Private note for the recipient',
      },
    },
  ]
  p.issues = [{ id: 'hold', kind: 'review', worker: ari.id, task: 'build', title: 'Check result', at }]
}

test('a planned update has a readable, keyboard-accessible route to its task, never a receipt', async (t) => {
  const app = await chatProject(t, configure)
  if (!app) return
  const { page, p, publish, actions, errors } = app
  const map = page.locator('.team-map')
  const button = (name) => map.getByRole('button', { name, exact: true })
  const badge = map.locator('.team-map-link[data-kind=planned]')
  const row = map.locator('.mi-row[data-kind=planned]')
  const [task] = p.tasks
  const timing = 'One-time update · After approval · Next assignment'
  await badge.waitFor()
  assert.equal(await badge.getAttribute('aria-label'), 'Planned · Ari → Scout Park · ' + timing)
  assert.match(await row.innerText(), /Check the accessibility tree/)
  assert.equal(await badge.getAttribute('data-receipt'), null)
  assert.equal(await badge.getAttribute('data-rule'), null)
  assert.equal(await row.getAttribute('data-receipt'), null)
  assert.equal(await button('Replay messages').count(), 0)
  assert.equal(await map.locator('.office-traffic').count(), 0)
  assert.doesNotMatch(await map.innerText(), /Private|Completion rule/)
  for (const layer of ['Messages', 'Rules', 'Files']) {
    await button(layer).click()
    assert.equal(await badge.count(), 0)
    assert.equal(await row.count(), 0)
  }
  await button('Work').click()
  await page.setViewportSize({ width: 320, height: 568 })
  await page.evaluate(async () => {
    document.documentElement.dataset.theme = 'dark'
    await document.fonts.ready
  })
  await badge.focus()
  assert.equal(await badge.innerText(), 'One-time update')
  assert.ok(await badge.locator('span').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  const rect = await badge.boundingBox()
  assert.ok(rect.x >= 0 && rect.x + rect.width <= 320 && rect.height >= 24)
  await badge.click()
  await row.waitFor()
  const assignment = await row.boundingBox()
  assert.ok(assignment.y + assignment.height <= 569)
  await button('Clear selection').click()
  await badge.press('Enter')
  await row.and(page.locator(':focus')).waitFor()
  assert.ok((await row.innerText()).includes(timing))
  assert.equal(await button('View conversation').count(), 0)
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Task details' })
  await dialog.getByText(task.title, { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })

  // Completing the task removes its plan even before any receipt arrives.
  task.status = 'completed'
  p.issues = []
  await publish()
  await badge.waitFor({ state: 'hidden' })
  await button('All').click()
  assert.equal(await map.locator('.team-map-link').count(), 0)
  p.messages = [
    {
      id: 'sent',
      at: Date.now(),
      kind: 'message',
      from: 'a',
      to: 's',
      state: 'sent',
      task: task.id,
      completionRule: 'one',
      oneTime: true,
      fromAccount: 'default',
      toAccount: 'default',
      text: 'The approved result',
    },
  ]
  await publish()
  await map.locator('.team-map-link[data-kind=message]').waitFor()
  assert.equal(await badge.count(), 0)
  await button('Replay messages').click()
  assert.equal(await map.getByLabel('Message number').getAttribute('aria-valuetext'), '1 of 1')
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('mixed pairs keep true direction, mission membership and unique account-bound task links', async (t) => {
  const board = await mapBoard(t)
  if (!board) return
  const { page, project: p, button, show, errors } = board
  const [ari, scout, peer] = p.workers
  configure({ p, ari, scout })
  Object.assign(p, { demo: false, messages: [], events: [], issues: [], missions: [] })
  const [task] = p.tasks
  const choice = task.completionUpdate
  Object.assign(task, { review: false, status: 'queued' })
  Object.assign(choice, { defer: false, toAccount: 'studio' })
  scout.accountId = 'studio'
  const badge = page.locator('.team-map-link')
  const path = page.locator('.team-map-lines g path[marker-end]')
  const plan = page.locator('.mi-row[data-kind=planned]')
  const checkDirection = async (kind) => {
    assert.equal(await badge.count(), 1)
    assert.equal(await path.getAttribute('marker-start'), null)
    assert.ok((await path.getAttribute('marker-end')).endsWith(kind + ')'))
  }
  await show()
  await checkDirection('planned')
  assert.match(await plan.innerText(), /One-time update · On completion · As soon as possible/)

  const reverse = { from: scout.id, to: ari.id, fromAccount: 'studio', toAccount: 'default' }
  p.completionRules = [{ ...reverse, id: 'rule', note: 'Routine update', defer: true, includeResult: false }]
  await show()
  await checkDirection('ready')
  assert.ok((await badge.getAttribute('aria-label')).includes('One-time update'))
  p.messages = [
    { ...reverse, id: 'note', at: Date.now(), kind: 'message', state: 'received', text: 'Real message' },
  ]
  await show()
  await checkDirection('message')
  await badge.click()
  assert.equal(await page.locator('.mi-row').count(), 3)
  await plan.click()
  assert.deepEqual(await page.evaluate(() => window.opened), [{ kind: 'task', id: task.id }])
  await button('View conversation').click()
  const history = page.getByRole('region', { name: 'Conversation history' })
  assert.equal(await history.locator('.pair-entry').count(), 1)
  assert.doesNotMatch(await history.innerText(), /One-time|Routine update/)
  await button('Back to links').click()
  await button('Work').click()
  const review = {
    id: 'review',
    worker: scout.id,
    title: 'Review release',
    status: 'queued',
    at: task.at,
    deps: [],
  }
  p.tasks.push(review)
  task.deps = [review.id]
  await show()
  await checkDirection('dependency')
  task.deps = []
  review.completionUpdate = { ...choice, ...reverse, id: 'second' }
  await show()
  assert.ok((await path.getAttribute('marker-start')).endsWith('planned)'))
  assert.ok((await path.getAttribute('marker-end')).endsWith('planned)'))
  delete review.completionUpdate

  // Neither an outside task nor an outside recipient may expand a mission.
  const steps = p.tasks.map((task, i) => ({ id: String(i), task: task.id }))
  p.workers.push(peer)
  p.missions = [{ id: 'run', goal: 'Ship', at: task.at, steps }]
  p.messages = []
  await show(p, 'run')
  await checkDirection('planned')
  assert.equal(await page.locator('.map-card').count(), 2)
  choice.to = peer.id
  choice.toAccount = 'default'
  await show(p, 'run')
  assert.equal(await badge.count(), 0)
  assert.equal(await page.locator('.map-card').count(), 2)
  choice.to = scout.id
  choice.toAccount = 'studio'
  p.missions[0].steps = [steps[1]]
  await show(p, 'run')
  assert.equal(await badge.count(), 0)
  assert.equal(await page.locator('.map-card').count(), 1)
  await show()
  await checkDirection('planned')

  for (const damage of [
    (p) => (p.activityStale = true),
    (p) => (p.storageHold = { id: 'hold', since: 1 }),
    (p) => (p.tasks[0].status = 'cancelled'),
    (p) => (p.tasks[0].worker = peer.id),
    (p) => (p.tasks[0].completionUpdate.mode = 'off'),
    (p) => (p.tasks[0].completionUpdate.fromAccount = 'other'),
    (p) => (p.workers[1].accountId = 'changed'),
    (p) => (p.workers[1].threadAccountMismatch = true),
    (p) => (p.workers[1].archived = true),
    (p) => (p.workers[1].provider = 'claude'),
    (p) => p.workers.splice(1, 1),
    (p) => p.workers.push(p.workers[1]),
    (p) => p.tasks.push(p.tasks[0]),
  ]) {
    const changed = structuredClone(p)
    damage(changed)
    await show(changed)
    assert.equal(await badge.count(), 0, String(damage))
    assert.equal(await plan.count(), 0, String(damage))
  }
  assert.deepEqual(errors, [])
})
