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

async function setup(t) {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 568 })
  await page.locator('.shade').evaluate((el) => (el.className = 'shade panel-task'))
  const show = (p = project, accounts = [personal, studio]) =>
    page.evaluate(
      (args) => window.show(args),
      [p, { kind: 'task', id: task.id }, { ...personal, accounts, projects: [p] }],
    )
  const events = () => page.evaluate(() => window.events.splice(0))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const review = page.getByRole('region', { name: 'Reassignment review' })
  t.after(() => assert.deepEqual(errors, []))
  return { page, show, events, button, review }
}

const updated = { ...target, missionVersion: 'c'.repeat(64), branch: 'codex/docs-v2' }
const changed = { ...project, workers: project.workers.map((w) => (w.id === target.id ? updated : w)) }

test('reassignment previews just the changed boundaries and submits only the selected, reviewed destination', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { page, show, events, button, review } = ui
  const select = page.getByRole('combobox', { name: 'Reassign to' })
  const submit = button('Reassign task')
  await show()
  await button('Reassign').press('Enter')
  await select.waitFor()
  assert.equal(await select.evaluate((el) => el === document.activeElement), true)
  assert.equal(
    await select.evaluate((el) => {
      const rect = el.getBoundingClientRect()
      const body = el.closest('.rd-body').getBoundingClientRect()
      return rect.top >= Math.max(0, body.top) && rect.bottom <= Math.min(window.innerHeight, body.bottom)
    }),
    true,
  )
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
})

test('Edit keeps entered changes but requires a fresh choice when the destination changes', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { page, show, events, button, review } = ui
  const select = page.getByRole('combobox', { name: /^Assign to/ })
  const goal = page.locator('[name=title]')
  const expected = page.locator('[name=expected]')
  const save = button('Save changes')
  const stopped = {
    ...task,
    status: 'interrupted',
    attempts: [{ ...task.attempts[0], status: 'interrupted', endedAt: 5 }],
    requireCheck: false,
  }
  const edit = (p) =>
    show({
      ...p,
      workers: p.workers.map((w) => ({ ...w, run: undefined })),
      tasks: [stopped],
    })
  await edit(project)
  await button('Edit').click()
  assert.equal(await select.inputValue(), task.worker)
  await goal.fill('Include the SDK example')
  await select.selectOption(peer.id)
  assert.equal(await review.count(), 0)
  await select.selectOption(target.id)
  assert.match(await review.innerText(), /Different accounts.*Different checkouts/)
  assert.match(await review.innerText(), /Bea.*Studio.*codex\/docs/s)
  assert.match(await review.innerText(), /Choose Resume/)
  assert.match(await review.innerText(), /expected result.*1 required decision \(v2\)/)
  await expected.fill('')
  assert.doesNotMatch(await review.innerText(), /expected result/)
  assert.equal(await button('Review run history').count(), 0)
  assert.equal(await save.isEnabled(), true)
  await edit(changed)
  assert.equal(await select.inputValue(), '')
  assert.equal(await save.isDisabled(), true)
  assert.equal(await review.count(), 0)
  assert.equal(await page.getByText('The destination changed. Choose an agent again.').count(), 1)
  assert.equal(await goal.inputValue(), 'Include the SDK example')
  await edit(project)
  assert.equal(await save.isDisabled(), true)
  await edit(changed)
  await select.selectOption(target.id)
  assert.ok((await review.innerText()).includes(updated.branch))
  assert.deepEqual(await events(), [])
  await save.press('Enter')
  const calls = await events()
  assert.equal(calls.length, 1)
  const [{ type, data }] = calls
  assert.equal(type, 'editTask')
  assert.equal(data.id, task.id)
  assert.equal(data.title, 'Include the SDK example')
  assert.equal(data.expected, '')
  assert.equal(data.worker, target.id)
  assert.equal(data.expectedOwner, updated.missionVersion)
  assert.equal(data.expectedAssignmentVersion, task.assignmentVersion)
  assert.deepEqual(data.expectedDecisionRefs, task.decisionRefs)
})

