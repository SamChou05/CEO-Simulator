import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

// Mirror the surviving records after a rejected explicit reply (peer-retry.test.mjs).
// The former asker's name now belongs to an unrelated worker.
function snapshot() {
  const p = makeProject('API', '/fixture', 'main')
  const home = { id: 'default', name: 'Home', provider: 'codex', online: true, signedIn: true }
  const office = { ...home, id: 'work', name: 'Office', accountChanged: true }
  const worker = { name: 'API Writer', skin: 1, role: 'Developer', chat: [] }
  p.workers = [
    { ...worker, id: 'asker', chat: [{ id: 'ask', role: 'user', text: 'Original instructions', at: 1 }] },
    {
      ...worker,
      id: 'expert',
      name: 'API  Writer',
      accountId: 'work',
      chat: [{ id: 'final', role: 'agent', text: 'PRIVATE FINAL', at: 4 }],
    },
    { ...worker, id: 'other', name: 'Writer' },
  ]
  p.tasks = [
    { id: 'build', title: 'Wire profile route', worker: 'asker', status: 'waiting', deps: [], at: 1 },
  ]
  const q = {
    id: 'question',
    task: 'build',
    kind: 'question',
    from: 'asker',
    to: 'expert',
    text: 'Which endpoint?',
    state: 'received',
    attempt: 'read',
    at: 2,
    receivedAt: 3,
  }
  p.messages = [{ ...q, id: 'other', text: 'Different request', to: 'other', at: 7 }, q]
  p.issues = [
    {
      id: 'decision',
      worker: q.from,
      task: q.task,
      kind: 'question',
      peerQuestion: true,
      message: q.id,
      at: 5,
      title: q.text,
      reason: 'Research ended the turn without answering Writer. Respond to unblock the sender.',
    },
  ]
  return { projects: [p], online: true, signedIn: true, accounts: [home, office] }
}

async function workspace(t, state) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const app = await workspaceBundle({ production: true })
  const page = await browser.newPage({ offline: true, viewport: { width: 1180, height: 760 } })
  page.setDefaultTimeout(4500)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<link rel="stylesheet" href="/app.css"><div id="root"></div><script src="/app.js"></script>',
      })
    if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: app('.js') })
    if (path === '/app.css') return route.fulfill({ contentType: 'text/css', body: app('.css') })
    if (path === '/relay.svg') return route.fulfill({ status: 204 })
    errors.push(path)
    return route.abort()
  })
  await page.addInitScript((initial) => {
    window.EventSource = class {
      set onmessage(fn) {
        window.publish = (s) => fn({ data: JSON.stringify(s) })
        window.publish(initial)
      }
      close() {}
    }
  }, state)
  const publish = () => page.evaluate((s) => window.publish(s), state)
  t.after(() => assert.deepEqual(errors, []))
  await page.goto('https://relay.invalid/')
  return { page, publish }
}

