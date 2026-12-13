import assert from 'node:assert/strict'
import test from 'node:test'
import { assignmentVersion } from '../server/assignment-version.mjs'
import { briefReceipt, updateBrief } from '../server/project-brief.mjs'
import { detailsPage } from './helpers/details-page.mjs'

const labels = {
  pause: 'Pause if shared guidance changes',
  review: 'Review shared guidance',
  confirm: 'Confirm current guidance',
}

function fixture(status) {
  const task = {
    id: 'guide',
    title: 'Publish guide',
    worker: 'Ada',
    status,
    at: 1,
    deps: [],
    attempts:
      status === 'queued'
        ? []
        : [{ id: 'source', worker: 'Ada', status, startedAt: 2, endedAt: 3, cwd: '/fixture' }],
  }
  task.assignmentVersion = assignmentVersion(task)
  return {
    id: 'docs-' + status,
    name: 'Docs',
    cwd: '/fixture',
    branch: 'main',
    workers: ['Ada', 'Ben'].map((name, skin) => ({
      id: name,
      name,
      skin,
      role: 'Editor',
      missionVersion: name + '-profile',
      chat: [],
    })),
    tasks: [task],
    issues: [],
    messages: [],
    events: [],
    brief: { goals: 'Original plan', constraints: 'Offline', conventions: '' },
    notes: [
      { id: 'api', decision: true, text: 'Use UTC', revision: 1, at: 1 },
      { id: 'finding', text: 'Private finding', at: 2 },
    ],
  }
}

async function panel(t) {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  t.after(() => assert.deepEqual(errors, []))
  await page.locator('.shade').evaluate((el) => (el.className = 'shade panel-task'))
  const show = (p) =>
    page.evaluate(
      (args) => window.show(args),
      [p, { kind: 'task', id: 'guide' }, { online: true, signedIn: true, projects: [p] }],
    )
  const events = () => page.evaluate(() => window.events.splice(0))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const pause = page.getByRole('checkbox', { name: labels.pause })
  async function preview(p, edit = false) {
    await show(p)
    await button(edit ? 'Edit' : 'Reassign').click()
    await page.getByRole('combobox', { name: edit ? /^Assign to/ : 'Reassign to' }).selectOption('Ben')
    assert.ok(await pause.isHidden())
    await page.getByText('Preview shared brief and decisions', { exact: true }).press('Enter')
    await page.getByRole('region', { name: 'Shared project context' }).waitFor()
  }
  return { page, show, events, button, pause, preview }
}

function reassign(p) {
  const [task] = p.tasks
  return {
    id: task.id,
    worker: 'Ben',
    expectedWorker: 'Ada',
    expectedStatus: task.status,
    expectedTurnId: null,
    expectedAssignmentVersion: task.assignmentVersion,
    expectedOwner: 'Ben-profile',
    expectedMoveBrief: briefReceipt(p),
  }
}

test('queued Reassign and failed Edit previews offer no next-attempt pause', async (t) => {
  const ui = await panel(t)
  if (!ui) return
  await ui.preview(fixture('queued'))
  assert.ok(await ui.pause.isHidden())
  await ui.preview(fixture('failed'), true)
  assert.ok(await ui.pause.isHidden())
  assert.deepEqual(await ui.events(), [])
})

test('previewing alone does not add a move note or pause the receiving agent', async (t) => {
  const ui = await panel(t)
  if (!ui) return
  const p = fixture('failed')
  await ui.preview(p)
  assert.deepEqual(await ui.events(), [])
  await ui.button('Reassign task').click()
  assert.deepEqual(await ui.events(), [{ type: 'reassign', data: reassign(p) }])
})

