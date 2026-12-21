import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

function assign(p, w, title, files, status = 'working') {
  const id = 'job-' + w.id
  const task = { id, title, files, status, worker: w.id, at: Date.now(), deps: [], context: '', expected: '' }
  if (status === 'working') {
    const turn = 'turn-' + id
    const key = 'attempt-' + id
    w.run = { task: id, turn, key }
    task.attempts = [{ id: key, turn, status, worker: w.id, cwd: w.cwd || p.cwd, startedAt: task.at }]
  }
  p.tasks.push(task)
  return task
}

const advisory = (page) => page.getByRole('region', { name: 'Possible duplicate work' })

test('Overview opens either task and both exact chats from a shared path or matching goal', async (t) => {
  const goal = 'Check the password reset flow'
  const app = await chatProject(t, ({ p, ari, scout, first, second }) => {
    assign(p, ari, goal, '', 'queued')
    scout.cwd = '/other-tree'
    assign(p, scout, goal)
    assign(p, first, 'Add session expiry', './src/auth/, docs')
    assign(
      p,
      second,
      'Rotate signing keys',
      'src/auth/session.ts\ndocs/notes.md, src/auth/session.ts, src/auth/signing.ts',
    )
  })
  if (!app) return
  const { page, button, actions, errors, first, second, p, publish } = app
  await button('Overview').click()
  const card = advisory(page)
  await card.waitFor()
  const pairs = card.locator('.ov-duplicate')
  assert.equal(await pairs.count(), 2)
  const shared = pairs.first()
  assert.match(await shared.innerText(), /Shared checkout/)
  assert.equal(await shared.locator('code').first().innerText(), 'docs/notes.md, src/auth/session.ts')
  await shared.getByText('1 more path').click()
  await shared.getByText('src/auth/signing.ts', { exact: true }).waitFor()
  await shared.getByText('1 more path').click()
  const repeat = pairs.last()
  assert.match(await repeat.innerText(), /Same goal/)
  assert.match(await repeat.innerText(), /Ari · Queued/)
  assert.match(await repeat.innerText(), /Scout Park · Working/)
  assert.equal(await repeat.locator('code').count(), 0)
  for (const task of p.tasks.slice(2)) {
    const target = shared.getByRole('button', {
      name: new RegExp('Open task.*Morgan · ' + task.worker.slice(-6)),
    })
    await target.press('Enter')
    const detail = page.getByRole('dialog', { name: 'Task details' })
    await detail.getByRole('heading', { name: task.title, exact: true }).waitFor()
    await page.keyboard.press('Escape')
    await detail.waitFor({ state: 'hidden' })
  }
  await shared.getByRole('button', { name: /^Split chats/ }).click()
  const split = page.getByRole('dialog', { name: 'Split chats' })
  await split.waitFor()
  assert.deepEqual(
    await split.locator('[data-split-chat]').evaluateAll((nodes) => nodes.map((n) => n.dataset.splitChat)),
    [first.id, second.id],
  )
  await button('Close split chats').click()

  await page.setViewportSize({ width: 360, height: 760 })
  const path = 'src/auth/' + 'a'.repeat(120) + '.ts'
  p.tasks[3].files = path
  await publish()
  await card.getByText(path, { exact: true }).waitFor()
  assert.ok(
    await card.evaluate(
      (el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= window.innerWidth,
    ),
  )
  await repeat.getByRole('button', { name: /Open task.*Ari/ }).click()
  await page.getByRole('dialog', { name: 'Task details' }).getByText('Task #job-a').waitFor()
  await page.keyboard.press('Escape')
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('Overview drops unconfirmed overlap and ignores unrelated, dependent or ambiguous assignments', async (t) => {
  const app = await chatProject(t, ({ p, ari, scout }) => {
    assign(p, ari, 'Improve search', './src/search/')
    assign(p, scout, 'Improve search results', 'src/search/index.ts')
  })
  if (!app) return
  const { page, button, p, ari, publish, actions, errors } = app
  let scout = app.scout
  let b = p.tasks[1]
  await button('Overview').click()
  const card = advisory(page)
  await card.waitFor()
  const [a] = p.tasks
  const saved = structuredClone({ tasks: p.tasks, workers: p.workers })
  let revision = 0
  async function refresh() {
    // Wait for this snapshot before making an absence assertion.
    p.name = 'Revision ' + ++revision
    await publish()
    await page.getByRole('article', { name: p.name, exact: true }).waitFor()
  }
  for (const change of [
    () => (b.files = 'src/searching/index.ts'),
    () => (b.files = 'src/search/../other/file.ts, src/search/*'),
    () => (b.status = 'completed'),
    () => (b.status = 'blocked'),
    () => (b.status = 'queued'),
    () => (b.planOnly = true),
    () => (b.parent = a.id),
    () => (b.deps = [a.id]),
    () => (b.attempts[0].endedAt = Date.now()),
    () => (b.attempts[0].turn = 'previous'),
    () => (scout.archived = true),
    () => (scout.accountId = 'other'),
    () => (scout.provider = 'claude'),
    () => (scout.run.task = 'another'),
    () => (scout.run.turn = undefined),
    () => (scout.run.finishing = true),
    () => (scout.run.stop = 'requested'),
    () => (scout.cwd = b.attempts[0].cwd = '/isolated'),
    () => p.workers.push({ ...scout, archived: true }),
    () => p.tasks.push({ ...b, status: 'completed' }),
  ]) {
    change()
    await refresh()
    assert.equal(await card.count(), 0, String(change))
    Object.assign(p, structuredClone(saved))
    scout = p.workers.find((w) => w.id === app.scout.id)
    b = p.tasks[1]
  }
  b.title = a.title
  b.files = 'src/other/index.ts'
  await refresh()
  assert.equal(await card.count(), 0)
  b.files = a.files
  await refresh()
  assert.equal(await card.locator('.ov-duplicate').count(), 1)
  await card.getByText('Shared checkout', { exact: true }).waitFor()
  scout.cwd = b.attempts[0].cwd = '/separate'
  await refresh()
  await card.getByText('Same goal', { exact: true }).waitFor()
  assert.equal(await card.locator('code').count(), 0)
  b.context = 'Only evaluate the mobile layout'
  await refresh()
  assert.equal(await card.count(), 0)
  p.tasks.pop()
  assign(p, ari, a.title, '', 'queued').id = 'other'
  await refresh()
  assert.equal(await card.count(), 0)
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('Overview keeps repeated goals within each project and routes a hidden pair by ID', async (t) => {
  const app = await chatProject(t, ({ p, ari, scout }) => {
    assign(p, ari, 'Review the contract', '', 'queued')
    assign(p, scout, 'Review the contract', '', 'queued')
  })
  if (!app) return
  const { page, p, button, actions, errors } = app
  await button('Overview').click()
  const card = advisory(page)
  await card.waitFor()
  const projects = ['east', 'west', 'south'].map((id) => {
    const copy = structuredClone(p)
    copy.id = id
    copy.cwd = '/fixture/' + id
    for (const task of copy.tasks) task.context = 'Only in ' + id
    return copy
  })
  const refresh = () =>
    page.evaluate(
      (projects) => window.publish({ projects, online: true, signedIn: true, models: [] }),
      projects,
    )
  await refresh()
  await card.getByRole('button', { name: 'Show 1 more pair' }).click()
  assert.equal(await card.locator('.ov-duplicate').count(), 3)
  await card.getByRole('button', { name: /Open task · Garden · south · Ari/ }).click()
  const detail = page.getByRole('dialog', { name: 'Task details' })
  await detail.getByText('Only in south').waitFor()
  await page.keyboard.press('Escape')
  await card.getByRole('button', { name: 'Show less' }).click()
  assert.equal(await card.locator('.ov-duplicate').count(), 2)
  // Identical goals with different owners, one in each project, are independent.
  for (const [index, project] of projects.entries()) {
    project.tasks.splice(index % 2, 1)
    project.tasks[0].context = ''
  }
  await refresh()
  await card.waitFor({ state: 'detached' })
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})
