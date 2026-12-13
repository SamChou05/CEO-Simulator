import assert from 'node:assert/strict'
import test from 'node:test'
import { formatMoveNote, reviewedMoveNote } from '../server/move-note.mjs'
import { detailsPage } from './helpers/details-page.mjs'

const personal = { id: 'default', name: 'Personal', online: true, signedIn: true }
const studio = { ...personal, id: 'studio', name: 'Studio' }
const peer = { id: 'peer', name: 'Rio', role: 'Engineer', skin: 1, chat: [], missionVersion: 'a'.repeat(64) }
const target = { ...peer, id: 'target', name: 'Bea', accountId: studio.id, missionVersion: 'b'.repeat(64) }
const owner = {
  ...peer,
  id: 'source',
  name: 'Ada',
  chat: [{ id: 'chat', role: 'assistant', text: 'Private reply', at: 2 }],
}
const p = {
  id: 'p',
  name: 'Docs',
  cwd: '/docs',
  branch: 'main',
  workers: [owner, peer, target],
  notes: [],
  messages: [],
  issues: [],
  events: [],
}
const prior = {
  id: 'prior',
  worker: owner.id,
  cwd: p.cwd,
  startedAt: 2,
  endedAt: 3,
  status: 'failed',
  shared: true,
}
function task(id, status = 'interrupted') {
  const latest = { ...prior, id: 'latest', startedAt: 4, endedAt: 5, status }
  return {
    id,
    worker: owner.id,
    at: 1,
    title: 'Publish docs',
    assignmentVersion: 'v1',
    status,
    context: 'Document export formats',
    expected: 'Updated examples',
    deps: [],
    attempts: [prior, latest],
  }
}