for (const [status, hold, remaining] of [
  ['failed', true],
  ['interrupted', true, 'Test the guide'],
  ['interrupted', false, 'Test the guide'],
]) {
  test(
    status + ' Reassign sends the reviewed receipt with ' + (hold ? 'a hold' : 'the hold cleared'),
    async (t) => {
      const ui = await panel(t)
      if (!ui) return
      const { pause, button, page, events } = ui
      const p = fixture(status)
      await ui.preview(p)
      assert.ok(await pause.isVisible())
      assert.equal(await pause.isChecked(), false)
      await pause.press('Space')
      assert.ok(await pause.isChecked())
      if (remaining) {
        await page.getByText('Add continuation note', { exact: true }).click()
        await page.getByLabel('Remaining work').fill(remaining)
      }
      if (!hold) await pause.uncheck()
      const moveNote = {
        attempt: 'source',
        ...(hold && { holdForBrief: true }),
        ...(remaining && { remaining }),
      }
      assert.deepEqual(await events(), [])
      await button('Reassign task').click()
      assert.deepEqual(await events(), [{ type: 'reassign', data: { ...reassign(p), moveNote } }])
    },
  )
}

test('a held move requires fresh review when only a decision changes during confirmation', async (t) => {
  const ui = await panel(t)
  if (!ui) return
  const { page, show, events, button } = ui
  const p = fixture('interrupted')
  const [task] = p.tasks
  task.worker = 'Ben'
  task.status = 'queued'
  task.moveNote = {
    attempt: 'source',
    worker: 'Ben',
    holdForBrief: true,
    previewMatched: true,
    atMove: briefReceipt(p),
  }
  task.assignmentVersion = assignmentVersion(task)
  await page.setViewportSize({ width: 320, height: 640 })
  const review = page.getByText(labels.review, { exact: true })
  const confirm = button(labels.confirm)
  await show(p)
  assert.ok(await confirm.isHidden())
  updateBrief(p, { ...p.brief, expectedRevision: 1, goals: 'Updated plan' }, 4)
  task.status = 'waiting'
  p.issues.push({
    id: 'move-brief:' + task.id,
    kind: 'decision change',
    worker: task.worker,
    task: task.id,
    at: 4,
    title: 'Shared guidance changed',
    reason: 'Review the current guidance.',
  })
  await show(p)
  assert.ok(await review.isVisible())
  assert.ok(await confirm.isHidden())
  await review.press('Enter')
  await page.getByText('Updated plan', { exact: true }).waitFor()
  assert.deepEqual(await events(), [])

  // A key pressed against an earlier receipt cannot confirm its replacement.
  assert.ok(await confirm.isEnabled())
  await confirm.focus()
  await page.keyboard.down('Space')
  const [old] = p.notes
  p.notes[0] = {
    ...old,
    revision: 2,
    text: 'Use ISO dates',
    updatedAt: 5,
    history: [{ revision: 1, text: old.text, at: old.at }],
  }
  await show(p)
  await page.keyboard.up('Space')
  assert.deepEqual(await events(), [])
  assert.ok((await confirm.isHidden()) || (await confirm.isDisabled()))
  await review.press('Enter')
  assert.match(await page.locator('.modal').innerText(), /Use ISO dates/)
  const history = page.getByText('Compare with previous guidance', { exact: true })
  await history.press('Enter')
  const oldContext = history.locator('..')
  assert.match(await oldContext.innerText(), /Original plan[\s\S]*Previously v1[\s\S]*Use UTC/)
  assert.doesNotMatch(await oldContext.innerText(), /Private finding|Use ISO dates|Updated plan/)
  assert.ok(await page.locator('.modal').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await history.press('Space')
  assert.equal(await page.getByText('Private finding').count(), 0)
  assert.deepEqual(await events(), [])
  await confirm.press('Enter')
  assert.deepEqual(await events(), [
    {
      type: 'confirmMoveBrief',
      data: {
        task: task.id,
        worker: 'Ben',
        expectedAssignmentVersion: task.assignmentVersion,
        expectedOwner: 'Ben-profile',
        brief: { revision: 2, decisions: [{ id: 'api', revision: 2 }] },
      },
    },
  ])

  // Confirmation advances the guard without replacing the original receipt.
  task.moveNote.confirmedBrief = briefReceipt(p)
  task.assignmentVersion = assignmentVersion(task)
  task.status = 'queued'
  p.issues = []
  await show(p)
  assert.ok(await confirm.isHidden())
  assert.deepEqual(await events(), [])
})
