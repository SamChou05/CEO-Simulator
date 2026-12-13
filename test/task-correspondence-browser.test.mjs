import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

const project = {
  id: 'local',
  name: 'Project',
  cwd: '/fixture',
  branch: 'main',
  workers: ['Ari', 'Bea', 'Kai'].map((name, skin) => ({
    id: name,
    name,
    skin,
    role: 'Developer',
    chat: [],
    archived: skin === 0,
  })),
  notes: [],
  messages: [],
  issues: [],
  events: [],
  tasks: [
    {
      id: 'release',
      worker: 'Kai',
      title: 'Check API',
      status: 'completed',
      at: 1,
      deps: [],
      attempts: ['Ari', 'Ari'].map((worker, i) => ({
        id: 'run' + (i + 1),
        worker,
        startedAt: i + 1,
        status: 'completed',
        cwd: '/fixture',
      })),
    },
    { id: 'other', worker: 'Bea', title: 'Elsewhere', status: 'completed', at: 2, deps: [] },
  ],
}
const question = {
  id: 'q',
  kind: 'question',
  from: 'Ari',
  to: 'Bea',
  task: 'release',
  senderAttempt: 'run1',
  at: 1,
  text: 'Which endpoint?',
  state: 'acted',
  result: 'Use v2',
}
const reply = {
  id: 'r',
  replyTo: 'q',
  kind: 'handoff',
  from: 'Bea',
  to: 'Ari',
  task: 'other',
  resume: 'release',
  attempt: 'run2',
  at: 2,
  text: 'Use v2',
  remaining: 'Verify client bindings',
  state: 'received',
}
const unrelated = {
  id: 'elsewhere',
  from: 'Bea',
  to: 'Kai',
  task: 'other',
  kind: 'message',
  text: 'Unrelated',
  at: 3,
  state: 'sent',
}

test('task correspondence stays compact, tracks a reply and opens exact messages by keyboard', async (t) => {
  const fixture = await detailsPage(t)
  if (!fixture) return
  const { page, errors } = fixture
  await page.setViewportSize({ width: 320, height: 720 })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  const show = (messages, p = project) =>
    page.evaluate(
      (args) => window.show(args),
      [
        { ...p, messages },
        { kind: 'task', id: 'release' },
      ],
    )
  const section = page.locator('.rd-correspondence')
  const summary = section.locator('summary')
  const rows = section.getByRole('button')
  const events = () => page.evaluate(() => window.events.splice(0))
  const compact = async () =>
    assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))

  await show([unrelated])
  assert.equal(await section.count(), 0)
  await show([reply, unrelated, question])
  assert.equal(await section.count(), 1)
  assert.match(await summary.innerText(), /Correspondence \(2\)/)
  assert.match(await summary.innerText(), /1 open/)
  assert.equal(await rows.count(), 0)
  await summary.focus()
  await page.keyboard.press('Enter')
  await rows.first().waitFor()
  assert.equal(await rows.count(), 2)
  assert.equal(await section.locator('.rd-exchange').count(), 1)
  assert.doesNotMatch(await section.innerText(), /Unrelated|Kai/)
  assert.match(await rows.first().innerText(), /Ari \(archived\).*Bea/s)
  assert.match(await rows.first().innerText(), /Asked on run 1/)
  assert.match(await rows.last().innerText(), /Handoff reply.*Remaining.*Verify client bindings.*To run 2/s)
  await compact()
  for (const [id, key] of [
    ['q', 'Enter'],
    ['r', 'Space'],
  ]) {
    await page.keyboard.press('Tab')
    await page.keyboard.press(key)
    assert.deepEqual(await events(), [{ kind: 'message', id }])
  }

  const long = 'deliberately-long-label-'.repeat(14)
  await show([{ ...reply, remaining: long }, question], {
    ...project,
    workers: project.workers.map((w) => ({ ...w, name: w.name + long })),
  })
  await compact()
  assert.ok(await rows.first().evaluate((el) => el.getBoundingClientRect().height < 150))
  await show([{ ...reply, state: 'acted' }, question])
  assert.doesNotMatch(await summary.innerText(), /open/)
  assert.match(await rows.last().innerText(), /Acted on/)
  await page.setViewportSize({ width: 1000, height: 860 })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'light'))
  await show([{ ...reply, failed: true, state: 'sent' }, question])
  assert.match(await rows.last().innerText(), /Failed/)
  await compact()
  const pending = { ...question, state: 'sent', result: undefined }
  await show([pending], {
    ...project,
    workers: project.workers.map((w) =>
      w.id === 'Ari' ? { ...w, archived: false, run: { task: 'release', stop: 'cancel' } } : w,
    ),
  })
  assert.match(await rows.first().innerText(), /On hold/)
  const exchange = { kind: 'exchange', id: 'review', worker: 'Bea', deliveries: ['q'] }
  await show([pending], { ...project, issues: [exchange] })
  assert.match(await rows.first().innerText(), /On hold/)
  await show([pending], { ...project, issues: [{ ...exchange, deliveries: ['another'] }] })
  assert.match(await rows.first().innerText(), /Sent/)
  await summary.press('Space')
  await rows.first().waitFor({ state: 'hidden' })
  await show([{ ...question, id: 'q2', task: 'other' }], { ...project, id: 'different' })
  assert.equal(await section.count(), 0)
  assert.deepEqual(errors, [])
})

