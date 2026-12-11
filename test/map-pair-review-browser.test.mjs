import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'
import { mapBoard } from './helpers/map-board.mjs'

// The reviewer acted on the builder's automatic message. Its green receipt
// stays accurate while the separate result is waiting for a person.
function configure({ p, ari: rio, scout, first }) {
  const at = Date.now() - 120000
  rio.name = 'Rio'
  scout.name = 'Scout'
  first.name = 'Luna'
  first.lead = true
  p.workers = [first, rio, scout]
  p.completionRules = [
    {
      id: 'notice',
      from: rio.id,
      to: scout.id,
      fromAccount: 'default',
      toAccount: 'default',
      defer: true,
      includeResult: false,
      note: 'Check the change for regressions.',
    },
  ]
  const build = {
    id: 'build',
    worker: rio.id,
    mission: 'run',
    step: 'a',
    title: 'Implement the goal',
    status: 'completed',
    deps: [],
    result: 'Keyboard focus fixed.',
    at,
  }
  const review = {
    id: 'review',
    worker: scout.id,
    mission: 'run',
    step: 'b',
    title: 'Review the result',
    status: 'blocked',
    deps: ['build'],
    review: true,
    result: 'Review completed. Check the failing cases before release.',
    at,
  }
  p.tasks = [build, review]
  p.missions = [
    {
      id: 'run',
      goal: 'Make the sign-in dialog work with a keyboard.',
      at,
      steps: [
        { id: 'a', task: 'build' },
        { id: 'b', task: 'review' },
      ],
    },
  ]
  p.issues = [
    {
      id: 'approval',
      kind: 'review',
      worker: scout.id,
      task: review.id,
      title: 'Review “Review the result”',
      result: review.result,
      at: at + 8000,
    },
  ]
  p.messages = [
    {
      id: 'acted',
      kind: 'message',
      text: 'Completed “Implement the goal” Check the change for regressions.',
      from: rio.id,
      to: scout.id,
      at: at + 2000,
      state: 'acted',
      task: build.id,
      receivedAt: at + 3000,
      actedAt: at + 5000,
      result: '3 cases need investigation.',
      completionRule: 'notice',
      defer: true,
    },
  ]
}

const focused = (control) => control.evaluate((el) => document.activeElement === el)
const reachable = (control) =>
  control.evaluate((el) => {
    const { x, y, width, height } = el.getBoundingClientRect()
    return (
      width >= 24 && height >= 24 && el.contains(document.elementFromPoint(x + width / 2, y + height / 2))
    )
  })
const settle = (page) =>
  page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))

