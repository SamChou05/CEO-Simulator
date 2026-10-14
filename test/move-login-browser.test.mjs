import assert from 'node:assert/strict'
import test from 'node:test'
import { makeProject } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'

const primary = { id: 'default', name: 'Personal', provider: 'codex', online: true, signedIn: true }
const work = { ...primary, id: 'work', name: 'Studio' }

async function setup(t) {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 650 })
  await page.locator('.shade').evaluate((el) => (el.className = 'shade panel-task'))
  t.after(() => assert.deepEqual(errors, []))
  const p = makeProject('Review', '/fixture', 'main')
  const ada = { id: 'a', name: 'Ada', role: 'Docs', skin: 0, chat: [], missionVersion: 'a'.repeat(64) }
  const ben = { ...ada, id: 'b', name: 'Ben', accountId: 'work', missionVersion: 'b'.repeat(64) }
  p.workers.push(ada, ben)
  const task = {
    id: 'job',
    worker: ada.id,
    status: 'interrupted',
    at: 1,
    deps: [],
    title: 'Review changes',
    assignmentVersion: 'v1',
    attempts: [{ id: 'run', worker: ada.id, turn: 'turn', startedAt: 2, status: 'interrupted', cwd: p.cwd }],
  }
  p.tasks.push(task)
  p.issues.push({
    id: 'issue',
    worker: ada.id,
    task: task.id,
    kind: 'interrupted',
    at: 3,
    title: 'Interrupted',
  })
  const show = (snapshot) =>
    page.evaluate(
      (args) => window.show(args),
      [p, { kind: 'task', id: task.id }, { ...primary, projects: [p], ...snapshot }],
    )
  const button = (name) => page.getByRole('button', { name, exact: true })
  const picker = page.getByRole('combobox', { name: 'Reassign to' })
  const submit = button('Reassign task')
  const body = page.locator('.rd-body').first()
  const calls = () => page.evaluate(() => window.events)
  return { page, p, ada, ben, task, show, button, picker, submit, body, calls }
}

test('changed login retires a reviewed destination, but an offline original account can still queue', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { page, ben, show, button, picker, submit, body, calls } = ui
  await show({ accountChanged: true })
  assert.ok(await button('Resume').isDisabled())
  assert.match(await body.innerText(), /Sign-in changed\. Restore the original Codex account/)
  const changed = { ...work, accountChanged: true, online: false, signedIn: false }
  await show({ accounts: [primary, changed] })
  assert.ok(await button('Resume').isEnabled())
  assert.equal(await button('Reassign').count(), 0)
  assert.match(await body.innerText(), /Sign-in changed.*Studio/s)
  await show({ accounts: [primary, work] })
  await button('Reassign').press('Enter')
  await picker.selectOption(ben.id)
  assert.ok(await submit.isEnabled())
  await show({ accounts: [{ ...work, accountChanged: true }, primary] })
  assert.equal(await picker.inputValue(), '')
  assert.equal(await picker.locator('option[value="b"]').count(), 0)
  assert.ok(await submit.isDisabled())
  assert.match(await body.innerText(), /Sign-in changed.*Studio/s)
  const offline = { ...work, online: false, signedIn: false }
  await show({ accounts: [primary, offline] })
  assert.ok(await submit.isDisabled())
  await picker.selectOption(ben.id)
  await show({ accounts: [{ ...primary, accountChanged: true, signedIn: false }, offline] })
  const review = page.getByRole('region', { name: 'Reassignment review' })
  assert.match(await review.innerText(), /Personal.*Sign-in changed.*Studio.*Offline/s)
  assert.ok(await review.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  assert.deepEqual(await calls(), [])
  await submit.press('Enter')
  const actions = await calls()
  assert.equal(actions.length, 1)
  assert.equal(actions[0].type, 'reassign')
  assert.equal(actions[0].data.worker, ben.id)
  assert.equal(actions[0].data.expectedOwner, ben.missionVersion)
})

test('a changed login blocks commit recheck and invalidates Edit destination without losing draft text', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { page, p, ada, ben, task, show, button, calls } = ui
  p.issues = []
  Object.assign(task, {
    worker: ben.id,
    status: 'waiting',
    waitReason: 'Commit missing',
    assignmentVersion: 'v2',
    moveCommit: {
      worker: ben.id,
      attempt: 'run',
      branch: 'docs',
      revision: '3'.repeat(40),
      base: '4'.repeat(40),
      files: ['file'],
      count: 1,
    },
  })
  const blocked = { accounts: [primary, { ...work, accountChanged: true }] }
  const offline = { accounts: [primary, { ...work, online: false, signedIn: false }] }
  await show(blocked)
  assert.ok(await button('Recheck code').isDisabled())
  await show(offline)
  assert.ok(await button('Recheck code').isEnabled())

  delete task.moveCommit
  delete task.waitReason
  Object.assign(task, { status: 'queued', worker: ada.id, assignmentVersion: 'v3' })
  await show(offline)
  await button('Edit').press('Enter')
  const draft = page.locator('[name=title]')
  const assign = page.getByRole('combobox', { name: /^Assign to/ })
  await draft.fill('Keep this draft')
  await assign.selectOption(ben.id)
  assert.ok(await button('Save changes').isEnabled())
  await show(blocked)
  assert.equal(await assign.inputValue(), '')
  assert.equal(await assign.locator('option[value="b"]').count(), 0)
  await show(offline)
  assert.ok(await button('Save changes').isDisabled())
  assert.equal(await draft.inputValue(), 'Keep this draft')
  assert.deepEqual(await calls(), [])
})
