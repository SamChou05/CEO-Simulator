import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

const project = {
  id: 'docs',
  name: 'Docs',
  cwd: '/fixture',
  branch: 'main',
  workers: ['Lead', 'Editor'].map((name, skin) => ({
    id: name,
    name: skin ? 'Bea' : 'June',
    role: name,
    skin,
    chat: [],
    lead: !skin,
  })),
  messages: [],
  issues: [],
  notes: [],
  events: [],
  tasks: [
    {
      id: 'guide',
      title: 'Update guide',
      worker: 'Lead',
      status: 'queued',
      deps: [],
      assignmentVersion: 'v1',
    },
  ],
}

test('new assignment ceilings survive recovery and stay bound to the exact submitted draft', async (t) => {
  const fixture = await detailsPage(t)
  if (!fixture) return
  const { page, errors } = fixture
  await page.setViewportSize({ width: 340, height: 700 })
  await page.evaluate(() => {
    document.querySelector('.shade').className = 'shade panel-task'
    document.documentElement.dataset.theme = 'dark'
    window.rejectSave = true
    window.calls = []
    window.events.push = (event) => {
      if (!event.type) return
      window.calls.push(event)
      if (window.rejectSave) throw new Error('No receipt')
    }
  })
  const show = (panel = {}, p = project) =>
    page.evaluate((args) => window.show(args), [p, { kind: 'task', ...panel }])
  const button = (name) => page.getByRole('button', { name, exact: true })
  const goal = page.locator('[name=title]')
  const summary = page.locator('summary[aria-label="Assignment ceiling"]')
  const ceiling = page.getByRole('textbox', { name: 'Lifetime turn ceiling' })
  const actions = () => page.evaluate(() => window.calls.splice(0))
  const send = async (name = 'Assign task') => {
    await button(name).press('Enter')
    const calls = await actions()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].type, 'task')
    return calls[0].data
  }
  const fits = () =>
    page
      .locator('.rd-body')
      .evaluate(
        (el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth,
      )
  const open = async () => {
    if (!(await ceiling.isVisible())) await summary.press('Enter')
    await ceiling.waitFor()
  }

  await show()
  await goal.fill('Ship the guide')
  assert.ok(await ceiling.isHidden())
  const blank = await send()
  assert.ok(!Object.hasOwn(blank, 'turnCeiling'))
  await open()
  await page.keyboard.press('Tab')
  assert.ok(await ceiling.evaluate((el) => el === document.activeElement))
  assert.equal(await ceiling.inputValue(), '')
  const help = await ceiling.evaluate(
    (el) => document.getElementById(el.getAttribute('aria-describedby'))?.textContent,
  )
  assert.match(help, /delegat.*peer turns/)
  assert.match(help, /interrupt.*running turns/)
  assert.match(help, /Usage & limits/)
  for (const value of ['0', '-1', '1.5', '1e3', '1000001']) {
    await ceiling.fill(value)
    assert.ok(await button('Assign task').isDisabled())
    await goal.evaluate((el) => el.form.requestSubmit())
    assert.deepEqual(await actions(), [])
  }
  await summary.press('Space')
  assert.match(await summary.innerText(), /Check value/)
  assert.ok(await button('Assign task').isDisabled())
  await open()
  assert.ok(await fits())
  await ceiling.fill('12')
  await summary.press('Space')
  assert.match(await summary.innerText(), /12/)
  const first = await send()
  assert.equal(first.worker, 'Lead')
  assert.equal(first.turnCeiling, 12)
  assert.ok(first.key)
  assert.notEqual(first.key, blank.key)

  // Closing after a failed save retains the draft and its original retry key.
  await show({ id: 'guide', tab: 'edit' })
  assert.equal(await goal.inputValue(), 'Update guide')
  assert.equal(await summary.count(), 0)
  await show()
  await page.locator('summary').filter({ hasText: 'Unsent tasks' }).press('Enter')
  await button('Resume draft').press('Enter')
  assert.deepEqual(await actions(), [])
  assert.equal(await goal.inputValue(), 'Ship the guide')
  assert.match(await summary.innerText(), /12/)
  await open()
  assert.equal(await ceiling.inputValue(), '12')
  assert.deepEqual(await send(), first)
  await ceiling.fill('1000000')
  assert.ok(await fits())
  const changed = await send()
  assert.equal(changed.turnCeiling, 1_000_000)
  assert.notEqual(changed.key, first.key)
  await ceiling.fill('12')
  assert.deepEqual(await send(), first)
  await page.getByRole('checkbox', { name: 'Draft a mission for my review' }).press('Space')
  assert.equal(await summary.count(), 0)
  await page.evaluate(() => (window.rejectSave = false))
  const planning = await send('Request plan')
  assert.equal(planning.planOnly, true)
  assert.ok(!Object.hasOwn(planning, 'turnCeiling'))

  await page.setViewportSize({ width: 1160, height: 820 })
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'light'
  })
  await show({ worker: 'Editor' })
  await goal.fill('Check the index')
  await open()
  assert.equal(await ceiling.inputValue(), '')
  assert.ok(await fits())
  await ceiling.fill('1')
  // A new draft with no attempt yet keeps the limit through navigation.
  await show(
    { source: 'guide', worker: 'Editor', expectedParentAttempt: 'attempt' },
    {
      ...project,
      tasks: [{ ...project.tasks[0], status: 'working' }],
      workers: [{ ...project.workers[0], run: { task: 'guide', key: 'attempt' } }, project.workers[1]],
    },
  )
  assert.equal(await summary.count(), 0)
  await goal.fill('Check the child')
  const child = await send('Delegate task')
  assert.equal(child.parent, 'guide')
  assert.ok(!Object.hasOwn(child, 'turnCeiling'))
  await show({ worker: 'Editor' })
  await page.locator('summary').filter({ hasText: 'Unsent tasks' }).press('Enter')
  await button('Resume draft').press('Enter')
  assert.equal(await goal.inputValue(), 'Check the index')
  await open()
  assert.equal(await ceiling.inputValue(), '1')
  const capped = await send()
  assert.equal(capped.worker, 'Editor')
  assert.equal(capped.turnCeiling, 1)
  await ceiling.clear()
  assert.ok(!Object.hasOwn(await send(), 'turnCeiling'))
  await show({}, { ...project, id: 'demo', demo: true })
  assert.equal(await summary.count(), 0)
  assert.deepEqual(errors, [])
})
