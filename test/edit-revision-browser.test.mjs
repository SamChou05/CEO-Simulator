import assert from 'node:assert/strict'
import test from 'node:test'
import { revisionContinuation } from '../server/revision-input.mjs'
import { detailsPage } from './helpers/details-page.mjs'

const original = 'Cover midnight in UTC.'
const edited = 'Check daylight saving time.\nInclude the repeated hour.'
const task = {
  id: 'calendar',
  assignmentVersion: 'v1',
  at: 100,
  status: 'queued',
  worker: 'Rae',
  title: 'Update the calendar',
  context: 'Keep the current date format.',
  expected: 'A tested implementation.',
  review: true,
  deps: [],
  continuation: revisionContinuation(original),
}
const project = {
  id: 'calendar-project',
  name: 'Calendar',
  cwd: '/fixture',
  branch: 'main',
  workers: ['Rae', 'Quinn'].map((name, skin) => ({ id: name, name, skin, role: 'Engineer', chat: [] })),
  messages: [],
  events: [],
  issues: [],
  notes: [],
}

test('Edit task keeps pending feedback separate from the goal and the original review', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 680 })
  await page.evaluate(() => {
    document.querySelector('.shade').className = 'shade panel-task'
    // The offline fixture has an opaque origin. Capture writes to the template store.
    const stored = new Map()
    Object.defineProperty(window, 'localStorage', {
      value: {
        getItem: (key) => stored.get(key) ?? null,
        setItem: (key, value) => stored.set(key, value),
        removeItem: (key) => stored.delete(key),
      },
    })
    crypto.randomUUID ??= () => 'fixture-template'
  })
  const show = (current, panel = { kind: 'task', id: current.id, tab: 'edit' }, demo = false) =>
    page.evaluate((args) => window.show(args), [{ ...project, demo, tasks: [current] }, panel])
  const calls = () => page.evaluate(() => window.events.splice(0))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const goal = page.locator('[name=title]')
  const feedback = page.getByRole('textbox', { name: 'Revision feedback', exact: true })
  const drop = page.getByRole('checkbox', { name: 'Use goal only', exact: true })
  const save = button('Save changes')
  const reload = button('Reload assignment')
  const submit = async (current, expected) => {
    await save.press('Enter')
    const events = await calls()
    assert.equal(events.length, 1)
    const [{ type, data }] = events
    assert.equal(type, 'editTask')
    assert.equal(data.id, current.id)
    assert.equal(data.expectedAssignmentVersion, current.assignmentVersion)
    assert.equal(Object.hasOwn(data, 'revisionFeedback'), expected !== undefined)
    assert.equal(data.revisionFeedback, expected)
    assert.ok(!('continuation' in data))
    return data
  }

  await t.test('editing from details picks up fresh feedback and retries the exact assignment', async () => {
    const details = { kind: 'task', id: task.id }
    await show({ ...task, continuation: undefined }, details)
    await show(task, details)
    await page.getByText(original, { exact: true }).waitFor()
    await button('Edit').click()
    assert.equal(await feedback.inputValue(), original)
    const hint = await feedback.evaluate(
      (el) => document.getElementById(el.getAttribute('aria-describedby')).textContent,
    )
    assert.match(hint, /after the goal/i)
    assert.match(hint, /original review/i)
    assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await feedback.fill('  ' + edited + '  ')
    await feedback.press('Tab')
    assert.ok(await drop.evaluate((el) => el === document.activeElement))
    await drop.press('Space')
    assert.ok(await feedback.isDisabled())
    await drop.press('Space')
    assert.equal((await feedback.inputValue()).trim(), edited)
    await page.getByLabel('Assign to').selectOption('Quinn')
    await page.evaluate(() => {
      window.events.push = function (action) {
        delete this.push
        this.push(action)
        throw new Error('First save failed')
      }
    })
    const first = await submit(task, edited)
    assert.equal(first.worker, 'Quinn')
    assert.equal(first.title, task.title)
    assert.equal(first.context, task.context)
    assert.equal(first.expected, task.expected)
    assert.equal((await feedback.inputValue()).trim(), edited)
    assert.deepEqual(await submit(task, edited), first)
  })

  await t.test('only an explicit choice clears feedback', async () => {
    const current = { ...task, id: 'waiting', status: 'waiting' }
    await show(current)
    await goal.fill('Test the date picker')
    await submit(current, undefined)
    for (const blank of ['', ' \n ']) {
      await feedback.fill(blank)
      assert.ok(await save.isDisabled())
      assert.equal(await feedback.getAttribute('aria-invalid'), 'true')
      await goal.evaluate((el) => el.form.requestSubmit())
      assert.deepEqual(await calls(), [])
    }
    await drop.check()
    assert.ok(await save.isEnabled())
    await submit(current, null)
  })

  await t.test('a peer update never inherits a stale goal-only choice', async () => {
    const current = { ...task, id: 'stale', status: 'interrupted' }
    await show(current)
    await feedback.fill(edited)
    await show({ ...current, status: 'working' })
    assert.ok(await save.isDisabled())
    assert.equal(await reload.count(), 0)
    assert.equal(await feedback.inputValue(), edited)
    await show(current)
    await drop.check()
    const newer = { ...current, continuation: revisionContinuation('Verify fall back.') }
    await show(newer)
    assert.ok(await save.isDisabled())
    assert.equal(await feedback.inputValue(), edited)
    await goal.evaluate((el) => el.form.requestSubmit())
    assert.deepEqual(await calls(), [])
    await reload.click()
    assert.equal(await feedback.inputValue(), 'Verify fall back.')
    assert.ok(!(await drop.isChecked()))
    const latest = { ...newer, assignmentVersion: 'v2', continuation: undefined }
    await feedback.fill(edited)
    await show(latest)
    assert.equal(await feedback.inputValue(), edited)
    assert.ok(await save.isDisabled())
    await reload.click()
    assert.equal(await feedback.count(), 0)
    await submit(latest, undefined)
  })

  await t.test('templates, copies and fresh assignments exclude revision feedback', async () => {
    const current = { ...task, id: 'private', status: 'failed' }
    await show(current)
    await feedback.fill(edited)
    await button('Save as template').click()
    await page.getByLabel('Template name').fill('Dates')
    await button('Save template').click()
    const [template] = await page.evaluate(
      (project) => JSON.parse(localStorage.getItem('relay:templates:' + project)),
      project.id,
    )
    assert.equal(template.title, task.title)
    assert.doesNotMatch(JSON.stringify(template), /feedback|continuation|midnight|daylight/i)
    await page.getByLabel('Task template').selectOption('bug')
    await button('Use template').click()
    await button('Replace fields').click()
    assert.equal(await feedback.inputValue(), edited)
    await show(current, { kind: 'task', task: current.id })
    assert.equal(await feedback.count(), 0)
    await button('Assign task').click()
    const [copy] = await calls()
    assert.equal(copy.type, 'task')
    assert.doesNotMatch(JSON.stringify(copy.data), /feedback|continuation|midnight|daylight/i)
    await show(current, { kind: 'task' })
    assert.equal(await feedback.count(), 0)
    assert.equal(await goal.inputValue(), '')
    assert.equal(await page.locator('.rd-unsent').count(), 0)
  })

  await t.test('other continuations, demo work and plans do not offer revision controls', async () => {
    for (const current of [
      { ...task, id: 'other', continuation: 'Continue after the approved decision.' },
      { ...task, id: 'demo' },
      { ...task, id: 'plan', planOnly: true },
    ]) {
      await show(current, undefined, current.id === 'demo')
      assert.equal(await feedback.count(), 0)
      assert.equal(await drop.count(), 0)
    }
  })
  assert.deepEqual(errors, [])
})
