import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

function fixture() {
  const p = makeProject('Release', '/fixture', 'main')
  p.workers = ['api', 'web'].map((id, skin) => ({
    id,
    skin,
    name: 'Sky',
    role: 'Developer',
    chat: [],
    queuePaused: true,
  }))
  const [api, web] = p.workers
  const direct = {
    id: 'incoming',
    kind: 'message',
    from: api.id,
    to: web.id,
    text: 'Inspect migration',
    at: 1,
    state: 'sent',
    resumeVersion: 'a'.repeat(64),
  }
  const question = {
    id: 'ask',
    kind: 'question',
    from: web.id,
    to: api.id,
    text: 'Which field?',
    at: 2,
    state: 'acted',
    receivedAt: 3,
    actedAt: 4,
    result: 'Display name',
  }
  const reply = {
    ...direct,
    id: 'answer',
    replyTo: question.id,
    text: question.result,
    at: 4,
    resumeVersion: 'b'.repeat(64),
  }
  p.messages = [reply, question, direct]
  p.tasks.push({ id: 'other', worker: web.id, title: 'Check styles', status: 'queued', deps: [], at: 5 })
  return { p, api, web, direct, question, reply }
}

const resume = (panel) => panel.getByRole('button', { name: 'Resume agent queue', exact: true })

test('direct and linked receipts resume the intended agent once without leaving the panel', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium to check recipient queues')
  }
  t.after(() => browser.close())
  const output = await workspaceBundle({ fonts: true, production: true })
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 660 } })
  page.setDefaultTimeout(4000)
  const errors = []
  const actions = []
  const { p, web, direct, question, reply } = fixture()
  const snapshot = { projects: [p], online: true, signedIn: true }
  let response
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/')
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    if (path === '/relay.svg') return route.fulfill({ status: 204 })
    if (path === '/api/state') return route.fulfill({ json: snapshot })
    if (path === '/api/action') {
      actions.push(route.request().postDataJSON())
      await response.promise
      return route.fulfill({ json: { result: true } })
    }
    errors.push(path)
    return route.abort()
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate((snapshot) => {
    window.EventSource = class {
      set onmessage(handler) {
        window.publish = (next) => handler({ data: JSON.stringify(next) })
        window.publish(snapshot)
      }
      close() {}
    }
  }, snapshot)
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  await page.locator('header h1').waitFor()
  const dialog = page.getByRole('dialog')
  const button = resume(dialog)
  const thread = dialog.getByRole('button', { name: /^Open .*’s thread$/ })
  for (const [receipt, target] of [
    [direct, direct],
    [question, reply],
  ]) {
    if (receipt === question) {
      web.queuePaused = true
      p.paused = true
      await page.evaluate((snapshot) => window.publish(snapshot), snapshot)
    }
    await page.keyboard.press('ControlOrMeta+k')
    await page.getByRole('combobox', { name: 'Search workspace' }).fill(receipt.text)
    await page
      .getByRole('option')
      .filter({ hasText: receipt === question ? 'Question · Reply' : direct.text })
      .press('Enter')
    await dialog.getByText(receipt.text, { exact: true }).waitFor()
    assert.ok(await thread.isVisible())
    const queue = dialog.getByRole('status').filter({ hasText: 'queue is paused' })
    assert.match(await queue.innerText(), /Sky \(web\).*entire agent queue.*tasks.*messages/is)
    if (p.paused) assert.match(await queue.innerText(), /project queue will stay paused/i)
    assert.ok(await dialog.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    assert.ok(
      await button.evaluate((el) => {
        const box = el.getBoundingClientRect()
        return box.left >= 0 && box.right <= innerWidth
      }),
    )

    response = Promise.withResolvers()
    const sent = page.waitForRequest('**/api/action')
    await button.press('Enter')
    const { key, ...post } = (await sent).postDataJSON()
    assert.ok(key)
    assert.deepEqual(post, {
      type: 'resumeRecipient',
      project: p.id,
      worker: web.id,
      id: target.id,
      expectedVersion: target.resumeVersion,
    })
    await page.keyboard.press('Enter')
    assert.ok(await button.isDisabled())
    // Acknowledgement can arrive before a snapshot reflects the resumed queue.
    response.resolve()
    await dialog.getByText(/Resume saved/).waitFor()
    assert.equal(await button.count(), 0)
    web.queuePaused = false
    await page.evaluate((snapshot) => window.publish(snapshot), snapshot)
    await thread.waitFor({ state: 'hidden' })
    assert.ok(await dialog.getByText(receipt.text, { exact: true }).isVisible())
    if (receipt === question) assert.ok(await dialog.getByRole('button', { name: 'View reply' }).isVisible())
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
  }
  assert.equal(actions.length, 2)
  assert.notEqual(actions[0].key, actions[1].key)
  assert.deepEqual(errors, [])
})

