import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

test('skipping cancelled prerequisites requires review of the current list and assignment', async (t) => {
  const fixture = await detailsPage(t)
  if (!fixture) return
  const { page, errors } = fixture
  await page.setViewportSize({ width: 320, height: 568 })
  const notes = { id: 'notes', title: 'Publish notes', worker: 'Bo', deps: [], status: 'cancelled' }
  const api = { ...notes, id: 'api', title: 'Implement API', status: 'queued' }
  const child = { ...notes, id: 'child', title: 'Check docs', parent: 'ship' }
  const task = {
    id: 'ship',
    title: 'Ship API',
    worker: 'Ada',
    status: 'waiting',
    deps: [notes.id, api.id, child.id],
    codeDeps: [api.id],
    assignmentVersion: 'v1',
  }
  const issue = {
    id: 'hold',
    kind: 'dependency',
    task: task.id,
    worker: task.worker,
    title: 'A prerequisite was cancelled',
    reason: 'Ship API requires Publish notes.',
    cancelledPrerequisites: [notes.id],
    at: 100,
  }
  const project = {
    id: 'catalog',
    name: 'Catalog',
    branch: 'main',
    workers: ['Ada', 'Bo'].map((name, skin) => ({ id: name, name, skin, role: 'Engineer', chat: [] })),
    tasks: [task, api, notes, child],
    issues: [issue],
    notes: [],
    events: [],
    messages: [],
  }
  const show = () => page.evaluate((args) => window.show(args), [project, { kind: 'issue', id: issue.id }])
  const button = (name) => page.getByRole('button', { name, exact: true })
  const skip = button('Skip cancelled prerequisites')
  const cancel = button('Cancel task')
  const consent = page.getByRole('checkbox')
  async function needsReview() {
    assert.ok(await skip.isDisabled())
    assert.ok(await cancel.isEnabled())
    assert.equal(await consent.isChecked(), false)
    await consent.press('Space')
    assert.ok(await skip.isEnabled())
  }
  async function resolve(answer) {
    await button(answer).click()
    const events = await page.evaluate(() => window.events.splice(0))
    assert.deepEqual(events, [
      {
        type: 'resolve',
        data: {
          id: issue.id,
          answer,
          expectedAssignmentVersion: 'v2',
          cancelledPrerequisites: [notes.id, api.id],
        },
      },
    ])
  }

  // Unscoped or inconsistent snapshots must never offer either action.
  async function unavailable() {
    await show()
    assert.ok(await page.getByRole('alert').isVisible())
    assert.equal(await skip.count(), 0)
    assert.equal(await cancel.count(), 0)
  }
  delete issue.cancelledPrerequisites
  await unavailable()
  issue.cancelledPrerequisites = [child.id]
  await unavailable()
  issue.cancelledPrerequisites = [notes.id]
  delete task.assignmentVersion
  await unavailable()

  task.assignmentVersion = 'v1'
  await show()
  await needsReview()
  assert.ok(await button(/Publish notes.*Result only/).isVisible())
  assert.equal(await button(/Implement API|Check docs/).count(), 0)
  await show()
  assert.ok(await consent.isChecked(), 'an unchanged snapshot should preserve the review')

  // A second cancellation changes the list without changing the dependent assignment.
  api.status = 'cancelled'
  issue.cancelledPrerequisites.push(api.id)
  issue.reason = 'Ship API requires Publish notes and Implement API.'
  await show()
  assert.ok(await button(/Implement API.*Require code/).isVisible())
  assert.equal(await button(/Check docs/).count(), 0)
  assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await needsReview()

  // An edit in another tab changes the assignment without changing the list.
  task.context = 'Deploy to staging first.'
  task.assignmentVersion = 'v2'
  await show()
  await needsReview()
  await resolve('Skip cancelled prerequisites')

  issue.id = 'another-hold'
  await show()
  assert.equal(await consent.isChecked(), false)
  await resolve('Cancel task')
  assert.deepEqual(errors, [])
})