test('long correspondence keeps pairs together and focuses the first newly shown exchange', async (t) => {
  const fixture = await detailsPage(t)
  if (!fixture) return
  const { page, errors } = fixture
  await page.setViewportSize({ width: 320, height: 640 })
  const messages = Array.from({ length: 100 }, (_, n) => ({
    ...unrelated,
    task: 'release',
    id: 'notice-' + n,
    text: 'Notification ' + n,
    at: 10 + n,
  }))
  const show = (response) =>
    page.evaluate(
      (args) => window.show(args),
      [
        { ...project, messages: [...messages, question, response] },
        { kind: 'task', id: 'release' },
      ],
    )
  const section = page.locator('.rd-correspondence')
  const summary = section.locator('summary')
  const groups = section.locator('.rd-exchange')
  const more = section.getByRole('button', { name: /Show more exchanges/ })
  const focused = page.locator('.rd-correspondent:focus')
  await show(reply)
  await summary.press('Enter')
  await more.waitFor()
  assert.match(await summary.innerText(), /Correspondence \(102\).*101 open/s)
  assert.equal(await groups.count(), 50)
  assert.match(await groups.first().innerText(), /Which endpoint.*Use v2/s)
  await groups.first().getByRole('button').last().focus()
  // The answer becoming acted moves the entire exchange beyond the visible page.
  await show({ ...reply, state: 'acted' })
  assert.match(await focused.innerText(), /Acted on.*Use v2/s)
  assert.equal(await groups.count(), 51)
  assert.ok(
    await focused.evaluate((el) => el.getBoundingClientRect().top < innerHeight),
    'activity update keeps focused exchange in view',
  )
  assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await more.press('Enter')
  assert.match(await focused.innerText(), /Notification 49/)
  await more.press('Space')
  assert.match(await focused.innerText(), /Which endpoint/)
  assert.equal(await groups.count(), 101)
  assert.equal(await more.count(), 0)
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.events), [{ kind: 'message', id: 'r' }])
  await summary.press('Enter')
  await groups.first().waitFor({ state: 'detached' })
  await summary.press('Enter')
  await more.waitFor()
  assert.equal(await groups.count(), 50)
  assert.deepEqual(errors, [])
})