test('continuation notes in Reassign', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 568 })
  await page.locator('.shade').evaluate((el) => (el.className = 'shade panel-task'))
  const show = (assignment, changes = {}) => {
    const project = { ...p, ...changes, tasks: [assignment] }
    const snapshot = { ...personal, accounts: [personal, studio], projects: [project] }
    return page.evaluate(
      (args) => window.show(args),
      [project, { kind: 'task', id: assignment.id }, snapshot],
    )
  }
  const events = () => page.evaluate(() => window.events.splice(0))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const select = page.getByRole('combobox', { name: 'Reassign to' })
  const disclosure = page.locator('summary').filter({ hasText: /continuation note/i })
  const preview = page.getByRole('region', { name: 'Continuation note preview' })
  const completed = page.getByRole('textbox', { name: /Completed work/ })
  const remaining = page.getByRole('textbox', { name: /Remaining work/ })
  const caution = page.getByRole('textbox', { name: /Cautions/ })
  async function choose() {
    await button('Reassign').click()
    assert.equal(await disclosure.count(), 0)
    await select.selectOption(target.id)
  }
  async function blankNote() {
    assert.equal(await preview.count(), 0)
    if (!(await completed.isVisible())) await disclosure.click()
    for (const field of [completed, remaining, caution]) assert.equal(await field.inputValue(), '')
  }
  async function submit() {
    assert.deepEqual(await events(), [])
    await button('Reassign task').click()
    const calls = await events()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].type, 'reassign')
    return calls[0].data
  }

  await t.test('the preview remains visible when collapsed and only the reviewed text is sent', async () => {
    const assignment = task('with-note')
    await show(assignment)
    await choose()
    await blankNote()
    for (const field of [completed, remaining, caution])
      assert.equal(await field.evaluate((el) => el.maxLength), 2000)
    const note = {
      attempt: 'latest',
      completed: 'Validated CSV export.',
      remaining: 'Add one example.\nRun the docs tests.',
      caution: 'Do not regenerate ' + 'export-'.repeat(20) + '.csv',
    }
    await completed.fill('  ' + note.completed)
    await remaining.fill(note.remaining + '   ')
    await caution.fill(note.caution)
    await show(assignment, { workers: [owner, { ...peer, name: 'Updated peer' }, target] })
    await disclosure.click()
    assert.equal(await completed.isVisible(), false)
    const text = await preview.innerText()
    assert.doesNotMatch(text, /Private reply|Document export formats/)
    assert.ok(await preview.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    const sent = await submit()
    assert.deepEqual(sent, {
      id: assignment.id,
      worker: target.id,
      expectedOwner: target.missionVersion,
      expectedAssignmentVersion: assignment.assignmentVersion,
      expectedWorker: owner.id,
      expectedStatus: assignment.status,
      expectedTurnId: null,
      moveNote: note,
    })
    const accepted = reviewedMoveNote(p, assignment, sent)
    assert.ok(text.includes(formatMoveNote(accepted)), text)
  })

  await t.test('the note identifies its exact recipient beside submit after a roster reorder', async () => {
    const assignment = task('twins')
    const name = 'Review' + 'er'.repeat(28)
    const east = { ...target, name, id: 'east-123456' }
    const west = { ...peer, name, id: 'west-123456' }
    const warning = page.getByText('Switching agents will clear the text you entered.')
    const send = button('Reassign task')
    const label = page.getByText('Note for ' + name + ' · ' + east.id, { exact: true })
    await show(assignment, { workers: [owner, east, west] })
    await button('Reassign').click()
    await select.selectOption(east.id)
    await blankNote()
    assert.equal(await warning.count(), 0)
    assert.equal(await label.count(), 0)
    const text = 'Confirm the release. '.repeat(80).trim()
    await remaining.fill(text)
    await show(assignment, { workers: [west, owner, east] })
    assert.ok(await remaining.evaluate((el) => document.activeElement === el))
    assert.equal(await remaining.inputValue(), text)
    assert.ok(await warning.isVisible())
    await disclosure.press('Enter')
    assert.ok(await warning.isVisible())
    await preview.locator('.rd-copy').focus()
    await page.keyboard.press('Tab')
    assert.ok(await send.evaluate((el) => document.activeElement === el))
    assert.equal(await send.getAttribute('aria-describedby'), await label.getAttribute('id'))
    assert.ok(
      await label.evaluate((el) => {
        const body = el.closest('.rd-body')
        const pane = body.getBoundingClientRect()
        const bounds = el.getBoundingClientRect()
        const action = el.nextElementSibling.getBoundingClientRect()
        return (
          body.scrollWidth <= body.clientWidth + 1 &&
          bounds.top >= Math.max(0, pane.top) &&
          bounds.bottom <= action.top &&
          action.bottom <= Math.min(innerHeight, pane.bottom) + 1
        )
      }),
    )
    assert.deepEqual(await events(), [])
    await page.keyboard.press('Enter')
    const calls = await events()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].data.worker, east.id)
    assert.equal(calls[0].data.expectedOwner, east.missionVersion)
    assert.deepEqual(calls[0].data.moveNote, { attempt: 'latest', remaining: text })
    await select.selectOption(west.id)
    await blankNote()
    assert.equal(await warning.count(), 0)
    assert.equal(await send.getAttribute('aria-describedby'), null)
  })

  await t.test(
    'switching agents, keeping the old owner or retrying a failed task clears the prior note',
    async () => {
      const failed = task('retry', 'failed')
      await show(failed)
      await choose()
      await blankNote()
      await completed.fill('Only for Bea')
      await select.selectOption(peer.id)
      await blankNote()
      await remaining.fill('Only for Rio')
      await button('Keep assignee').click()
      await choose()
      await blankNote()
      await caution.fill('No longer current')
      const retry = { ...prior, id: 'retry-2', startedAt: 6, endedAt: 7 }
      await show({ ...failed, attempts: [...failed.attempts, retry] })
      assert.equal(await select.inputValue(), target.id)
      await blankNote()
      await completed.fill('   ')
      await remaining.fill('  Check the build  ')
      const data = await submit()
      assert.equal(data.worker, target.id)
      assert.deepEqual(data.moveNote, { attempt: retry.id, remaining: 'Check the build' })
    },
  )

  await t.test(
    'a changed assignment or explicit removal leaves no hidden note on a normal move',
    async () => {
      const first = task('updated')
      await show(first)
      await choose()
      await blankNote()
      await remaining.fill('Old request')
      const changed = { ...target, missionVersion: 'c'.repeat(64) }
      await show(first, { workers: [owner, peer, changed] })
      assert.equal(await select.inputValue(), '')
      assert.equal(await preview.count(), 0)
      await show(first)
      await select.selectOption(target.id)
      await blankNote()
      await completed.fill('Original assignment')
      await show({ ...first, assignmentVersion: 'v2', title: 'Revised docs' })
      assert.equal(await button('Reassign task').count(), 0)
      await choose()
      await blankNote()
      await caution.fill('No longer relevant')
      await disclosure.click()
      await button('Remove note').click()
      await blankNote()
      const data = await submit()
      assert.equal(data.expectedAssignmentVersion, 'v2')
      assert.equal(Object.hasOwn(data, 'moveNote'), false)
    },
  )

  await t.test('unrelated attempts and ineligible work cannot offer a continuation note', async () => {
    const stopped = task('stopped')
    for (const [assignment, changes] of [
      [{ ...stopped, id: 'missing', attempts: [] }],
      [{ ...stopped, id: 'duplicate', attempts: [prior, { ...prior, startedAt: 4, endedAt: 5 }] }],
      [{ ...stopped, id: 'other', attempts: [prior, { ...prior, id: 'different', worker: peer.id }] }],
      [
        { ...stopped, id: 'active' },
        { workers: [{ ...owner, run: { task: 'active', turn: 'current' } }, peer, target] },
      ],
      [
        { ...stopped, id: 'plan', planOnly: true },
        {
          workers: [
            { ...owner, lead: true },
            { ...target, lead: true },
          ],
        },
      ],
      [{ ...stopped, id: 'unversioned', assignmentVersion: undefined }],
      [{ ...stopped, id: 'unpinned' }, { workers: [owner, peer, { ...target, missionVersion: undefined }] }],
      [{ ...stopped, id: 'queued', status: 'queued' }],
      [{ ...stopped, id: 'demo' }, { demo: true }],
    ]) {
      await show(assignment, changes)
      await choose()
      assert.equal(await disclosure.count(), 0, assignment.id)
      assert.equal(await preview.count(), 0, assignment.id)
    }
    assert.deepEqual(await events(), [])
  })

  await t.test('a pending note is readable but never copied when Edit changes the recipient', async () => {
    const moveNote = { attempt: 'latest', worker: target.id, remaining: 'Verify the generated API index.' }
    const queued = { ...task('pending'), worker: target.id, status: 'queued', moveNote }
    const pending = page.getByRole('region', { name: 'Pending continuation note' })
    await show(queued)
    assert.ok((await pending.innerText()).includes(formatMoveNote(moveNote)))
    assert.match(await pending.innerText(), /won’t follow a new owner/i)
    await button('Edit').click()
    assert.ok((await pending.innerText()).includes(formatMoveNote(moveNote)))
    await page.getByRole('combobox', { name: /^Assign to/ }).selectOption(peer.id)
    assert.match(await pending.innerText(), /Saving this change will remove this note/i)
    assert.deepEqual(await events(), [])
    await button('Save changes').click()
    const calls = await events()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].type, 'editTask')
    assert.equal(calls[0].data.worker, peer.id)
    assert.equal(Object.hasOwn(calls[0].data, 'moveNote'), false)
    assert.equal(JSON.stringify(calls[0].data).includes(moveNote.remaining), false)
  })
  assert.deepEqual(errors, [])
})