test('Inbox follows a received peer question through renames, account changes and reload', async (t) => {
  const state = snapshot()
  const [p] = state.projects
  p.workers[0].queuePaused = true
  const ui = await workspace(t, state)
  if (!ui) return
  const { page, publish } = ui
  const modal = page.getByRole('dialog')
  const button = (name) => modal.getByRole('button', { name, exact: true })
  const team = modal.getByRole('group', { name: 'Peer question' })
  async function review() {
    await page
      .locator('nav')
      .getByRole('button', { name: /^Inbox/ })
      .click()
    const row = page.locator('.decision-row').filter({ hasText: 'Which endpoint?' })
    assert.match(await row.innerText(), /API Writer · asker asked API Writer · expert/)
    assert.match(await row.innerText(), /Wire profile route/)
    await row.press('Enter')
    await team.getByText(/Office · Sign-in changed/).waitFor()
    await button('Send answer').waitFor()
    await modal.getByText(/saves the decision in the brief/).waitFor()
    assert.match(await team.innerText(), /Asked by\s+API Writer · asker\s+Current account · Codex · Home/)
    assert.match(await team.innerText(), /Sent to\s+API Writer · expert/)
    await modal
      .getByRole('textbox', { name: /Replies to API Writer · asker on behalf of API Writer · expert/ })
      .waitFor()
    assert.doesNotMatch(
      await modal.innerText(),
      /PRIVATE FINAL|Original instructions|Research ended|Different request/,
    )
  }
  await review()
  await modal.getByRole('button', { name: /Wire profile route/ }).press('Enter')
  await modal.getByRole('heading', { name: 'Wire profile route' }).waitFor()
  await button('Back').click()
  await button('API Writer · asker').press('Enter')
  await modal.getByText('Original instructions', { exact: true }).waitFor()
  await button('Back').click()
  await button('Review message').press('Enter')
  await modal.getByText(/No linked answer was recorded/).waitFor()
  await modal.getByText(/without adding a decision to the brief/).waitFor()
  assert.doesNotMatch(await modal.innerText(), /Different request|PRIVATE FINAL|Waiting for a response/)
  await button('Answer question').click()
  await modal
    .getByRole('textbox', { name: 'Reply to API Writer · asker on behalf of API Writer · expert' })
    .waitFor()
  await page.reload()
  await review()
  await page.setViewportSize({ width: 320, height: 660 })
  p.workers.reverse()
  state.accounts.pop()
  await publish()
  await team.getByText(/Account unavailable/).waitFor()
  assert.ok(await modal.locator('.rd-body').evaluate((n) => n.scrollWidth <= n.clientWidth))
  await button('API Writer · expert').press('Enter')
  await modal.getByText('PRIVATE FINAL', { exact: true }).waitFor()
  await button('Back').click()
  await team.waitFor()
  p.workers.push({ ...p.workers[1], name: 'Wrong worker' })
  await publish()
  await modal.getByText('Question unavailable').waitFor()
  assert.equal(await modal.locator('.rd-identity').count(), 0)
  p.workers.pop()
  await publish()
  await team.waitFor()
  p.messages.push({ ...p.messages[1], text: 'Wrong duplicate' })
  await publish()
  await modal.getByText('Question unavailable').waitFor()
  assert.equal(await button('Review message').count(), 0)
  assert.equal(await button('Send answer').count(), 0)
  assert.equal(await button('Send and resume').count(), 0)
})

test('a drafted escalated answer is bound to the reviewed issue and requesting assignment', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const state = snapshot()
  const [p] = state.projects
  const [issue] = p.issues
  issue.answerVersion = 'a'.repeat(64)
  p.tasks[0].assignmentVersion = '1'.repeat(64)
  p.workers[0].queuePaused = true
  const show = (project = p, id = issue.message) =>
    page.evaluate(
      ([p, id, s]) => window.show([p, { kind: 'message', id }, s]),
      [project, id, { ...state, projects: [project] }],
    )
  const button = (name) => page.getByRole('button', { name, exact: true })
  const events = () => page.evaluate(() => window.events.splice(0))
  const draft = page.locator('textarea[name=result]')
  const submit = button('Submit answer')
  const start = async () => {
    await button('Answer question').click()
    await draft.fill('Use /profile')
  }
  for (const change of [
    (q) => q.workers.splice(1, 1),
    (q) => q.workers.push({ ...q.workers[1] }),
    (q) => (q.tasks[0].worker = 'other'),
    (q) => (q.tasks[0].status = 'cancelled'),
    (q) => (q.messages[1].failed = true),
    (q) => (q.messages[1].withdrawnAt = 125),
    (q) => q.issues.push({ ...issue, id: 'second' }),
  ]) {
    await show()
    await start()
    const changed = structuredClone(p)
    change(changed)
    await show(changed)
    await page.getByText(/Question unavailable/).waitFor()
    assert.doesNotMatch(
      await page.locator('.rd-body').innerText(),
      /Answer for|You received|Waiting for a response|Requesting task/,
    )
    assert.equal(await draft.inputValue(), 'Use /profile')
    assert.equal(await draft.isEditable(), false)
    assert.ok(await submit.isDisabled())
    await draft.evaluate((el) => el.form.requestSubmit())
    await button('Cancel').click()
    assert.equal(await button('Answer question').count(), 0)
  }
  for (const change of [
    (q) => (q.issues[0].answerVersion = 'b'.repeat(64)),
    (q) => (q.tasks[0].assignmentVersion = '2'.repeat(64)),
    (q) => (q.messages[1].to = 'other'),
  ]) {
    await show()
    await start()
    const changed = structuredClone(p)
    change(changed)
    await show(changed)
    assert.ok(await submit.isDisabled())
    assert.equal(await draft.inputValue(), 'Use /profile')
    assert.equal(await draft.isEditable(), false)
    await draft.evaluate((el) => el.form.requestSubmit())
    await button('Cancel').click()
  }
  assert.deepEqual(await events(), [])
  issue.answerVersion = 'c'.repeat(64)
  await show()
  await start()
  await submit.press('Enter')
  assert.deepEqual(
    (await events()).filter((e) => e.type),
    [
      {
        type: 'ack',
        data: { id: issue.message, result: 'Use /profile', expectedAnswerVersion: issue.answerVersion },
      },
    ],
  )
  // A legacy escalation can still be answered without a version.
  delete issue.answerVersion
  await show(p, 'other')
  await show()
  await start()
  await submit.press('Enter')
  assert.deepEqual(
    (await events()).filter((e) => e.type),
    [{ type: 'ack', data: { id: issue.message, result: 'Use /profile' } }],
  )
  // Ordinary question receipts have no escalation guard.
  await show(p, 'other')
  await start()
  await submit.press('Enter')
  assert.deepEqual(
    (await events()).filter((e) => e.type),
    [{ type: 'ack', data: { id: 'other', result: 'Use /profile' } }],
  )
  assert.deepEqual(errors, [])
})

