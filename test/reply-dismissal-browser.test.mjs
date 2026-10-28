import assert from 'node:assert/strict'
import test from 'node:test'
import { makeProject } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'

function pair(sender, at) {
  const question = {
    id: 'ask-' + sender,
    kind: 'question',
    from: 'author',
    to: sender,
    task: 'guide',
    text: 'Private question ' + sender,
    state: 'acted',
    at,
    receivedAt: at + 1,
    actedAt: at + 2,
    result: 'Private answer ' + sender,
  }
  const reply = {
    id: 'reply-' + sender,
    kind: 'message',
    from: sender,
    to: 'author',
    text: question.result,
    state: 'sent',
    at: question.actedAt,
    replyTo: question.id,
    resume: question.task,
  }
  return [reply, question]
}

async function setup(t, editing = false, initialTurn) {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  t.after(() => assert.deepEqual(errors, []))
  await page.setViewportSize({ width: 320, height: 640 })
  await page.locator('.shade').evaluate((el) => (el.className = 'shade panel-task'))
  const p = makeProject('Docs', '/fixture', 'main')
  p.workers = ['author', 'build', 'editor'].map((id, skin) => ({
    id,
    name: skin ? 'Sky' : 'Ada',
    role: 'Engineer',
    skin,
    missionVersion: id + '-profile',
    chat: [],
  }))
  const task = {
    id: 'guide',
    title: 'Publish guide',
    worker: 'author',
    at: 1,
    deps: [],
    status: 'queued',
    assignmentVersion: 'v1',
    pendingReplyVersion: 'a'.repeat(64),
  }
  p.tasks = [task]
  if (initialTurn) startTurn(p, task, initialTurn, 3)
  p.messages = pair('build', 2)
  const show = () =>
    page.evaluate(
      (p) => window.show([p, { kind: 'task', id: 'guide' }, { projects: [p], online: true, signedIn: true }]),
      p,
    )
  const button = (name) => page.getByRole('button', { name, exact: true })
  const picker = page.getByRole('combobox', { name: editing ? /^Assign to/ : 'Reassign to' })
  const confirm = page.getByRole('checkbox', {
    name: 'Dismiss pending replies when moving this task',
    exact: true,
  })
  const save = button(editing ? 'Save changes' : 'Reassign task')
  const events = () => page.evaluate(() => window.events.splice(0))
  await show()
  await button(editing ? 'Edit' : 'Reassign').press('Enter')
  return { page, p, task, show, button, picker, confirm, save, events }
}

for (const editing of [false, true]) {
  test(
    (editing ? 'Edit' : 'Reassign') + ' requires fresh consent for the exact recipient and pending answers',
    async (t) => {
      const ui = await setup(t, editing)
      if (!ui) return
      const { page, p, task, show, picker, confirm, save, events } = ui
      assert.equal(await confirm.count(), 0)
      if (editing) await page.locator('[name=title]').fill('Edited guide')
      await picker.selectOption('build')
      async function blocked() {
        assert.ok(await confirm.isVisible())
        assert.equal(await confirm.isChecked(), false)
        assert.ok(await save.isDisabled())
        if (editing) await page.locator('.rd-form').evaluate((form) => form.requestSubmit())
        assert.deepEqual(await events(), [])
      }
      await blocked()
      await page.getByText(/Moving back won’t restore delivery/).waitFor()
      await page.getByText('Review pending replies', { exact: true }).press('Enter')
      assert.equal(await page.getByText(/one attempt only/).count(), 0)
      await page.getByText(/^Preview reply from/).press('Enter')
      await page.getByRole('textbox', { name: /^Reply from/ }).waitFor()
      await blocked()
      await confirm.press('Space')
      assert.ok(await save.isEnabled())
      await picker.selectOption('editor')
      assert.equal(await page.getByRole('textbox', { name: /^Reply from/ }).count(), 0)
      await blocked()

      // A held Space started on one answer must not dismiss a newly returned one.
      await confirm.focus()
      await page.keyboard.down('Space')
      p.messages.unshift(...pair('editor', 6))
      task.pendingReplyVersion = 'b'.repeat(64)
      await show()
      await page.keyboard.up('Space')
      await blocked()
      await confirm.press('Space')
      await show()
      assert.ok(await save.isEnabled())
      task.pendingReplyVersion = 'c'.repeat(64)
      await show()
      await blocked()
      await confirm.press('Space')
      assert.deepEqual(await events(), [])
      await save.press('Enter')
      const sent = await events()
      assert.equal(sent.length, 1)
      const [{ type, data }] = sent
      assert.equal(type, editing ? 'editTask' : 'reassign')
      assert.equal(data.id, task.id)
      assert.equal(data.worker, 'editor')
      assert.equal(data.expectedOwner, 'editor-profile')
      assert.equal(data.expectedReplyDismissal, task.pendingReplyVersion)
      if (editing) assert.equal(data.title, 'Edited guide')
      assert.doesNotMatch(JSON.stringify(data), /Private|ask-|reply-/)
    },
  )
}

