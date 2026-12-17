import assert from 'node:assert/strict'
import test from 'node:test'
import { mapBoard } from './helpers/map-board.mjs'

function release(p) {
  const task = (worker, title, deps, status = 'waiting') => ({
    id: worker.toLowerCase(),
    worker,
    title,
    status,
    deps,
    at: 1,
  })
  return {
    ...p,
    tasks: [
      task('Pip', 'Ship sign-in', ['nova', 'fern']),
      task('Nova', 'Build form', ['bolt']),
      task('Bolt', 'Generate client', [], 'blocked'),
      task('Fern', 'Publish schema', []),
      task('Atlas', 'Lead release', [], 'working'),
    ],
    issues: [{ id: 'permit', kind: 'permission', title: 'Read schema?', worker: 'Bolt', task: 'bolt' }],
    messages: [
      {
        id: 'ask',
        task: 'fern',
        from: 'Fern',
        to: 'Atlas',
        kind: 'question',
        text: 'Which version?',
        state: 'received',
        at: 3,
      },
      {
        id: 'note',
        from: 'Nova',
        to: 'Atlas',
        kind: 'message',
        text: 'Nearby chat',
        state: 'received',
        at: 4,
      },
    ],
    missions: [{ id: 'release', goal: 'Ship', at: 1, steps: [{ id: 'one', task: 'pip' }] }],
  }
}

test('Map follows visible task branches to the actual decision or question and updates on refresh', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, project, button, show, errors } = app
  const p = release(project)
  const waits = page.getByRole('region', { name: 'Who’s waiting' })
  const paths = waits.locator('.mi-path')
  const toggle = waits.locator('.mi-paths-toggle')
  const opened = () => page.evaluate(() => window.opened.splice(0))
  await show(p)
  assert.equal(await paths.count(), 1)
  assert.match(await paths.innerText(), /Pip → Nova → Bolt.*Review permission/s)
  await paths.press('Enter')
  assert.deepEqual(await opened(), [{ kind: 'issue', id: 'permit' }])
  await toggle.press('Space')
  assert.equal(await paths.count(), 2)
  assert.match(
    await paths.last().innerText(),
    /Ship sign-in.*Pip → Fern → Atlas.*Reply pending.*Which version/s,
  )
  await paths.last().click()
  assert.deepEqual(await opened(), [{ kind: 'message', id: 'ask' }])
  await button('Work').click()
  assert.doesNotMatch(await waits.innerText(), /Atlas|Which version/)
  await paths.last().click()
  assert.deepEqual(await opened(), [{ kind: 'task', id: 'fern' }])
  await button('Messages').click()
  assert.match(await paths.innerText(), /Fern → Atlas/)
  assert.doesNotMatch(await waits.innerText(), /Pip|Nova|Nearby chat/)
  await button('All').click()
  await show(p, 'release')
  assert.doesNotMatch(await waits.innerText(), /Bolt|Atlas|Read schema/)
  assert.match(await waits.innerText(), /External prerequisite/)
  p.tasks[2].status = 'completed'
  p.issues[0].closed = 'Approved'
  p.messages[0].state = 'acted'
  await show(p)
  assert.doesNotMatch(await waits.innerText(), /Bolt|Atlas|Which version|Read schema/)
  await show({ ...p, activityStale: true })
  assert.equal(await waits.count(), 0)
  assert.deepEqual(errors, [])
})

test('A short drawer shows only real waits, respects shared file direction and drops ambiguous routes', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, project, button, show, errors } = app
  const p = release(project)
  const [pip, nova, bolt, fern, atlas] = p.tasks
  p.messages = []
  p.issues = []
  p.tasks = [atlas, nova]
  nova.deps = []
  nova.parent = atlas.id
  nova.status = 'queued'
  await show(p)
  const paths = page.locator('.mi-path')
  assert.equal(await paths.count(), 0)
  nova.delegatedWait = { worker: atlas.worker, task: atlas.id }
  await page.setViewportSize({ width: 640, height: 360 })
  await show(p)
  if (await button('Show connections').isVisible()) await button('Show connections').tap()
  assert.match(await paths.innerText(), /Nova → Atlas.*Shared files/s)
  await paths.tap()
  assert.deepEqual(await page.evaluate(() => window.opened.splice(0)), [{ kind: 'task', id: atlas.id }])
  p.tasks = [pip, bolt, fern, { ...bolt }]
  pip.deps = ['bolt']
  await show(p)
  assert.equal(await paths.count(), 0)
  p.tasks.pop()
  p.workers.find((w) => w.id === 'Bolt').name = 'Alex'.repeat(40)
  await show(p)
  await page.setViewportSize({ width: 320, height: 568 })
  await page.locator('.mi-paths-toggle').tap()
  assert.ok(await page.locator('.mi-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await paths.tap()
  assert.deepEqual(await page.evaluate(() => window.opened.splice(0)), [{ kind: 'task', id: bolt.id }])
  assert.deepEqual(errors, [])
})

test('A loop is local to its branch and paging keeps the last receipt reachable', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, project, show, errors } = app
  const p = release(project)
  const [pip, nova, bolt, fern] = p.tasks
  nova.deps = [pip.id]
  fern.status = 'working'
  p.messages = []
  await show(p)
  const paths = page.locator('.mi-path')
  await page.locator('.mi-paths-toggle').click()
  assert.equal(await paths.count(), 2)
  assert.match(await paths.filter({ hasText: 'Nova' }).innerText(), /Circular dependency/)
  assert.match(await paths.filter({ hasText: 'Fern' }).innerText(), /Working/)
  await paths.filter({ hasText: 'Fern' }).press('Enter')
  assert.deepEqual(await page.evaluate(() => window.opened.splice(0)), [{ kind: 'task', id: fern.id }])
  p.tasks = [pip, bolt]
  pip.deps = []
  p.messages = Array.from({ length: 11 }, (_, i) => ({
    id: 'ask-' + i,
    task: pip.id,
    from: pip.worker,
    to: bolt.worker,
    at: i + 2,
    state: 'received',
    kind: 'question',
    text: 'Question ' + i,
  }))
  await show(p)
  assert.equal(await paths.count(), 8)
  await page.getByRole('button', { name: /Show more paths/ }).press('Enter')
  assert.equal(await paths.count(), 11)
  await paths.nth(8).and(page.locator(':focus')).waitFor()
  await paths.last().press('Enter')
  assert.deepEqual(await page.evaluate(() => window.opened.splice(0)), [{ kind: 'message', id: 'ask-0' }])
  p.messages.push({ ...p.messages[0] })
  await show(p)
  assert.equal(await paths.count(), 10)
  assert.deepEqual(errors, [])
})