for (const quick of [false, true]) {
  test(
    (quick ? 'Quick search' : 'Messages') + ' finds only a received peer question awaiting an Inbox answer',
    async (t) => {
      const state = snapshot()
      const [p] = state.projects
      const [other, q] = p.messages
      other.receivedAt = 8
      other.attempt = 'separate'
      const [issue] = p.issues
      const cue = 'Answer in Inbox'
      const ui = await workspace(t, state)
      if (!ui) return
      const { page, publish } = ui
      await page.locator('header h1').waitFor()
      const dialog = page.getByRole('dialog', { name: 'Quick search' })
      const rows = quick ? dialog.getByRole('option') : page.locator('.records .record')
      const search = quick ? dialog.getByRole('combobox') : page.locator('.work input[type=search]')
      async function open() {
        if (quick) {
          await page.keyboard.press('Control+k')
          await dialog.getByRole('button', { name: 'Messages', exact: true }).click()
        } else
          await page
            .locator('nav')
            .getByRole('button', { name: /^Messages/ })
            .click()
      }
      await open()
      const row = rows.filter({ hasText: q.text })
      assert.match(await row.innerText(), /Received/)
      assert.doesNotMatch(await rows.filter({ hasText: other.text }).innerText(), /Answer in Inbox/)
      assert.ok(
        (await row.innerText()).includes(cue),
        'Missing Answer in Inbox on ' + (await row.innerText()),
      )
      await search.fill(cue)
      await rows.filter({ hasText: other.text }).waitFor({ state: 'detached' })
      assert.equal(await rows.count(), 1)
      assert.match(await row.innerText(), /Received/)
      assert.match(await row.innerText(), /API Writer · asker.*API +Writer · expert/s)
      await row.click()
      const receipt = page.getByRole('dialog')
      await receipt.getByText(q.text, { exact: true }).first().waitFor()
      await receipt.getByRole('button', { name: /Review question/ }).waitFor()
      await page.keyboard.press('Escape')
      await receipt.waitFor({ state: 'detached' })
      if (quick) await open()
      await search.fill('')
      await row.getByText(/Answer in Inbox/).waitFor()
      issue.closed = 'Answered'
      await publish()
      await row.getByText(/Answer in Inbox/).waitFor({ state: 'detached' })
      assert.match(await row.innerText(), /Received/)
      delete issue.closed
      await publish()
      await row.getByText(/Answer in Inbox/).waitFor()
      // A linked reply suppresses a stale escalation even before its issue closes.
      p.messages.unshift({
        id: 'answer',
        kind: 'message',
        replyTo: q.id,
        from: q.to,
        to: q.from,
        at: 9,
        text: 'Use the published route',
        state: 'sent',
      })
      await publish()
      await rows.filter({ hasText: 'Use the published route' }).waitFor()
      assert.equal(await rows.filter({ hasText: cue }).count(), 0)
    },
  )
}