test('review links distinguish senders, reject ambiguity and never dismiss on cancel', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { page, p, task, show, button, picker, confirm, save, events } = ui
  p.messages.unshift(...pair('editor', 6))
  task.pendingReplyVersion = 'b'.repeat(64)
  await show()
  await picker.selectOption('editor')
  const summary = page.locator('summary').filter({ hasText: 'Review pending replies' })
  await summary.press('Enter')
  const details = summary.locator('..')
  const links = details.getByRole('button', { name: /^Open reply/ })
  await links.nth(1).waitFor()
  assert.match(await details.innerText(), /Sky \(editor\)/)
  assert.match(await details.innerText(), /Sky \(build\)/)
  assert.ok(
    await details.evaluate(
      (el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth,
    ),
  )
  await details.getByRole('button', { name: /^Open reply.*editor/ }).press('Enter')
  assert.deepEqual(await events(), [{ kind: 'message', id: 'reply-editor', returnToMove: true }])
  assert.ok(await save.isDisabled())
  // Duplicate the question ID so this sender's reply can no longer be verified.
  p.messages.push({ ...p.messages[1] })
  task.pendingReplyVersion = 'c'.repeat(64)
  await show()
  if (!(await details.evaluate((el) => el.open))) await summary.press('Enter')
  assert.equal(await details.getByRole('button', { name: /^Open reply.*editor/ }).count(), 0)
  assert.equal(
    await details
      .locator('summary')
      .filter({ hasText: /Preview reply.*editor/ })
      .count(),
    0,
  )
  p.messages.pop()
  task.pendingReplyVersion = 'b'.repeat(64)
  await show()
  await confirm.check()
  await button('Keep assignee').press('Enter')
  await button('Reassign').press('Enter')
  await picker.selectOption('editor')
  assert.equal(await confirm.isChecked(), false)
  assert.ok(await save.isDisabled())
  assert.deepEqual(await events(), [])
})

test('returning to the original owner saves edits without dismissing answers', async (t) => {
  const ui = await setup(t, true)
  if (!ui) return
  const { page, picker, confirm, save, events } = ui
  await picker.selectOption('editor')
  await confirm.check()
  await picker.selectOption('author')
  assert.equal(await confirm.count(), 0)
  await page.locator('[name=title]').fill('Keep with author')
  await save.press('Enter')
  const sent = await events()
  assert.equal(sent.length, 1)
  assert.equal(sent[0].type, 'editTask')
  assert.equal(sent[0].data.worker, 'author')
  assert.ok(!('expectedReplyDismissal' in sent[0].data))
})

function startTurn(p, task, turn, startedAt) {
  const key = 'run-' + turn
  p.workers[0].run = { task: task.id, key, turn }
  task.status = 'working'
  task.attempts ??= []
  task.attempts.push({ id: key, turn, worker: task.worker, cwd: p.cwd, startedAt, status: 'working' })
}

test('moving live work requires fresh dismissal consent for the replacement turn even with identical replies', async (t) => {
  const ui = await setup(t, false, 'first')
  if (!ui) return
  const { page, p, task, show, button, picker, confirm, save, events } = ui
  await picker.selectOption('editor')
  assert.ok(await save.isDisabled())
  await confirm.press('Space')
  assert.ok(await save.isEnabled())

  // The assignment and reply set are unchanged. A different turn would now be interrupted.
  await save.focus()
  await page.keyboard.down('Space')
  Object.assign(task.attempts[0], { status: 'interrupted', endedAt: 5 })
  startTurn(p, task, 'second', 6)
  await show()
  await page.keyboard.up('Space')
  await page.getByText('The assignment changed. Review it again.').waitFor()
  assert.deepEqual(await events(), [])

  await button('Reassign').press('Enter')
  await picker.selectOption('editor')
  assert.equal(await confirm.isChecked(), false)
  assert.ok(await save.isDisabled())
  await confirm.press('Space')
  assert.deepEqual(await events(), [])
  await save.press('Enter')
  assert.deepEqual(await events(), [
    {
      type: 'reassign',
      data: {
        id: task.id,
        worker: 'editor',
        expectedOwner: 'editor-profile',
        expectedWorker: task.worker,
        expectedStatus: 'working',
        expectedTurnId: 'second',
        expectedAssignmentVersion: task.assignmentVersion,
        expectedReplyDismissal: task.pendingReplyVersion,
      },
    },
  ])
})

test('only the reviewed answer opens as selectable plain text, and replacement closes it', async (t) => {
  const ui = await setup(t, false, 'first')
  if (!ui) return
  const { page, p, task, show, button, picker, confirm, events } = ui
  await button('Keep assignee').press('Enter')
  delete p.workers[0].run
  task.status = 'interrupted'
  Object.assign(task.attempts[0], { status: task.status, endedAt: 5 })
  const [reply, question] = p.messages
  reply.createdByUser = true
  reply.text = question.result = 'Use **version 17**.\n  Keep spacing ✓ ' + 'x'.repeat(170)
  await show()
  await button('Reassign').press('Enter')
  await picker.selectOption('editor')
  await page.getByText('Review pending replies', { exact: true }).press('Enter')
  await page.getByText(/one attempt only.*Remaining work/).waitFor()
  const preview = page.getByText('Preview reply from you', { exact: true })
  const answer = page.getByRole('textbox', { name: 'Reply from you', exact: true })
  assert.equal(await answer.count(), 0)
  await preview.press('Enter')
  assert.equal(await answer.inputValue(), reply.text)
  assert.ok(await answer.evaluate((el) => el.readOnly && el.getBoundingClientRect().right <= innerWidth))
  await answer.selectText()
  assert.equal(await answer.evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd)), reply.text)
  assert.ok(await button('Open reply from you').isVisible())
  assert.equal(await confirm.isChecked(), false)
  assert.equal(
    await page.getByRole('textbox', { name: 'Remaining work', includeHidden: true }).inputValue(),
    '',
  )
  reply.text = question.result = 'Replacement answer'
  task.pendingReplyVersion = 'b'.repeat(64)
  await show()
  assert.equal(await answer.count(), 0)
  await preview.press('Enter')
  assert.equal(await answer.inputValue(), reply.text)
  p.activityStale = true
  await show()
  assert.equal(await answer.count(), 0)
  assert.equal(await preview.count(), 0)
  assert.deepEqual(await events(), [])
})
