import assert from 'node:assert/strict'
import test from 'node:test'
import { project, workspace } from './helpers/thread-workspace.mjs'

test('navigate task titles, fresh subthreads and the chat layout without losing drafts', async (t) => {
  const page = await workspace(t)
  if (!page) return
  const p = project('Atlas')
  p.tasks.push({
    id: 'one',
    worker: 'qa',
    title: 'Please review the billing migration. Check rollbacks.',
    status: 'completed',
    deps: [],
    at: 120,
  })
  const actions = []
  await page.route('**/api/action', (route) => {
    const data = route.request().postDataJSON()
    actions.push(data)
    p.workers.push({
      id: data.key,
      name: data.name,
      role: data.role,
      skin: 0,
      parentThread: data.parentThread,
      chat: [],
    })
    return route.fulfill({ json: { result: data.key } })
  })
  await page.route('**/api/state', (route) =>
    route.fulfill({ json: { online: true, signedIn: true, projects: [p] } }),
  )
  const publish = async () => {
    await page.waitForFunction(() => !!window.publish)
    await page.evaluate((data) => window.publish(data), [p])
    await page.locator('.agent-link').first().waitFor()
  }
  await publish()
  const button = (name, scope = page) => scope.getByRole('button', { name, exact: true })
  const chat = page.locator('.panel-thread[data-main-chat]:visible')
  const title = page.locator('.tree-topic strong').first()
  const input = page.getByRole('textbox', { name: 'Message Morgan', exact: true })
  await button('Chat view').click()
  await input.fill('Keep this draft')
  assert.ok((await chat.boundingBox()).width > 940)
  assert.equal(await chat.locator('.rd-thread-tabs').isVisible(), false)
  await button('Details', chat).click()
  await button('Tasks', chat).waitFor()
  await button('Details', chat).click()
  assert.equal(await page.locator('main').isVisible(), false)
  assert.equal(await title.textContent(), 'review the billing migration')
  const rename = async () => {
    await button('Thread options', chat).click()
    await button('Rename thread', chat).click()
  }
  await rename()
  await chat.getByLabel('Thread title').fill('Payment review')
  await button('Save title', chat).click()
  await title.getByText('Payment review').waitFor()
  p.tasks[0].title = 'Audit invoices'
  await publish()
  await rename()
  await button('Use automatic title', chat).click()
  await title.getByText('Audit invoices').waitFor()
  await button('New subthread', chat).click()
  await button('Create subthread').click()
  await chat.getByTitle('Parent thread · Morgan').waitFor()
  assert.equal(actions.length, 1)
  assert.equal(actions[0].parentThread, 'qa')
  assert.equal(actions[0].fork, undefined)
  assert.equal(await chat.getByText('Private reply for Atlas').count(), 0)
  await chat.getByTitle('Parent thread · Morgan').click()
  assert.equal(await input.inputValue(), 'Keep this draft')
  await button('Workspace view', chat).click()
  await page.locator('main').waitFor()
  await button('Chat view').click()
  assert.equal(await input.inputValue(), 'Keep this draft')
  await page.setViewportSize({ width: 320, height: 700 })
  assert.ok(await chat.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await button('Show sidebar', chat).click()
  await page.locator('.agent-link').first().waitFor()
  await page.locator('.agent-main').first().click()
  await button('Workspace view', chat).click()
  await page.locator('main').waitFor()
})

test('collapse nested threads, reveal legacy reply forks, and keep children of hidden parents reachable', async (t) => {
  const page = await workspace(t)
  if (!page) return
  const p = project('Atlas')
  const child = { ...p.workers[0], chat: [], id: 'child', name: 'Lee', parentThread: 'qa' }
  p.workers.unshift(
    { ...child, id: 'leaf', name: 'Sam', parentThread: undefined, forkPoint: { worker: 'child' } },
    child,
  )
  const publish = () => page.evaluate((data) => window.publish(data), [p])
  await page.waitForFunction(() => !!window.publish)
  await publish()
  const rows = page.locator('.agent-link[data-depth]')
  const depths = () => rows.evaluateAll((list) => list.map((row) => Number(row.dataset.depth)))
  await rows.nth(2).waitFor()
  assert.deepEqual(await depths(), [0, 1, 2])
  await page.getByRole('button', { name: 'Collapse subthreads of Morgan' }).click()
  assert.deepEqual(await depths(), [0])
  await page.getByRole('button', { name: 'Expand subthreads of Morgan' }).click()
  assert.deepEqual(await depths(), [0, 1, 2])
  p.workers[2].archived = true
  await publish()
  await rows.nth(2).waitFor({ state: 'detached' })
  assert.deepEqual(await depths(), [0, 1])
})

test('maximize a running thread in place and remember layout and title after reload', async (t) => {
  const page = await workspace(t)
  if (!page) return
  const p = project('Atlas')
  p.workers[0].run = { key: 'attempt', turn: 'turn', task: 'now', settings: {} }
  p.tasks.push(
    { id: 'now', worker: 'qa', title: 'Check the index', status: 'working', at: 10, deps: [] },
    { id: 'next', worker: 'qa', title: 'Run migrations', status: 'queued', at: 12, deps: [] },
  )
  const open = async () => {
    await page.waitForFunction(() => !!window.publish)
    await page.evaluate((data) => window.publish(data), [p])
    await page.locator('.agent-main').first().click()
  }
  await open()
  const panel = page.locator('.panel-thread:visible')
  const button = (name) => panel.getByRole('button', { name, exact: true })
  const input = panel.getByRole('textbox', { name: 'Message Morgan', exact: true })
  await input.fill('Test the index')
  await button('Queue next').click()
  await button('Maximize chat').click()
  await button('Workspace view').waitFor()
  assert.equal(await button('Queue next').getAttribute('aria-pressed'), 'true')
  assert.equal(await input.inputValue(), 'Test the index')
  await button('Thread options').click()
  await button('Rename thread').click()
  await panel.getByLabel('Thread title').fill('Index health')
  await button('Save title').click()
  await page.locator('.tree-topic strong').getByText('Index health').waitFor()
  await page.reload()
  await open()
  await button('Workspace view').waitFor()
  await panel.getByTitle('Index health', { exact: true }).waitFor()
  assert.equal(await input.inputValue(), 'Test the index')
})
