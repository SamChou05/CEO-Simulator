import assert from 'node:assert/strict'
import test from 'node:test'
import { briefReceipt } from '../server/project-brief.mjs'
import { detailsPage } from './helpers/details-page.mjs'

async function setup(t, editing, issues = []) {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  t.after(() => assert.deepEqual(errors, []))
  await page.setViewportSize({ width: 320, height: 640 })
  const task = {
    id: 'guide',
    title: 'Release guide',
    assignmentVersion: 'v1',
    worker: 'a',
    at: 1,
    status: 'interrupted',
    deps: [],
    attempts: [
      { id: 'first', worker: 'a', startedAt: 2, endedAt: 3, status: 'interrupted', cwd: '/fixture' },
    ],
  }
  const p = {
    id: 'p',
    name: 'Docs',
    cwd: '/fixture',
    branch: 'main',
    tasks: [task],
    events: [],
    messages: [],
    issues,
    workers: ['a', 'b', 'c'].map((id) => ({
      id,
      name: id,
      role: 'Editor',
      skin: 1,
      missionVersion: id,
      chat: [],
    })),
    brief: { goals: 'Private goals', constraints: '', conventions: '' },
    notes: [
      { id: 'api', decision: true, text: 'Private rule', at: 1 },
      { id: 'finding', text: 'Private finding', at: 1 },
    ],
  }
  const show = (changes = {}) =>
    page.evaluate(
      (args) => window.show(args),
      [
        { ...p, ...changes },
        { kind: 'task', id: task.id },
      ],
    )
  const button = (name) => page.getByRole('button', { name, exact: true })
  const recipient = page.getByRole('combobox', { name: editing ? /^Assign to/ : 'Reassign to' })
  const preview = page.getByRole('region', { name: 'Shared project context' })
  const toggle = page.getByText('Preview shared brief and decisions', { exact: true })
  const save = button(editing ? 'Save changes' : 'Reassign task')
  const accept = button('Use latest context')
  const events = () => page.evaluate(() => window.events)
  await show()
  await button(editing ? 'Edit' : 'Reassign').click()
  await recipient.selectOption('b')
  return { p, page, recipient, preview, toggle, save, accept, events, show }
}

test('Reassign retains a collapsed preview and typed note until the latest context is acknowledged', async (t) => {
  const ui = await setup(t, false)
  if (!ui) return
  const { p, page, preview, toggle, save, accept, events, show } = ui
  await page.getByText('Add continuation note').click()
  const remaining = page.getByRole('textbox', { name: 'Remaining work' })
  await remaining.fill('Retest the guide')
  await toggle.press('Enter')
  assert.match(await preview.innerText(), /Private goals/)
  await toggle.press('Space')
  assert.ok(await save.isEnabled())
  p.briefRevision = 2
  p.brief.goals = 'Private edit'
  await show()
  assert.ok(await preview.isHidden())
  assert.ok(await page.getByRole('alert').filter({ hasText: 'Shared context changed' }).isVisible())
  assert.ok(await save.isDisabled())
  await toggle.press('Enter')
  assert.match(await preview.innerText(), /Private edit/)
  assert.ok(await save.isDisabled())
  await accept.focus()
  await page.keyboard.down('Space')
  p.briefRevision = 3
  p.brief.goals = 'Private replacement'
  await show()
  await page.keyboard.up('Space')
  assert.ok(await save.isDisabled(), 'a held key cannot accept the replacement version')
  assert.match(await page.getByRole('alert').innerText(), /Brief v1 → v3/)
  assert.match(await preview.innerText(), /Private replacement/)
  await accept.press('Enter')
  assert.ok(await save.isEnabled())
  assert.equal(await remaining.inputValue(), 'Retest the guide')
  p.notes[0].revision = 2
  p.notes[0].text = 'Private correction'
  await show()
  assert.match(await preview.innerText(), /Private correction/)
  assert.match(await page.getByRole('alert').innerText(), /1 decision update/)
  assert.ok(await save.isDisabled())
  await accept.click()
  await toggle.press('Enter')
  assert.deepEqual(await events(), [])
  await save.click()
  const actions = await events()
  assert.equal(actions.length, 1)
  assert.equal(actions[0].type, 'reassign')
  assert.deepEqual(actions[0].data.expectedMoveBrief, briefReceipt(p))
  assert.equal(actions[0].data.moveNote.remaining, 'Retest the guide')
  assert.doesNotMatch(JSON.stringify(actions), /Private|finding/)
})