test('A pending review leads into the existing result UI from either pair view, including on a short phone', async (t) => {
  const app = await chatProject(t, configure)
  if (!app) return
  const { page, p, actions, errors, publish } = app
  const map = page.locator('.team-map')
  const button = (name) => map.getByRole('button', { name, exact: true })
  const review = button('Review result')
  const edge = map.locator('.team-map-link')
  const build = button('Build and review')
  const dialog = page.getByRole('dialog')
  const close = async () => {
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
  }
  const inspect = async () => {
    await dialog.getByRole('group', { name: 'Result evidence and feedback' }).waitFor()
    await dialog.getByRole('button', { name: 'Accept result' }).waitFor()
    assert.match(await dialog.innerText(), /Scout.*Review completed\. Check the failing cases/s)
    await close()
    assert.ok(await focused(review))
  }
  await edge.press('Enter')
  assert.ok(await focused(review))
  assert.match(
    await review.getAttribute('aria-description'),
    /Needs your review.*Scout.*Review the result.*Make the sign-in dialog/,
  )
  assert.ok((await review.boundingBox()).y < (await build.boundingBox()).y)
  await review.press('Enter')
  await inspect()
  await build.click()
  await dialog.locator('[name=goal]').fill('Save my next pair draft')
  await close()
  await button('Clear selection').click()
  await page.setViewportSize({ width: 320, height: 568 })
  await settle(page)
  await edge.click()
  assert.ok(await reachable(review))
  assert.ok(await reachable(button('View conversation')))
  await button('View conversation').click()
  assert.match(await map.locator('.pair-entry').innerText(), /Automatic update.*Acted on/)
  assert.ok(await reachable(review))
  assert.ok(await reachable(button('Jump to latest')))
  await review.click()
  await inspect()
  await button('Find in conversation').click()
  const query = map.getByRole('searchbox')
  await query.fill('regressions')
  assert.ok(await reachable(review))
  p.issues[0].closed = 'Accept result'
  p.tasks[1].status = 'completed'
  await publish()
  await review.waitFor({ state: 'hidden' })
  assert.equal(await query.inputValue(), 'regressions')
  assert.ok(await focused(query))
  await query.press('Escape')
  await button('Back to links').click()
  await build.click()
  assert.equal(await dialog.locator('[name=goal]').inputValue(), 'Save my next pair draft')
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('Pair reviews follow the exact mission and dependency through reversals, stale data and duplicate IDs', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, project: p, button, show, errors } = app
  const [ari, scout, first] = p.workers
  p.demo = false
  configure({ p, ari, scout, first })
  first.name = ari.name
  p.messages.unshift({
    ...p.messages[0],
    id: 'reversed',
    from: scout.id,
    to: ari.id,
    task: 'review',
    completionRule: undefined,
    at: Date.now(),
    actedAt: Date.now(),
  })
  const edge = page.locator('.team-map-link')
  const review = button('Review result')
  const opened = () => page.evaluate(() => window.opened.splice(0))
  await show(p, 'run')
  await button('Messages').click()
  await edge.click()
  await review.click()
  assert.deepEqual(await opened(), [{ kind: 'issue', id: 'approval' }])
  const unrelated = structuredClone(p)
  unrelated.tasks[1].deps = []
  await show(unrelated, 'run')
  assert.equal(await review.count(), 0)
  await show(p)
  await button('Messages').click()
  await edge.click()
  for (const change of [
    (x) => x.tasks.push({ ...x.tasks[0] }),
    (x) => x.tasks.push({ ...x.tasks[1] }),
    (x) => (x.tasks[0].worker = first.id),
    (x) => (x.tasks[0].status = 'cancelled'),
    (x) => (x.tasks[1].step = 'a'),
    (x) => (x.tasks[1].mission = 'other'),
    (x) => (x.tasks[1].result = 'Unrelated result'),
    (x) => (x.issues[0].worker = ari.id),
    (x) => (x.issues[0].task = 'build'),
    (x) => x.issues.push({ ...x.issues[0], closed: 'Done' }),
    (x) => x.issues.push({ ...x.issues[0], id: 'duplicate' }),
    (x) => x.missions.push({ ...x.missions[0] }),
    (x) => x.missions.push({ ...x.missions[0], id: 'competing' }),
    (x) => (x.storageHold = true),
    (x) => (x.activityStale = true),
  ]) {
    const invalid = structuredClone(p)
    change(invalid)
    await show(invalid)
    assert.equal(await review.count(), 0, String(change))
    await show(p)
    assert.equal(await review.count(), 1, String(change))
  }
  p.missions.push({
    ...p.missions[0],
    id: 'prior',
    steps: [
      { id: 'a', task: 'prior-a' },
      { id: 'b', task: 'prior-b' },
    ],
  })
  p.tasks.push(
    { ...p.tasks[0], id: 'prior-a', mission: 'prior' },
    { ...p.tasks[1], id: 'prior-b', mission: 'prior', deps: ['prior-a'] },
  )
  p.messages.push({ ...p.messages[1], id: 'prior-notice', task: 'prior-a' })
  await show(p, 'prior')
  await button('Messages').click()
  await edge.click()
  assert.equal(await review.count(), 0)
  p.issues.push({ ...p.issues[0], id: 'prior-approval', task: 'prior-b' })
  await show(p, 'prior')
  await button('View conversation').click()
  await review.click()
  assert.deepEqual(await opened(), [{ kind: 'issue', id: 'prior-approval' }])
  await show(p)
  assert.equal(await review.count(), 2)
  await button('View conversation').click()
  await button('2 reviews').click()
  assert.ok(await focused(review.first()))
  await review.last().click()
  assert.deepEqual(await opened(), [{ kind: 'issue', id: 'prior-approval' }])
  assert.deepEqual(errors, [])
})