for (const editing of [false, true]) {
  test(
    (editing ? 'Edit' : 'Reassign') + ' previews only unanswered task questions before an owner change',
    async (t) => {
      const ui = await setup(t)
      if (!ui) return
      const { page, show, button, events } = ui
      const p = structuredClone(project)
      delete p.workers[0].run
      p.workers.at(-1).name = peer.name
      const [assignment] = p.tasks
      Object.assign(assignment, { status: 'queued', attempts: [], requireCheck: false })
      const question = {
        id: 'ask-near',
        task: task.id,
        kind: 'question',
        from: task.worker,
        to: peer.id,
        text: 'Private release question',
        at: 2,
        state: 'sent',
      }
      p.messages = [
        question,
        { ...question, id: 'answered', state: 'acted', actedAt: 4 },
        { ...question, id: 'dismissed', dismissed: true },
        { ...question, id: 'other', task: 'different' },
      ]
      await show(p)
      await button(editing ? 'Edit' : 'Reassign').press('Enter')
      const picker = page.getByRole('combobox', { name: editing ? /^Assign to/ : 'Reassign to' })
      const warning = page.getByText(/Moving this task dismisses/)
      const requests = page.getByText('Moving this task closes open task requests.', { exact: true })
      const near = button('Open question for Lee (near)')
      const far = button('Open question for Lee (far)')
      await picker.selectOption(peer.id)
      assert.ok(
        await page
          .getByText('Moving this task dismisses 1 unanswered question.', { exact: true })
          .isVisible(),
      )
      assert.equal(await requests.count(), 0)
      assert.equal(await near.getAttribute('type'), 'button')
      await near.press('Enter')
      assert.deepEqual(await events(), [{ kind: 'message', id: question.id, returnToMove: true }])

      // Neither a replacement with the same label nor an ambiguous ID is safe to open.
      await near.focus()
      await page.keyboard.down('Space')
      question.id = 'replacement'
      await show(p)
      await page.keyboard.up('Space')
      assert.deepEqual(await events(), [])
      p.messages.push({ ...question })
      await show(p)
      assert.equal(await near.count(), 0)
      p.messages.pop()
      await show({ ...p, activityStale: true })
      assert.ok(await warning.isVisible())
      assert.equal(await near.count(), 0)

      await picker.selectOption(target.id)
      p.messages.unshift({ ...question, id: 'ask-far', to: target.id, state: 'received', receivedAt: 3 })
      p.issues.push({
        id: 'gate',
        kind: 'question',
        worker: task.worker,
        task: task.id,
        title: 'Confirm release',
        at: 4,
      })
      await show(p)
      assert.ok(
        await page
          .getByText('Moving this task dismisses 2 unanswered questions.', { exact: true })
          .isVisible(),
      )
      assert.ok(await requests.isVisible())
      assert.ok(await near.isVisible())
      assert.equal(await far.getAttribute('type'), 'button')
      await far.press('Space')
      assert.deepEqual(await events(), [{ kind: 'message', id: 'ask-far', returnToMove: true }])
      await picker.selectOption(task.worker)
      assert.equal(await warning.count(), 0)
      assert.equal(await requests.count(), 0)
      assert.equal(await far.count(), 0)
      await picker.selectOption(peer.id)
      assert.ok(await requests.isVisible())
      assert.equal(await page.getByRole('checkbox', { name: /dismiss|unanswered/i }).count(), 0)
      await button(editing ? 'Save changes' : 'Reassign task').press('Enter')
      const sent = await events()
      assert.equal(sent.length, 1)
      const [{ type, data }] = sent
      assert.equal(type, editing ? 'editTask' : 'reassign')
      assert.equal(data.worker, peer.id)
      assert.doesNotMatch(JSON.stringify(data), /dismiss|question|ask-far|replacement/i)
    },
  )
}
