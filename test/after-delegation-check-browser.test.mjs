import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

const lead = { id: 'ari', name: 'Ari', lead: true, role: 'Lead', skin: 0, chat: [] }
const peer = { id: 'bea', name: 'Bea', role: 'Engineer', skin: 1, chat: [] }
const project = {
  id: 'paper',
  name: 'Paper',
  cwd: '/fixture',
  branch: 'main',
  paused: true,
  workerLimit: 2,
  workers: [lead, peer],
  tasks: [],
  notes: [],
  messages: [],
  issues: [],
  events: [],
}
const task = {
  id: 'release',
  title: 'Review the release',
  worker: lead.id,
  status: 'queued',
  at: 10,
  deps: [],
  assignmentVersion: 'v1',
  checkAfterDelegation: true,
}

test('a check before lead review is explicit and scoped to one new assignment', async (t) => {
  const fixture = await detailsPage(t)
  if (!fixture) return
  const { page, errors } = fixture
  const create = { kind: 'task', worker: lead.id }
  const detail = { kind: 'task', id: task.id }
  const show = (panel, overrides = {}) =>
    page.evaluate((args) => window.show(args), [{ ...project, ...overrides }, panel])
  const events = () => page.evaluate(() => window.events.splice(0))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const submit = async (name = 'Assign task') => {
    await button(name).press('Enter')
    const actions = (await events()).filter((event) => event.type)
    assert.deepEqual(
      actions.map((a) => a.type),
      [name === 'Save changes' ? 'editTask' : 'task'],
    )
    return actions[0].data
  }
  const summary = page.locator('summary').filter({ hasText: 'Automatic delegation' })
  const check = page.locator('[name=checkAfterDelegation]')
  const goal = page.locator('[name=title]')
  const owner = page.getByLabel('Assign to')
  const plan = page.getByLabel('Draft a mission for my review')
  const before = page.locator('[name=requireCheck]')
  const rules = page.getByLabel('Delegation rules')
  const absent = (payload) => assert.ok(!Object.hasOwn(payload, 'checkAfterDelegation'))

  await t.test(
    'an unsent choice survives recovery, stays independent of pre-start and never runs a command',
    async () => {
      await page.setViewportSize({ width: 360, height: 680 })
      await show(create)
      await goal.fill(task.title)
      assert.ok(await check.isHidden())
      await summary.press('Enter')
      const option = page.getByRole('checkbox', {
        name: 'Require a check before reviewing delegated work',
        exact: true,
      })
      assert.equal(await option.isChecked(), false)
      await option.press('Space')
      assert.match(
        await page.locator('.rd-body').innerText(),
        /No command runs automatically. A check before starting is separate/,
      )
      assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      await show(detail, { tasks: [task] })
      await show(create)
      await page.locator('summary').filter({ hasText: 'Unsent tasks' }).click()
      await button('Resume draft').click()
      assert.match(await summary.innerText(), /Check before review/)
      assert.deepEqual(await events(), [])
      const selected = await submit()
      assert.equal(selected.checkAfterDelegation, true)
      assert.equal(selected.requireCheck, false)
      assert.equal(selected.context, '')
      assert.ok(!Object.hasOwn(selected, 'delegation'))
      await before.check()
      const both = await submit()
      assert.equal(both.checkAfterDelegation, true)
      assert.equal(both.requireCheck, true)
      await summary.click()
      await check.uncheck()
      const preStart = await submit()
      absent(preStart)
      assert.equal(preStart.requireCheck, true)
    },
  )

  await t.test('off, owner, plan, live lead changes and applied templates clear the choice', async () => {
    await show(detail, { tasks: [task] })
    await show(create)
    await goal.fill(task.title)
    await summary.click()
    await check.check()
    await rules.selectOption('off')
    assert.equal(await check.count(), 0)
    absent(await submit())
    await rules.selectOption('project')
    assert.equal(await check.isChecked(), false)
    await check.check()
    await owner.selectOption(peer.id)
    assert.equal(await check.count(), 0)
    absent(await submit())
    await owner.selectOption(lead.id)
    assert.equal(await check.isChecked(), false)
    await summary.click()
    await check.check()
    await plan.check()
    assert.equal(await check.count(), 0)
    absent(await submit('Request plan'))
    await plan.uncheck()
    assert.equal(await check.isChecked(), false)
    await summary.click()
    await check.check()
    await show(create, {
      workers: [
        { ...lead, lead: false },
        { ...peer, lead: true },
      ],
    })
    assert.equal(await check.count(), 0)
    await show(create)
    assert.equal(await check.isChecked(), false)
    await summary.click()
    await check.check()
    await page.getByLabel('Task template').selectOption({ label: 'Plan a feature' })
    await button('Use template').click()
    assert.ok(await check.isChecked())
    await button('Replace fields').click()
    assert.equal(await check.isChecked(), false)
    absent(await submit())
  })

  await t.test(
    'no initial offer without capacity, but a roster refresh preserves a visible choice',
    async () => {
      const unavailable = { workers: [lead, { ...peer, receiveDelegation: false }] }
      await show(detail, { tasks: [task] })
      await show(create, unavailable)
      await summary.click()
      assert.equal(await check.count(), 0)
      await show(create)
      await goal.fill(task.title)
      await rules.selectOption('existing')
      await check.check()
      await show(create, unavailable)
      assert.ok(await check.isVisible())
      assert.ok(await check.isChecked())
      const request = await submit()
      assert.equal(request.checkAfterDelegation, true)
      assert.deepEqual(request.delegation, { mode: 'existing' })
    },
  )

  await t.test('only pending assignments show the reminder and the normal gate takes over', async () => {
    const pending = page.getByText('Check after delegation', { exact: true })
    await show(detail, { tasks: [task] })
    assert.ok(await pending.isVisible())
    assert.equal(await button('Review checks').count(), 0)
    await show(detail, { tasks: [{ ...task, status: 'waiting', requireCheck: true }] })
    assert.equal(await pending.count(), 0)
    assert.ok(await button('Review checks').isVisible())
    await show(detail, { tasks: [{ ...task, status: 'completed' }] })
    assert.equal(await pending.count(), 0)
    assert.deepEqual(await events(), [])
  })

  await t.test('editing an armed check distinguishes the current review from future work', async () => {
    const leadTask = {
      ...task,
      status: 'waiting',
      requireCheck: true,
      checkWaitingForReports: true,
      deps: ['child'],
      checkGeneration: 'first',
    }
    const child = {
      ...task,
      id: 'child',
      parent: task.id,
      worker: peer.id,
      title: 'Review tests',
      checkAfterDelegation: false,
    }
    await show({ ...detail, tab: 'edit' }, { tasks: [leadTask, child] })
    const toggle = page.getByLabel('Require a passing check for this delegated review')
    assert.equal(await toggle.isChecked(), true)
    assert.match(await page.locator('.rd-body').innerText(), /Once delegated work finishes/)
    await toggle.uncheck()
    await page.getByText(/Saving removes the check for this review/).waitFor()
    const payload = await submit('Save changes')
    assert.equal(payload.requireCheck, false)
    assert.equal(payload.expectedCheckGeneration, 'first')
    await show(detail, {
      tasks: [{ ...leadTask, requireCheck: false, checkWaitingForReports: false }, child],
    })
    await page.getByText(/No check required for this review/).waitFor()
  })

  await t.test('no implicit carry into a copy, edit, manual child, repair or demo', async () => {
    await show({ ...create, task: task.id }, { tasks: [task] })
    assert.equal(await check.isChecked(), false)
    absent(await submit())
    await show({ ...detail, tab: 'edit' }, { tasks: [task] })
    assert.equal(await check.count(), 0)
    await goal.fill('Updated release')
    absent(await submit('Save changes'))
    await show({ ...create, source: 'parent' }, { tasks: [{ ...task, id: 'parent', worker: peer.id }] })
    assert.equal(await check.count(), 0)
    await show({ ...create, evidenceKind: 'check' })
    assert.equal(await check.count(), 0)
    await show(create, { demo: true, id: 'demo' })
    assert.equal(await check.count(), 0)
    assert.deepEqual(errors, [])
  })
})
