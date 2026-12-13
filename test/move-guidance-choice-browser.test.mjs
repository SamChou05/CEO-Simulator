import assert from 'node:assert/strict'
import test from 'node:test'
import { briefReceipt } from '../server/project-brief.mjs'
import { detailsPage } from './helpers/details-page.mjs'

test('only an explicitly reviewed recovery move can pause on guidance drift', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 568 })
  await page.locator('.shade').evaluate((el) => (el.className = 'shade panel-task'))
  const p = {
    id: 'repo',
    name: 'Docs',
    cwd: '/docs',
    branch: 'main',
    events: [],
    issues: [],
    workers: ['A', 'B', 'C'].map((id, skin) => ({
      id,
      name: id,
      role: 'Editor',
      missionVersion: id,
      skin,
      chat: [],
    })),
    brief: { goals: 'Private brief' },
    notes: [{ id: 'rule', at: 1, text: 'Private guidance', decision: true }],
    messages: [
      {
        id: 'queued',
        kind: 'message',
        from: 'A',
        to: 'B',
        at: 2,
        state: 'sent',
        defer: true,
        text: 'Private queue',
      },
    ],
  }
  const button = (name) => page.getByRole('button', { name, exact: true })
  const checkbox = (name) => page.getByRole('checkbox', { name, exact: true })
  const hold = checkbox('Pause if shared guidance changes')
  const recipient = page.getByRole('combobox', { name: 'Reassign to' })
  const toggle = page.getByText('Preview shared brief and decisions', { exact: true })
  const save = button('Reassign task')
  const show = () => page.evaluate((args) => window.show(args), [p, { kind: 'task', id: p.tasks[0].id }])
  async function start(id, status = 'failed', edit = false) {
    p.tasks = [
      {
        id,
        title: 'Review docs',
        status,
        at: 1,
        worker: 'A',
        assignmentVersion: 'v1',
        deps: [],
        attempts: [{ id: 'source', worker: 'A', startedAt: 1, endedAt: 2, status, cwd: p.cwd }],
      },
    ]
    await show()
    await button(edit ? 'Edit' : 'Reassign').click()
    await (edit ? page.getByRole('combobox', { name: /^Assign to/ }) : recipient).selectOption('B')
    assert.equal(await hold.count(), 0)
    await toggle.press('Enter')
  }
  async function submit() {
    await save.press('Enter')
    const calls = await page.evaluate(() => window.events.splice(0))
    assert.equal(calls.length, 1)
    assert.equal(calls[0].type, 'reassign')
    assert.doesNotMatch(JSON.stringify(calls), /Private/)
    return calls[0].data
  }

  await start('only', 'interrupted')
  assert.ok(!(await hold.isChecked()))
  await hold.press('Space')
  await toggle.press('Enter')
  assert.ok(await hold.isChecked())
  assert.ok(await page.locator('.modal').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  const only = await submit()
  assert.deepEqual(only.moveNote, { attempt: 'source', holdForBrief: true })
  assert.deepEqual(only.expectedMoveBrief, briefReceipt(p))

  await start('combined')
  await hold.check()
  await checkbox('Leave queued messages for later').check()
  await page.getByText('Add continuation note', { exact: true }).click()
  await page.getByLabel('Remaining work', { exact: true }).fill('Retest')
  await toggle.click()
  p.activityStale = true
  await show()
  assert.ok(await hold.isDisabled())
  assert.ok(await save.isDisabled())
  delete p.activityStale
  p.notes[0].revision = 2
  p.notes[0].text = 'Private correction'
  await show()
  assert.ok(await save.isDisabled())
  await toggle.click()
  await button('Use latest context').press('Enter')
  assert.ok(await hold.isChecked())
  const combined = await submit()
  assert.deepEqual(combined.moveNote, {
    attempt: 'source',
    holdForBrief: true,
    skipDeferred: true,
    remaining: 'Retest',
  })
  assert.deepEqual(combined.expectedMoveBrief, briefReceipt(p))

  await start('switched')
  await hold.check()
  await recipient.selectOption('C')
  await toggle.click()
  assert.ok(!(await hold.isChecked()))
  const normal = await submit()
  assert.equal(normal.worker, 'C')
  assert.ok(!Object.hasOwn(normal, 'moveNote'))

  await start('replaced')
  await hold.check()
  p.tasks[0].attempts[0].id = 'replacement'
  await show()
  await page.getByText('The assignment changed. Review it again.', { exact: true }).waitFor()
  assert.equal(await save.count(), 0)
  await start('queued', 'queued')
  assert.equal(await hold.count(), 0)
  await start('edit', 'failed', true)
  assert.equal(await hold.count(), 0)
  assert.deepEqual(await page.evaluate(() => window.events), [])
  assert.deepEqual(errors, [])
})