test('blocked deliveries, stale snapshots and unsent drafts never enable resume', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const { p, api, web, direct, question, reply } = fixture()
  const show = (change, panel = { id: direct.id }) =>
    page.evaluate(
      (args) => window.show(args),
      [
        { ...p, ...change },
        { kind: 'message', ...panel },
      ],
    )
  const button = resume(page)
  const unavailable = async () =>
    assert.equal(await button.evaluateAll((rows) => rows.some((b) => !b.disabled)), false)
  await show({})
  assert.ok(await button.isEnabled())
  await page.getByRole('button', { name: 'Open Sky (web)’s thread' }).press('Enter')
  assert.deepEqual(await page.evaluate(() => window.events.splice(0)), [{ kind: 'thread', id: web.id }])
  const hold = { id: 'hold', kind: 'effort', title: 'Choose effort', worker: web.id }
  for (const change of [
    { activityStale: true },
    { storageHold: true },
    { demo: true },
    { workers: [api, { ...web, archived: true }] },
    { workers: [api, web, { ...web }] },
    { workers: [api, { ...web, queuePaused: false }] },
    { issues: [{ ...hold, message: direct.id }] },
    { messages: [direct, { ...direct }] },
    ...[
      { attempt: 'running' },
      { defer: true },
      { reservedFor: 'other' },
      { deliveryHold: 'ambiguous' },
      { withdrawnAt: 12 },
      { state: 'received' },
      { failed: true },
      { dismissed: true },
      { resumeVersion: undefined },
      { resumeVersion: 'invalid' },
    ].map((change) => ({ messages: [{ ...direct, ...change }] })),
  ]) {
    await show(change)
    await unavailable()
  }
  await show({ issues: [{ ...hold, message: reply.id }] }, { id: question.id })
  await page.getByText(/Reply to .*On hold/).waitFor()
  await unavailable()
  await show({}, { worker: api.id, source: web.id })
  await page.getByText(/You can send now/).waitFor()
  await unavailable()
  await page.getByRole('button', { name: /^Open .*’s thread$/ }).press('Enter')
  assert.deepEqual(await page.evaluate(() => window.events), [{ kind: 'thread', id: web.id }])
  assert.deepEqual(errors, [])
})

test('Review queue inspects the paused recipient’s work without resuming or switching agents', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 660 })
  await page.locator('.shade').evaluate((el) => (el.className = 'shade panel-message'))
  const { p, api, web, direct, reply, question } = fixture()
  const deferred = { ...direct, id: 'later', at: 6, defer: true, text: 'Deferred findings' }
  delete deferred.resumeVersion
  const other = { ...direct, id: 'unrelated', at: 7, from: web.id, to: api.id, text: 'Other agent only' }
  p.messages.unshift(other, deferred)
  const [task] = p.tasks
  const waiting = { ...task, id: 'after', title: 'Review contrast', status: 'waiting', deps: [task.id] }
  p.tasks.push(waiting, { ...task, id: 'unrelated-task', worker: api.id, title: 'Other agent task' })
  api.resumeQueue = { tasks: ['unrelated-task'], messages: [other.id], deferred: [] }
  web.resumeQueue = {
    tasks: [task.id, waiting.id],
    messages: [direct.id, reply.id],
    deferred: [deferred.id],
    next: [direct.id],
  }
  const show = (id = question.id) => page.evaluate((args) => window.show(args), [p, { kind: 'message', id }])
  const events = () => page.evaluate(() => window.events.splice(0))
  await show()
  assert.ok(await resume(page).isEnabled())
  const summary = page.locator('summary').filter({ hasText: 'Review queue' })
  const review = page.locator('details').filter({ has: summary })
  const body = page.locator('.rd-body')
  assert.match(
    await body.innerText(),
    /Sky \(web\).*2 messages · 2 tasks · 1 deferred.*Another message may arrive first.*Deferred findings may attach/s,
  )
  await summary.press('Enter')
  assert.doesNotMatch(await review.textContent(), /Other agent|Inspect migration|Deferred findings/)
  assert.equal(await review.getByText(/May arrive next/).count(), 1)
  assert.ok(await body.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  assert.deepEqual(await events(), [])
  const follow = async (label, kind, id) => {
    await review.getByRole('button', { name: label }).press('Enter')
    assert.deepEqual(await events(), [{ kind, id }])
  }
  await follow(/Open receipt 1.*May arrive next/, 'message', direct.id)
  await follow(/Open receipt 2.*Reply/, 'message', reply.id)
  await follow(/Review contrast/, 'task', waiting.id)
  await follow(/Open receipt 3.*Deferred/, 'message', deferred.id)
  // An active recipient has no projected first candidate.
  web.run = { key: 'busy', turn: 'active' }
  delete web.resumeQueue.next
  direct.resumeVersion = 'c'.repeat(64)
  await show(direct.id)
  assert.ok(await resume(page).isEnabled())
  assert.match(await body.innerText(), /active turn may receive/)
  assert.match(await review.textContent(), /This receipt · Message from Sky \(api\)/)
  assert.equal(await review.locator('button').filter({ hasText: 'Open receipt 1' }).count(), 0)
  assert.doesNotMatch(await body.textContent(), /May arrive next|Another message may arrive first/)
  // A projected ID must never open another Sky's task.
  web.resumeQueue.tasks.push('unrelated-task')
  await show(direct.id)
  assert.equal(await summary.count(), 0)
  await page.getByText(/Queue details are unavailable/).waitFor()
  web.resumeQueue.tasks.pop()
  await show(direct.id)
  assert.equal(await summary.count(), 1)
  p.activityStale = true
  await show(direct.id)
  assert.equal(await summary.count(), 0)
  assert.equal(await resume(page).count(), 0)
  assert.deepEqual(await events(), [])
  assert.deepEqual(errors, [])
})