test('Edit keeps its draft through unavailable and changed decisions and guards keyboard submission', async (t) => {
  const ui = await setup(t, true)
  if (!ui) return
  const { p, page, preview, toggle, save, accept, events, show } = ui
  const title = page.locator('[name=title]')
  await title.fill('Edited guide')
  await toggle.click()
  await show({ activityStale: true })
  assert.ok(await save.isDisabled())
  assert.doesNotMatch(await preview.textContent(), /Private/)
  await toggle.click()
  await show({ storageHold: { id: 'hold', since: 1 } })
  assert.ok(await save.isDisabled())
  await show()
  assert.ok(await save.isEnabled())
  p.notes[0].withdrawn = true
  await show()
  assert.ok(await save.isDisabled())
  await page.locator('.rd-form').evaluate((form) => form.requestSubmit())
  assert.deepEqual(await events(), [])
  await toggle.click()
  assert.match(await preview.innerText(), /Recent decisions \(0\)/)
  await accept.press('Space')
  assert.equal(await title.inputValue(), 'Edited guide')
  await save.click()
  const actions = await events()
  assert.equal(actions.length, 1)
  assert.equal(actions[0].type, 'editTask')
  assert.equal(actions[0].data.title, 'Edited guide')
  assert.deepEqual(actions[0].data.expectedMoveBrief, { revision: 1, decisions: [] })
  assert.doesNotMatch(JSON.stringify(actions), /Private|finding/)
})

for (const editing of [true, false]) {
  test(
    (editing ? 'Edit' : 'Reassign') + ' binds an opened preview only to its intended recipient',
    async (t) => {
      const ui = await setup(t, editing)
      if (!ui) return
      const { p, recipient, toggle, save, events, show } = ui
      await toggle.click()
      await recipient.selectOption('c')
      p.notes.unshift({ id: 'new', decision: true, text: 'Private addition', at: 2 })
      await show()
      assert.ok(await save.isEnabled())
      await recipient.selectOption('b')
      assert.ok(await save.isDisabled())
      await recipient.selectOption('c')
      await save.click()
      const actions = await events()
      assert.equal(actions.length, 1)
      assert.equal(actions[0].data.worker, 'c')
      assert.ok(!Object.hasOwn(actions[0].data, 'expectedMoveBrief'))
    },
  )
}

test('stable previews survive collapse without an extra confirmation or unrelated finding updates', async (t) => {
  const ui = await setup(t, true)
  if (!ui) return
  const { p, toggle, save, accept, show, events } = ui
  await toggle.click()
  await toggle.click()
  p.notes[1].text = 'New private finding'
  await show()
  assert.equal(await accept.count(), 0)
  assert.ok(await save.isEnabled())
  await save.click()
  const actions = await events()
  assert.equal(actions.length, 1)
  assert.deepEqual(actions[0].data.expectedMoveBrief, briefReceipt(p))
  assert.doesNotMatch(JSON.stringify(actions), /private|finding/i)
})

test('opening while disconnected cannot skip review when the preview becomes available', async (t) => {
  const ui = await setup(t, false)
  if (!ui) return
  const { p, toggle, preview, save, accept, show, events } = ui
  await show({ activityStale: true })
  await toggle.click()
  assert.match(await preview.innerText(), /unverified/)
  assert.ok(await save.isDisabled())
  await toggle.click()
  await show()
  assert.ok(await save.isDisabled())
  await toggle.click()
  await accept.click()
  await save.click()
  const actions = await events()
  assert.equal(actions.length, 1)
  assert.deepEqual(actions[0].data.expectedMoveBrief, briefReceipt(p))
})

function pause() {
  return {
    id: 'pause',
    at: 4,
    kind: 'interrupted',
    title: 'Move paused',
    task: 'guide',
    worker: 'a',
    stop: { kind: 'interrupt', questions: [], reviewBrief: true },
  }
}

