import assert from 'node:assert/strict'
import test from 'node:test'
import { formatMoveNote, reviewedMoveNote } from '../server/move-note.mjs'
import { detailsPage } from './helpers/details-page.mjs'

test('Reassign lets the developer inspect, select and re-review task history on a narrow screen', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 640 })
  await page.locator('.shade').evaluate((el) => (el.className = 'shade panel-task'))
  const owner = { id: 'source', name: 'Ada', role: 'Dev', skin: 1, chat: [], missionVersion: 'a'.repeat(64) }
  const target = { ...owner, id: 'target', name: 'Ben', missionVersion: 'b'.repeat(64) }
  const prior = {
    id: 'first',
    worker: owner.id,
    cwd: '/docs',
    status: 'failed',
    startedAt: 2,
    endedAt: 3,
    before: { branch: 'main', dirty: false, revision: 'a'.repeat(40) },
    after: { branch: 'main', dirty: true, revision: 'b'.repeat(40) },
  }
  const check = {
    id: 'run',
    worker: owner.id,
    cwd: '/docs',
    branch: 'main',
    source: 'package.json',
    name: 'test',
    revision: 'c'.repeat(40),
    startedAt: 4,
    endedAt: 5,
    status: 'failed',
    code: 1,
    reason: 'Sensitive log',
  }
  const task = {
    id: 'docs',
    worker: owner.id,
    title: 'Publish docs',
    at: 1,
    status: 'failed',
    assignmentVersion: 'v1',
    deps: [],
    attempts: [prior],
    checkRuns: [check],
  }
  const p = {
    id: 'p',
    name: 'Docs',
    cwd: '/docs',
    branch: 'main',
    workers: [owner, target],
    notes: [],
    messages: [],
    issues: [],
    events: [],
    tasks: [task],
  }
  const show = () =>
    page.evaluate(
      (args) => window.show(args),
      [p, { kind: 'task', id: task.id }, { online: true, signedIn: true, projects: [p] }],
    )
  const events = () => page.evaluate(() => window.events.splice(0))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const picker = page.locator('summary').filter({ hasText: 'Attach prior checks or revisions' })
  const group = page.getByRole('group', { name: 'Prior checks and revisions' })
  const preview = page.getByRole('region', { name: 'Continuation note preview' })
  const revision = group.getByRole('checkbox', { name: /Attempt 1 finish/ })
  const result = group.getByRole('checkbox', { name: /Check 1/ })
  await show()
  await button('Reassign').click()
  await page.getByRole('combobox', { name: 'Reassign to' }).selectOption(target.id)
  await picker.press('Enter')
  assert.equal(await group.getByRole('checkbox').count(), 3)
  assert.equal(await group.getByRole('checkbox', { checked: true }).count(), 0)
  assert.equal(await preview.count(), 0)
  await revision.press('Space')
  await button(/Review Attempt 1 finish/).click()
  assert.equal(await page.evaluate(() => document.activeElement.dataset.attempt), prior.id)
  await button(/Review Check 1/).click()
  assert.equal(await page.evaluate(() => document.activeElement.dataset.checkRun), check.id)
  assert.deepEqual(await events(), [])
  assert.ok(await revision.isChecked())
  await result.check()
  for (const area of [group, preview])
    assert.ok(await area.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  const text = await preview.innerText()
  assert.match(text, /uncommitted changes/)
  assert.match(text, /package.json \/ test · failed/)
  assert.doesNotMatch(text, /Sensitive log|a{40}/)
  prior.after.revision = 'd'.repeat(40)
  await show()
  assert.ok(await button('Reassign task').isDisabled())
  assert.equal(await preview.innerText(), text)
  await button('Clear selected history').click()
  assert.equal(await preview.count(), 0)
  await picker.click()
  await revision.check()
  await result.check()
  await picker.click()
  const reviewed = await preview.innerText()
  assert.match(reviewed, /d{40}/)
  await button('Reassign task').click()
  const calls = await events()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].type, 'reassign')
  const note = reviewedMoveNote(p, task, calls[0].data)
  assert.equal(note.evidence.length, 2)
  assert.ok(reviewed.includes(formatMoveNote(note)))
  assert.deepEqual(errors, [])
})
