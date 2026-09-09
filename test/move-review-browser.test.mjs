import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

const personal = { id: 'default', name: 'Personal', provider: 'codex', online: true, signedIn: true }
const studio = { ...personal, id: 'studio', name: 'Studio' }
const run = { task: 'docs', key: 'run', turn: 'turn' }
const decision = { id: 'api', revision: 2 }
const task = {
  id: run.task,
  title: 'Update docs',
  worker: 'source',
  assignmentVersion: 'v1',
  context: 'Cover the new endpoint',
  expected: 'Working example',
  files: 'README.md',
  status: 'working',
  at: 1,
  deps: [],
  decisionRefs: [decision],
  requireCheck: true,
  attempts: [{ id: run.key, worker: 'source', cwd: '/docs', startedAt: 2, status: 'working', shared: true }],
}
const peer = { id: 'near', name: 'Lee', role: 'Engineer', skin: 1, chat: [], missionVersion: 'a'.repeat(64) }
const isolated = { cwd: '/worktrees/' + 'very-long-directory-'.repeat(6) + 'docs', branch: 'codex/docs' }
const target = {
  ...peer,
  ...isolated,
  id: 'far',
  name: 'Bea',
  accountId: studio.id,
  missionVersion: 'b'.repeat(64),
}
const project = {
  id: 'p',
  name: 'Docs',
  cwd: '/docs',
  branch: 'main',
  workers: [
    { ...peer, id: task.worker, name: 'Ada', run },
    { ...peer, accountId: 'default' },
    { ...peer, id: 'shared', name: 'Rio', accountId: studio.id },
    { ...peer, ...isolated, id: 'isolated', name: 'Kit' },
    target,
  ],
  tasks: [task],
  notes: [{ ...decision, decision: true, text: 'Keep the API compatible.' }],
  issues: [],
  events: [],
  messages: [],
}

test('reassignment previews just the changed boundaries and submits only the selected, reviewed destination', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 740 })
  const show = (p = project, accounts = [personal, studio]) =>
    page.evaluate(
      (args) => window.show(args),
      [p, { kind: 'task', id: task.id }, { ...personal, accounts, projects: [p] }],
    )
  const events = () => page.evaluate(() => window.events.splice(0))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const select = page.getByRole('combobox', { name: 'Reassign to' })
  const review = page.getByRole('region', { name: 'Reassignment review' })
  const submit = button('Reassign task')
  await show()
  await button('Reassign').click()
  assert.equal(await submit.isDisabled(), true)
  await select.selectOption(peer.id)
  assert.equal(await review.count(), 0)
  assert.equal(await submit.isEnabled(), true)

  await select.selectOption('shared')
  assert.match(await review.innerText(), /Shared checkout/)
  assert.match(await review.innerText(), /Different accounts/)
  assert.match(await review.innerText(), /Both agents can see uncommitted changes/)
  await select.selectOption('isolated')
  assert.match(await review.innerText(), /Different checkouts/)
  assert.match(await review.innerText(), /edits stay in the original checkout/)
  assert.doesNotMatch(await review.innerText(), /Different accounts|Studio/)
  await button('Keep assignee').click()
  await button('Reassign').click()
  assert.equal(await select.inputValue(), task.worker)
  assert.equal(await review.count(), 0)
  await select.selectOption(target.id)
  const text = await review.innerText()
  assert.match(text, /Different accounts.*Different checkouts/)
  const [from, to] = await review.locator('dd').allInnerTexts()
  assert.match(from, /Ada.*Personal.*main.*\/docs/s)
  assert.match(to, /Bea.*Studio.*codex\/docs/s)
  assert.ok(to.includes(target.cwd))
  assert.match(text, /Moves with the task.*context.*expected result.*file scope.*1 required decision/s)
  assert.match(text, /Check required again/)
  assert.match(text, /Private conversation and prior permissions stay with the original thread/)
  assert.equal(await review.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true)
  await button('Review run history').click()
  assert.equal(
    await page.locator('details[open] > summary:focus').filter({ hasText: 'Run history' }).count(),
    1,
  )
  assert.deepEqual(await events(), [])

  // Availability can change without changing the reviewed worker.
  for (const [account, label] of [
    [{ ...studio, online: false }, 'Offline'],
    [{ ...studio, signedIn: false }, 'Signed out'],
    [null, 'Account unavailable'],
  ]) {
    await show(project, account ? [personal, account] : [personal])
    const text = await review.innerText()
    assert.ok(text.includes(label), text)
    assert.match(text, /queues until this account is available/)
    assert.equal(text.match(/Personal/g)?.length, 1)
    assert.equal(await select.inputValue(), target.id)
    assert.equal(await submit.isEnabled(), true)
  }

  // Unlike availability, a change to the reviewed worker invalidates its pin.
  const updated = { ...target, missionVersion: 'c'.repeat(64), branch: 'codex/docs-v2' }
  const changed = { ...project, workers: project.workers.map((w) => (w.id === target.id ? updated : w)) }
  await show(changed)
  assert.equal(await select.inputValue(), '')
  assert.equal(await submit.isDisabled(), true)
  assert.equal(await review.count(), 0)
  assert.equal(await page.getByText('The destination changed. Choose an agent again.').count(), 1)
  await show()
  assert.equal(await submit.isDisabled(), true)
  await show(changed)
  await select.selectOption(target.id)
  assert.ok((await review.innerText()).includes(updated.branch))
  assert.deepEqual(await events(), [])
  await submit.click()
  assert.deepEqual(await events(), [
    {
      type: 'reassign',
      data: {
        id: task.id,
        worker: target.id,
        expectedOwner: updated.missionVersion,
        expectedWorker: task.worker,
        expectedAssignmentVersion: task.assignmentVersion,
        expectedStatus: task.status,
        expectedTurnId: run.turn,
      },
    },
  ])
  assert.deepEqual(errors, [])
})
