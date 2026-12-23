import assert from 'node:assert/strict'
import test from 'node:test'
import { project, workspace } from './helpers/thread-workspace.mjs'

async function setup(t, projects) {
  const page = await workspace(t)
  if (!page) return
  const publish = async (rows = projects) => {
    await page.waitForFunction(() => !!window.publish)
    await page.evaluate((rows) => window.publish(rows), rows)
    await page.locator('header h1').waitFor()
  }
  await publish()
  const button = (name) => page.getByRole('button', { name, exact: true })
  const list = page.getByRole('region', { name: 'Workspace threads' })
  const filter = (value) => list.getByLabel('Filter threads').selectOption(value)
  const rows = list.locator('.st-open')
  const reload = async () => {
    await page.reload()
    await publish()
  }
  return { page, button, list, filter, rows, publish, reload }
}

function finish(p, at) {
  p.tasks.push({ id: 'task', status: 'completed', worker: 'qa', title: 'Build ' + p.name, deps: [], at })
}
function answer(p, id, at) {
  p.workers[0].chat.push({ id, role: 'agent', text: 'Private answer ' + id, at })
  p.events.unshift({ kind: 'reply', worker: 'qa', id, ref: id, at })
}

test('flat sidebar follows work across repos, keeps exact addresses and remembers display choices', async (t) => {
  const a = project('Atlas'),
    b = project('Harbor'),
    demo = project('Orbit', true)
  finish(a, 300)
  finish(b, 200)
  b.workers[0].branch = 'feature/cart'
  b.workers[0].cwd = '/private/b'
  a.workers.push({
    id: 'dev',
    name: 'June',
    role: 'Engineer',
    skin: 0,
    chat: [],
    run: { turn: 'test', key: 'turn' },
  })
  a.workers.push({ id: 'archived', name: 'Old', archived: true, skin: 2, chat: [] })
  const ui = await setup(t, [a, b, demo])
  if (!ui) return
  const { page, button, list, filter, rows, publish, reload } = ui
  await button('Threads').click()
  await rows.first().waitFor()
  assert.equal(await rows.count(), 3)
  assert.match(await rows.first().innerText(), /Atlas/)
  await filter('Working')
  assert.match(await rows.innerText(), /June/)
  await filter('All')
  await button('Customize threads').click()
  await list.getByLabel('Show thread detail', { exact: true }).selectOption('checkout')
  await list.getByLabel('Sort threads', { exact: true }).selectOption('oldest')
  assert.match(await rows.first().innerText(), /feature\/cart/)
  assert.doesNotMatch(await list.innerText(), /private|Private/)
  await reload()
  await list.getByText('feature/cart').waitFor()
  assert.match(await rows.first().innerText(), /Harbor/)
  const search = list.getByLabel('Search threads')
  await search.fill('cart')
  assert.equal(await rows.count(), 1)
  await search.clear()
  await filter('Unread')
  assert.equal(await rows.count(), 0)
  answer(b, 'two', 500)
  await publish()
  await rows.filter({ hasText: 'Harbor' }).waitFor()
  await rows.click()
  await page.getByText('Private answer two', { exact: true }).waitFor()
  await rows.waitFor({ state: 'detached' })
  await page.keyboard.press('Escape')
  a.name = b.name = 'Store'
  b.issues.push({ id: 'decision', kind: 'question', worker: 'qa', title: 'Ship today?', at: 700 })
  await publish()
  await filter('Needs you')
  await rows.filter({ hasText: 'Store · harbor' }).waitFor()
  assert.equal(await list.getByRole('button', { name: /Settle Morgan/ }).count(), 0)
  await button('Review Morgan in Store · harbor').click()
  await page.getByRole('heading', { name: 'Ship today?' }).waitFor()
  await page.keyboard.press('Escape')
  await button('Projects').click()
  await page.locator('.project-name').first().waitFor()
  await page.setViewportSize({ width: 320, height: 740 })
  await page.getByTitle('Show sidebar').click()
  await button('Threads').click()
  await list.waitFor()
  assert.ok(await list.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await list.getByLabel('Search threads').fill('atlas')
  await rows.filter({ hasText: 'Morgan' }).click()
  await page.getByText('Private reply for Atlas', { exact: true }).waitFor()
})

test('settling selected completed threads excludes new activity, drafts, pins, decisions and unselected work', async (t) => {
  const projects = ['Atlas', 'Harbor', 'Garden', 'Beacon', 'Tools', 'Client', 'Docs', 'Web'].map((name) =>
    project(name),
  )
  projects.forEach((p, i) => finish(p, 200 + i))
  const [a, b, c, d, e, f, g, h] = projects
  const ui = await setup(t, projects)
  if (!ui) return
  const { page, button, list, filter, rows, publish, reload } = ui
  await page.evaluate(() => {
    const prefs = JSON.parse(localStorage.getItem('relay:prefs') || '{}')
    localStorage.setItem(
      'relay:prefs',
      JSON.stringify({ ...prefs, projectViews: { tools: { pins: ['qa'] } } }),
    )
    localStorage.setItem('relay:draft:beacon:qa', 'Private draft')
  })
  await reload()
  await button('Threads').click()
  answer(c, 'before', 400)
  await publish()
  await filter('Done')
  await button('Select finished · 5').click()
  assert.equal(await list.getByRole('checkbox').count(), 5)
  await list.getByLabel('Select Morgan in Docs').uncheck()
  answer(a, 'newer', 500)
  h.issues.push({ id: 'question', kind: 'question', title: 'Ready?', worker: 'qa', at: 501 })
  await publish()
  await button('Settle 2').waitFor()
  await page.evaluate(() => localStorage.setItem('relay:draft:client:qa', 'Late draft'))
  await button('Settle 2').click()
  await filter('Hidden')
  await rows.filter({ hasText: b.name }).waitFor()
  assert.equal(await rows.count(), 1)
  await reload()
  await filter('Hidden')
  await rows.filter({ hasText: b.name }).waitFor()
  answer(b, 'wake', 600)
  await publish()
  await rows.waitFor({ state: 'detached' })
  await filter('Unread')
  assert.equal(await rows.count(), 3)
  await filter('All')
  await button('Settle Morgan in Tools').click()
  await filter('Hidden')
  await button('Wake Morgan in Tools').click()
  await rows.waitFor({ state: 'detached' })
  await filter('All')
  assert.equal(await rows.count(), 8)
  assert.doesNotMatch(await list.innerText(), /Private draft|Late draft/)
  assert.ok(await list.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
})

test('chat reload is opt-in, tab scoped and never redirects a missing split partner', async (t) => {
  const a = project('Atlas'),
    b = project('Harbor')
  b.workers.push({ id: 'eng', name: 'June', skin: 2, role: 'Builder', chat: [] })
  const ui = await setup(t, [a, b])
  if (!ui) return
  const { page, button, rows, publish, reload } = ui
  const open = () => rows.filter({ hasText: 'Harbor' }).filter({ hasText: 'Morgan' }).click()
  const input = page.getByRole('textbox', { name: 'Message Morgan', exact: true })
  const key = 'relay:open-chat:v1'
  await button('Threads').click()
  await open()
  await input.waitFor()
  await reload()
  await rows.first().waitFor()
  assert.equal(await input.count(), 0)
  await page.keyboard.press('Control+,')
  await button('Workspace').click()
  await page.getByRole('switch', { name: 'Reopen chats on reload' }).check()
  await page.keyboard.press('Escape')
  await open()
  await input.fill('Private draft')
  await reload()
  await page.getByText('Private reply for Harbor', { exact: true }).waitFor()
  assert.equal(await input.inputValue(), 'Private draft')
  await page.getByTitle('Thread options').click()
  await page.getByText('Split chats', { exact: true }).click()
  await page.getByRole('group', { name: 'Split chats with' }).getByRole('button').click()
  const split = page.getByRole('dialog', { name: 'Split chats' })
  await split.waitFor()
  const record = await page.evaluate((k) => sessionStorage.getItem(k), key)
  assert.doesNotMatch(record, /Private|draft|Morgan|June|Harbor/)
  await reload()
  await split.waitFor()
  assert.equal(
    await split.getByRole('textbox', { name: 'Message Morgan', exact: true }).inputValue(),
    'Private draft',
  )
  const other = await page.context().newPage()
  await other.goto(page.url())
  await other.waitForFunction(() => !!window.publish)
  await other.evaluate((data) => window.publish(data), [a, b])
  await other.locator('header h1').waitFor()
  assert.equal(await other.getByRole('dialog').count(), 0)
  b.workers[1].accountId = 'other'
  await reload()
  await rows.first().waitFor()
  assert.equal(await split.count(), 0)
  assert.equal(await page.evaluate((k) => sessionStorage.getItem(k), key), null)
  delete b.workers[1].accountId
  await publish()
  assert.equal(await split.count(), 0)
  await open()
  await input.waitFor()
  await page.keyboard.press('Escape')
  await reload()
  await rows.first().waitFor()
  assert.equal(await input.count(), 0)
})

test('expanding a long list or replacing a conversation cannot expand a reviewed batch', async (t) => {
  const projects = Array.from({ length: 42 }, (_, index) => {
    const p = project('Repo ' + index)
    finish(p, 200 + index)
    return p
  })
  const ui = await setup(t, projects)
  if (!ui) return
  const { button, list, filter, rows, publish } = ui
  await button('Threads').click()
  await filter('Done')
  await button('Select finished · 40').click()
  await button('Show more · 2 left').click()
  assert.equal(await rows.count(), 42)
  await button('Settle 40').waitFor()
  const next = project('New checkout')
  finish(next, 500)
  projects[3].workers[0].codex = 'replacement'
  await publish([next, ...projects])
  await button('Settle 39').waitFor()
  assert.equal(await list.getByLabel('Select Morgan in New checkout').isChecked(), false)
  await button('Settle 39').click()
  assert.equal(await rows.count(), 4)
  assert.deepEqual(await rows.locator('.st-repo').allTextContents(), [
    'New checkout',
    'Repo 3',
    'Repo 1',
    'Repo 0',
  ])
})
