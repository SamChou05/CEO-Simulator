import assert from 'node:assert/strict'
import test from 'node:test'
import { recipientKey } from '../server/delegation-target.mjs'
import { detailsPage } from './helpers/details-page.mjs'

const lead = { id: 'ari', name: 'Ari', lead: true, role: 'Lead', skin: 0, chat: [] }
const peer = { id: 'bea', name: 'Bea', role: 'Engineer', skin: 1, chat: [] }
const project = {
  id: 'paper',
  name: 'Paper',
  cwd: '/fixture',
  branch: 'main',
  paused: true,
  workerLimit: 3,
  workers: [lead, peer],
  tasks: [],
  notes: [],
  messages: [],
  issues: [],
  events: [],
}
const task = {
  id: 'test',
  title: 'Verify the release',
  worker: lead.id,
  status: 'queued',
  at: 10,
  deps: [],
  assignmentVersion: 'v1',
  delegation: { mode: 'existing', limit: 3 },
}

test('task delegation keeps authority separate from directions and manual work', async (t) => {
  const fixture = await detailsPage(t)
  if (!fixture) return
  const { page, errors } = fixture
  const show = (panel, p = project) => page.evaluate((args) => window.show(args), [p, panel])
  const events = () => page.evaluate(() => window.events.splice(0))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const summary = page.locator('summary').filter({ hasText: /Automatic delegation/ })
  const rules = page.getByRole('combobox', { name: 'Delegation rules', exact: true })
  const cap = page.getByLabel('Subtask limit', { exact: true })
  const ask = page.getByRole('checkbox', { name: /Ask .* to plan and delegate/ })
  const goal = page.locator('[name="title"]')
  const assignee = page.getByLabel('Assign to')
  const create = { kind: 'task', worker: lead.id }
  const details = { kind: 'task', id: task.id }
  const plan = page.getByLabel('Draft a mission for my review')
  const submit = async (name = 'Assign task') => {
    await button(name).press('Enter')
    const calls = (await events()).filter((x) => x.type)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].type, name === 'Save changes' ? 'editTask' : 'task')
    return calls[0].data
  }
  const blocked = async (name = 'Assign task') => {
    assert.ok(await button(name).isDisabled())
    await goal.evaluate((el) => el.form.requestSubmit())
    assert.deepEqual(await events(), [])
  }
  const compact = async () =>
    assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))

  await t.test('keyboard requests add directions only, and Off clears the request and cap', async () => {
    await page.setViewportSize({ width: 360, height: 640 })
    await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
    await show(create)
    await goal.fill(task.title)
    assert.ok(await summary.isVisible())
    assert.equal(await rules.isVisible(), false)
    await ask.press('Space')
    const requested = await submit()
    assert.match(requested.context, /relay_delegate/)
    assert.ok(!Object.hasOwn(requested, 'delegation'))

    await show({ kind: 'task' })
    await goal.fill(task.title)
    await ask.check()
    await summary.press('Enter')
    assert.equal(await rules.inputValue(), 'project')
    await rules.selectOption('existing')
    await rules.press('Tab')
    assert.ok(await cap.evaluate((el) => document.activeElement === el))
    for (const value of ['0', '51', '1.5']) {
      await cap.fill(value)
      assert.equal(await cap.getAttribute('aria-invalid'), 'true')
      await cap.press('Enter')
      await blocked()
    }
    await summary.press('Enter')
    assert.match(await page.getByRole('alert').innerText(), /1 to 50/)
    await blocked()
    await summary.press('Enter')
    await cap.fill('1')
    assert.ok(await button('Assign task').isEnabled())
    await compact()
    await rules.selectOption('off')
    assert.equal(await ask.count(), 0)
    assert.equal(await cap.count(), 0)
    await rules.selectOption('project')
    assert.equal(await ask.isChecked(), false)
    assert.equal(await cap.inputValue(), '')
    await rules.selectOption('off')
    const off = await submit()
    assert.deepEqual(off.delegation, { mode: 'off' })
    assert.equal(off.context, '')
  })

  await t.test('lead changes block submit until reassignment or explicit discard', async () => {
    await show(create)
    await goal.fill(task.title)
    await summary.click()
    await rules.selectOption('existing')
    await cap.fill('50')
    await ask.check()
    const moved = {
      ...project,
      workers: [
        { ...lead, lead: false },
        { ...peer, lead: true },
      ],
    }
    await show(create, moved)
    await blocked()
    await compact()
    assert.equal(await assignee.inputValue(), '')
    assert.match(await page.locator('.rd-body').innerText(), /choose again to confirm/)
    await assignee.selectOption(peer.id)
    await summary.click()
    assert.equal(await cap.inputValue(), '50')
    assert.equal(await ask.isChecked(), false)
    await assignee.selectOption(lead.id)
    await blocked()
    await button('Discard delegation changes').click()
    assert.equal(await summary.count(), 0)
    const plain = await submit()
    assert.equal(plain.title, task.title)
    assert.equal(plain.worker, lead.id)
    assert.ok(!Object.hasOwn(plain, 'delegation'))
    assert.equal(plain.context, '')
  })

  await t.test('copies keep their policy when the last recipient opts out', async () => {
    const delegation = { mode: 'existing', limit: 50 }
    const p = { ...project, tasks: [{ ...task, delegation }] }
    await show(details, p)
    await button('Reuse task').click()
    const [reuse] = await events()
    await show(reuse, p)
    await summary.click()
    assert.equal(await rules.inputValue(), 'existing')
    assert.equal(await cap.inputValue(), '50')
    await ask.check()
    await show(reuse, { ...p, workers: [lead, { ...peer, receiveDelegation: false }] })
    await blocked()
    assert.match(await page.getByRole('status').innerText(), /No eligible existing agents/)
    await ask.uncheck()
    assert.ok(await ask.isDisabled())
    const copy = await submit()
    assert.deepEqual(copy.delegation, delegation)
    assert.equal(copy.context, '')
  })

  await t.test('reused requests appear once and conflicting copies need an explicit choice', async () => {
    const context = page.locator('[name="context"]')
    const keep = button('Keep as text')
    const remove = button('Remove request')
    await show(create)
    await goal.fill(task.title)
    await ask.check()
    const direction = (await submit()).context
    const notes = 'Check relay_delegate.\n\nExample: ' + direction + '\n' + direction + ' (quoted)'
    const original = notes + '\n' + direction
    async function reuse(text = original) {
      const p = { ...project, tasks: [{ ...task, context: text }] }
      await show(details, p)
      await button('Reuse task').click()
      await show((await events())[0], p)
    }

    await reuse()
    await ask.check()
    assert.equal((await submit()).context, original)

    await reuse()
    await summary.click()
    await rules.selectOption('off')
    await summary.press('Enter')
    await blocked()
    await compact()
    assert.equal(await context.inputValue(), original)
    await keep.press('Enter')
    assert.ok(await context.evaluate((el) => el === document.activeElement))
    assert.ok(await button('Assign task').isEnabled())
    await context.fill(original + '\nNew note')
    await blocked()
    await remove.press('Enter')
    assert.equal(await context.inputValue(), notes + '\nNew note')
    const off = await submit()
    assert.deepEqual(off.delegation, { mode: 'off' })
    assert.equal(off.context, notes + '\nNew note')

    await reuse()
    await summary.click()
    await rules.selectOption('off')
    await keep.click()
    await plan.check()
    await blocked('Request plan')
    await keep.click()
    const planning = await submit('Request plan')
    assert.equal(planning.planOnly, true)
    assert.ok(!Object.hasOwn(planning, 'delegation'))
    assert.equal(planning.context, original)

    await reuse(original + '\n' + direction)
    await plan.check()
    await button('Remove 2 copies').click()
    assert.equal((await submit('Request plan')).context, notes)

    await reuse(notes)
    await plan.check()
    assert.equal(await remove.count(), 0)
    assert.equal((await submit('Request plan')).context, notes)
  })

  await t.test('receipts count automatic work and stale edits require reload', async () => {
    await page.setViewportSize({ width: 1100, height: 800 })
    await page.evaluate(() => (document.documentElement.dataset.theme = 'light'))
    const child = {
      worker: peer.id,
      parent: task.id,
      status: 'cancelled',
      title: 'Tests',
      deps: [],
      at: 12,
    }
    const p = {
      ...project,
      tasks: [
        task,
        { ...child, id: 'auto', delegatedByLead: true },
        { ...child, id: 'manual', delegatedByLead: false },
      ],
    }
    await show(details, p)
    assert.match(await page.locator('.rd-body').innerText(), /Existing agents only · up to 3 · 1 used/)
    await button('Edit').click()
    await goal.fill('Check the release notes')
    assert.ok(!Object.hasOwn(await submit('Save changes'), 'delegation'))

    const edit = { ...details, tab: 'edit' }
    await show(edit, p)
    await summary.click()
    await cap.fill('1')
    const updated = { ...task, assignmentVersion: 'v2', delegation: { mode: 'off' } }
    await show(edit, { ...p, tasks: [updated, ...p.tasks.slice(1)] })
    await blocked('Save changes')
    assert.equal(await cap.inputValue(), '1')
    await button('Reload assignment').click()
    assert.equal(await rules.inputValue(), 'off')
    await rules.selectOption('project')
    assert.equal(await cap.inputValue(), '')
    const reset = await submit('Save changes')
    assert.equal(reset.expectedAssignmentVersion, 'v2')
    assert.deepEqual(reset.delegation, { mode: 'project' })
  })

  await t.test('demo, plan-only, and manual child assignments never gain automatic authority', async () => {
    await show(create, { ...project, id: 'demo', demo: true })
    assert.equal(await summary.count(), 0)
    await show(create)
    await goal.fill(task.title)
    await ask.check()
    await summary.click()
    await cap.fill('3')
    await plan.check()
    assert.equal(await summary.count(), 0)
    const planning = await submit('Request plan')
    assert.equal(planning.planOnly, true)
    assert.equal(planning.context, '')
    assert.ok(!Object.hasOwn(planning, 'delegation'))

    const run = { task: task.id, turn: 'turn', key: 'attempt' }
    const p = {
      ...project,
      workers: [
        { ...lead, run },
        { ...peer, receiveDelegation: false },
      ],
      tasks: [{ ...task, status: 'working', delegation: { mode: 'off' } }],
    }
    await show(details, p)
    await button('Delegate task').click()
    const [manual] = await events()
    await show(manual, p)
    assert.equal(await summary.count(), 0)
    await goal.fill('Review tests')
    const child = await submit('Delegate task')
    assert.equal(child.parent, task.id)
    assert.equal(child.expectedParentAttempt, run.key)
    assert.ok(!Object.hasOwn(child, 'delegation'))
  })

  await t.test(
    'manual delegation pins the selected agent and preserves the draft when a role changes',
    async () => {
      const run = { task: task.id, turn: 'turn', key: 'attempt' }
      const other = { ...peer, id: 'other' }
      const p = {
        ...project,
        workers: [{ ...lead, run }, peer, other],
        tasks: [{ ...task, status: 'working' }],
      }
      await show(details, p)
      await button('Delegate task').click()
      const [manual] = await events()
      await show(manual, p)
      await goal.fill('Keep these instructions')
      const labels = await assignee.locator('option').allTextContents()
      assert.equal(new Set(labels).size, 2)
      await assignee.selectOption(other.id)
      const changed = { ...other, role: 'Writer', cwd: '/fixture/other', branch: 'docs' }
      await show(manual, { ...p, workers: [p.workers[0], peer, changed] })
      await blocked('Delegate task')
      assert.equal(await assignee.inputValue(), '')
      assert.equal(await goal.inputValue(), 'Keep these instructions')
      await compact()
      await assignee.selectOption(changed.id)
      const sent = await submit('Delegate task')
      assert.equal(sent.worker, changed.id)
      assert.equal(sent.expectedRecipient, recipientKey(p, changed))
    },
  )

  await t.test('a check link on a root task keeps its delegation controls editable', async () => {
    const check = {
      id: 'run1',
      name: 'test',
      status: 'failed',
      startedAt: 1,
      endedAt: 5,
      worker: lead.id,
      cwd: project.cwd,
      branch: 'main',
      revision: '12345678',
      source: 'package',
    }
    // A check link uses source for the run ID. This is still a root assignment.
    await show(
      { ...details, tab: 'checks', source: check.id },
      { ...project, tasks: [{ ...task, status: 'waiting', requireCheck: true, checkRuns: [check] }] },
    )
    await button('Edit').click()
    assert.ok(await summary.isVisible())
    await summary.click()
    assert.equal(await rules.inputValue(), 'existing')
    await cap.fill('')
    assert.deepEqual((await submit('Save changes')).delegation, { mode: 'existing' })
  })
  assert.deepEqual(errors, [])
})
