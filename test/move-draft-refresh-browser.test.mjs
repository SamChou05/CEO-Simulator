import assert from 'node:assert/strict'
import test from 'node:test'
import { missionVersion } from '../server/missions/authority.mjs'
import { moveOutcomes } from '../server/move-outcomes.mjs'
import { detailsPage } from './helpers/details-page.mjs'

test('a profile refresh keeps only the same recipient’s text for explicit review', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 640 })
  const after = { branch: 'main', revision: 'a'.repeat(40), dirty: false }
  const owner = { id: 'source', name: 'Ada', role: 'Developer', chat: [], skin: 1 }
  const target = { ...owner, id: 'release', name: 'Lee', cwd: '/release', branch: 'release' }
  const other = { ...target, id: 'other', cwd: '/other' }
  const attempt = {
    id: 'attempt',
    worker: owner.id,
    status: 'interrupted',
    cwd: '/docs',
    turn: 'turn',
    startedAt: 1,
    endedAt: 4,
    after,
    unconfirmed: [{ kind: 'command', at: 2, event: 'start' }],
  }
  const task = {
    id: 'guide',
    title: 'Publish docs',
    at: 1,
    worker: owner.id,
    deps: [],
    status: attempt.status,
    assignmentVersion: 'v1',
    attempts: [attempt],
  }
  const p = {
    id: 'p',
    name: 'Docs',
    cwd: attempt.cwd,
    branch: 'main',
    tasks: [task],
    workers: [owner, target, other],
    notes: [],
    messages: [],
    events: [],
    issues: [],
  }
  await page.evaluate((recorded) => {
    document.documentElement.dataset.theme = 'dark'
    document.querySelector('.shade').className = 'shade panel-task'
    window.calls = []
    window.events.push = (event) => {
      window.calls.push(event)
      if (event.type === 'readMoveCheckout')
        return {
          ...event.data,
          observedAt: Date.now(),
          source: recorded,
          recorded,
          target: { branch: 'release', revision: 'b'.repeat(40), dirty: false },
          sourceInTarget: 'missing',
          recordedInTarget: 'missing',
          requirements: [
            { revision: recorded.revision, binding: 'c'.repeat(64), files: ['guide.md'], count: 1 },
          ],
        }
    }
  }, after)
  const show = () => {
    for (const worker of p.workers) worker.missionVersion = missionVersion(p, worker, {})
    return page.evaluate(
      (args) => window.show(args),
      [p, { kind: 'task', id: task.id }, { online: true, signedIn: true, projects: [p] }],
    )
  }
  const button = (name) => page.getByRole('button', { name, exact: true })
  const select = page.getByRole('combobox', { name: 'Reassign to' })
  const remaining = page.getByRole('textbox', { name: 'Remaining work' })
  const saved = page.getByRole('region', { name: 'Saved draft' })
  const submit = button('Reassign task')
  const confirm = page.getByRole('region', { name: 'Unconfirmed actions' }).getByRole('checkbox')
  const history = page.locator('summary').filter({ hasText: 'Attach prior checks or revisions' })
  const choose = page.getByRole('checkbox', { name: /Attempt 1 finish/ })
  const commit = page.getByRole('checkbox', { name: /Require last attempt commit/ })
  const text = '  Check the guide.\nConfirm publication.  '
  await show()
  await button('Reassign').press('Enter')
  await select.selectOption(target.id)
  await page.getByText('Add continuation note', { exact: true }).click()
  await remaining.fill(text)
  await history.press('Enter')
  await choose.check()
  await button('Compare checkouts').click()
  await commit.check()
  await confirm.check()
  assert.ok(await submit.isEnabled())

  target.role = 'Release manager'
  await show()
  assert.equal(await select.inputValue(), '')
  assert.ok(await submit.isDisabled())
  assert.equal(await saved.count(), 0)
  assert.ok(await page.getByText(/Choose the same agent to review your draft/).isVisible())
  assert.equal(await button('Remove commit selection').count(), 0)
  await select.selectOption(target.id)
  assert.match(await saved.innerText(), /Release manager/)
  assert.match(await saved.innerText(), /Confirm publication/)
  assert.doesNotMatch(await saved.innerText(), /Selected history/)
  assert.equal(await confirm.isChecked(), false)
  await history.press('Enter')
  assert.equal(await choose.isChecked(), false)
  await button('Restore draft').press('Enter')
  assert.equal(await remaining.inputValue(), text)
  await confirm.check()
  assert.ok(await submit.isDisabled())
  await button('Compare checkouts').click()
  assert.equal(await commit.isChecked(), false)
  await button('Continue without a required commit').press('Enter')
  assert.ok(await submit.isEnabled())

  // Even a second refresh with no selected history needs a new decision.
  target.instructions = 'Review release notes'
  await show()
  await select.selectOption(target.id)
  await confirm.check()
  assert.ok(await submit.isDisabled())
  await button('Restore draft').click()
  await submit.press('Enter')
  const calls = await page.evaluate(() => window.calls.filter((row) => row.type !== 'readMoveCheckout'))
  assert.equal(calls.length, 1)
  const [{ type, data }] = calls
  assert.equal(type, 'reassign')
  assert.equal(data.expectedOwner, target.missionVersion)
  assert.equal(data.worker, target.id)
  assert.equal(data.moveCommit, undefined)
  assert.deepEqual(data.moveNote, { attempt: attempt.id, remaining: text.trim() })
  assert.equal(
    data.reviewedOutcomes,
    moveOutcomes(p, task, target.id, target.missionVersion, 'reassign').review,
  )

  // The isolated panel stays mounted after the mock submit.
  target.role = 'Reviewer'
  await show()
  await select.selectOption(other.id)
  assert.equal(await saved.count(), 0)
  assert.doesNotMatch(await page.locator('.rd').innerText(), /Confirm publication/)
  await select.selectOption(target.id)
  assert.equal(await saved.count(), 0)
  await page.getByText('Add continuation note', { exact: true }).click()
  await remaining.fill('For this attempt only')
  target.role = 'Writer'
  await show()
  task.attempts.push({ ...attempt, id: 'new', turn: 'new' })
  await show()
  await select.selectOption(target.id)
  assert.equal(await saved.count(), 0)
  assert.doesNotMatch(await page.locator('.rd').innerText(), /For this attempt only/)
  await page.getByText('Add continuation note', { exact: true }).click()
  assert.equal(await remaining.inputValue(), '')
  await remaining.fill('Discard this note')
  target.role = 'Designer'
  await show()
  await select.selectOption(target.id)
  await button('Discard draft').press('Enter')
  assert.equal(await saved.count(), 0)
  assert.equal(await confirm.isChecked(), false)
  await confirm.check()
  assert.ok(await submit.isEnabled())
  assert.deepEqual(errors, [])
})