test('closing task correspondence preserves an active reassignment and otherwise dismisses the stack', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const p = makeProject('Project', '/fixture', 'main')
  p.workers = project.workers.map((w) => ({ ...w, archived: false, missionVersion: w.id }))
  const task = structuredClone(project.tasks[0])
  Object.assign(task, { worker: 'Ari', status: 'interrupted', assignmentVersion: 'v1' })
  Object.assign(task.attempts[1], { status: 'interrupted', endedAt: 4, turn: 'second' })
  p.tasks = [task]
  const answer = { ...reply, kind: 'message', task: undefined, remaining: undefined, receivedAt: 3 }
  p.messages = [answer, question]

  // Exercise the shell's frame stack. Only an inspection should turn Close into Back.
  const bundle = await workspaceBundle({ production: true })
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 640 } })
  page.setDefaultTimeout(4500)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/')
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    if (path === '/api/action') errors.push(route.request().postDataJSON().type)
    return route.abort()
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate((project) => {
    window.EventSource = class {
      set onmessage(fn) {
        window.publish = (p) => fn({ data: JSON.stringify({ projects: [p], online: true, signedIn: true }) })
        window.publish(project)
      }
      close() {}
    }
  }, p)
  await page.addStyleTag({ content: bundle('.css') })
  await page.addScriptTag({ content: bundle('.js') })
  await page.locator('header h1').waitFor()
  await page.keyboard.press('Control+k')
  await page.getByRole('combobox', { name: 'Search workspace' }).fill(task.title)
  await page.getByRole('option').filter({ hasText: 'Tasks' }).filter({ hasText: task.title }).press('Enter')
  const button = (name) => page.getByRole('button', { name, exact: true })
  await button('Reassign').click()
  const destination = page.getByRole('combobox', { name: 'Reassign to' })
  await destination.selectOption('Kai')
  await page.locator('summary').filter({ hasText: 'Add continuation note' }).click()
  const draft = page.getByLabel('Remaining work', { exact: true })
  const text = '  Preserve the tests.\nFinish the endpoint.  '
  await draft.fill(text)
  await page.locator('.rd-correspondence summary').press('Enter')
  const receipt = page.locator('.rd-correspondent').filter({ hasText: answer.text })
  for (const action of ['Back', 'Close']) {
    await receipt.press('Enter')
    await button('View original question').waitFor()
    if (action === 'Back') {
      // A burst of newer questions must not evict the opener behind the receipt.
      p.messages.unshift(
        ...Array.from({ length: 50 }, (_, n) => ({
          ...question,
          id: 'new-' + n,
          at: 10 + n,
          state: 'sent',
          result: undefined,
          text: 'Follow-up ' + n,
        })),
      )
      await page.evaluate((p) => window.publish(p), p)
    }
    if (action === 'Close') {
      await button('View original question').press('Enter')
      await button('View reply').waitFor()
      await button('Close').press('Enter')
      await button('View original question').waitFor()
    }
    await button(action).press('Enter')
    await draft.waitFor()
    assert.equal(await draft.inputValue(), text)
    assert.equal(await destination.inputValue(), 'Kai')
    assert.ok(await receipt.evaluate((el) => el === document.activeElement))
    assert.ok(
      await receipt.evaluate((el) => {
        const bounds = el.getBoundingClientRect()
        const body = el.closest('.rd-body').getBoundingClientRect()
        return bounds.top < body.bottom && bounds.bottom > body.top
      }),
      'focused receipt should be visible after returning',
    )
  }
  await page.getByText('Run history (2)', { exact: true }).click()
  await page.getByRole('button', { name: /Reply · Bea · Received/ }).press('Enter')
  await button('View original question').waitFor()
  await button('Close').press('Enter')
  await draft.waitFor()
  assert.equal(await draft.inputValue(), text)
  assert.equal(await destination.inputValue(), 'Kai')
  await button('Keep assignee').click()
  await receipt.click()
  await button('View original question').waitFor()
  await button('Close').click()
  await page.getByRole('dialog').waitFor({ state: 'detached' })
  assert.deepEqual(errors, [])
})