for (const editing of [true, false]) {
  test(
    (editing ? 'Edit' : 'Reassign') + ' requires a fresh preview for each destination after a guidance pause',
    async (t) => {
      const ui = await setup(t, editing)
      if (!ui) return
      const { p, page, recipient, preview, toggle, accept, save, events, show } = ui
      // A previously opened preview matches the versions, but predates the pause.
      await toggle.press('Enter')
      assert.ok(await save.isEnabled())
      p.issues.push(pause())
      await show()
      assert.ok(await save.isDisabled())
      assert.ok(await preview.isHidden())
      assert.ok(await page.getByRole('alert').filter({ hasText: 'Open the preview' }).isVisible())
      if (editing) await page.locator('.rd-form').evaluate((form) => form.requestSubmit())
      assert.deepEqual(await events(), [])
      await toggle.press('Space')
      assert.match(await preview.innerText(), /Private rule/)
      assert.ok(await save.isEnabled())
      assert.equal(await accept.count(), 0)

      await recipient.selectOption('c')
      assert.ok(await save.isDisabled())
      await recipient.selectOption('b')
      assert.ok(await save.isEnabled())
      await recipient.selectOption('c')
      assert.ok(await save.isDisabled())
      await toggle.press('Enter')
      assert.ok(await save.isEnabled())
      assert.equal(await accept.count(), 0)
      p.notes[0].revision = 2
      p.notes[0].text = 'Private replacement'
      await show()
      assert.match(await preview.innerText(), /Private replacement/)
      assert.ok(await save.isDisabled())
      await accept.press('Enter')
      await save.click()
      const actions = await events()
      assert.equal(actions.length, 1)
      assert.equal(actions[0].type, editing ? 'editTask' : 'reassign')
      assert.equal(actions[0].data.worker, 'c')
      assert.deepEqual(actions[0].data.expectedMoveBrief, briefReceipt(p))
      assert.doesNotMatch(JSON.stringify(actions), /Private/)
    },
  )
}

test('an unopened paused move waits for a viewable snapshot, and each later pause needs a new preview', async (t) => {
  const ui = await setup(t, false, [pause()])
  if (!ui) return
  const { p, toggle, accept, preview, save, show, events, recipient } = ui
  assert.ok(await save.isDisabled())
  await show({ activityStale: true })
  await toggle.click()
  assert.match(await preview.innerText(), /unverified/)
  assert.doesNotMatch(await preview.textContent(), /Private/)
  assert.ok(await save.isDisabled())
  await toggle.click()
  await show()
  assert.ok(await save.isDisabled())
  await toggle.click()
  assert.ok(await save.isEnabled())
  assert.equal(await accept.count(), 0)
  await show({ storageHold: { id: 'hold', since: 5 } })
  assert.ok(await save.isDisabled())
  assert.doesNotMatch(await preview.textContent(), /Private/)
  await show()
  assert.ok(await save.isEnabled())
  p.issues[0].closed = 'Reviewed'
  p.issues.unshift({ ...pause(), id: 'new-pause' })
  await show()
  assert.ok(await save.isDisabled())
  assert.ok(await preview.isHidden())
  await show({ activityStale: true })
  await toggle.press('Enter')
  await show()
  assert.match(await preview.innerText(), /Private rule/)
  assert.ok(await save.isDisabled(), 'a reconnect cannot count as opening the guidance')
  await accept.press('Enter')
  assert.ok(await save.isEnabled())

  p.workers[1].missionVersion = 'changed'
  await show()
  await recipient.selectOption('b')
  assert.ok(await save.isDisabled())
  await toggle.press('Enter')
  assert.ok(await save.isEnabled())
  assert.deepEqual(await events(), [])
})

test('ordinary moves ignore closed or unrelated guidance pauses', async (t) => {
  const ui = await setup(t, true)
  if (!ui) return
  const { p, save, show, events } = ui
  p.issues.push(pause())
  await show()
  assert.ok(await save.isDisabled())
  p.issues[0].closed = 'Reviewed'
  p.issues.push(
    { ...pause(), id: 'elsewhere', task: 'other' },
    { ...pause(), id: 'previous-owner', worker: 'c' },
    { ...pause(), id: 'ordinary', stop: { kind: 'interrupt', questions: [] } },
  )
  await show()
  assert.ok(await save.isEnabled())
  await save.click()
  const actions = await events()
  assert.equal(actions.length, 1)
  assert.ok(!Object.hasOwn(actions[0].data, 'expectedMoveBrief'))
})
