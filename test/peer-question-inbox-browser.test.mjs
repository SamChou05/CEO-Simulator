import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { recordAnswer } from '../server/decisions.mjs'
import { brief } from '../server/project-brief.mjs'
import { short } from '../server/turn-context.mjs'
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

test('Inbox previews the exact shared decision for two questions with the same shortened title', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 650 })
  const state = snapshot()
  const [p] = state.projects
  const [issue] = p.issues
  const [similar, original] = p.messages
  const prefix = 'Which endpoint handles ' + 'mobile '.repeat(16)
  original.text = prefix + 'accounts?'
  similar.text = prefix + 'OTHER CASE?'
  issue.title = short(original.text)
  issue.answerVersion = 'a'.repeat(64)
  p.tasks[0].assignmentVersion = 'b'.repeat(64)
  const show = () => page.evaluate((data) => window.show(data), [p, { kind: 'issue', id: issue.id }, state])
  await show()
  await page.getByText(/The brief uses a shorter question/).waitFor()
  assert.equal(await page.getByText(/same title/).count(), 0)
  const input = page.getByRole('textbox', { name: /Your decision/ })
  await input.fill('  For mobile accounts, use /me.\nKeep /user for the web.   ')
  p.issues.push({ ...issue, id: 'other-case', message: similar.id, title: short(similar.text) })
  await show()
  await page.getByText(/same title/).waitFor()
  const toggle = page.getByText('Preview shared decision', { exact: true })
  await toggle.press('Enter')
  const box = page.locator('details').filter({ has: toggle })
  const preview = box.locator('.rd-copy')
  const expected = issue.title + ' For mobile accounts, use /me.\nKeep /user for the web.'
  assert.equal(await preview.textContent(), expected)
  assert.doesNotMatch(await box.innerText(), /PRIVATE FINAL|OTHER CASE|API Writer|Original instructions/)
  assert.ok(await box.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  assert.deepEqual(await page.evaluate(() => window.events), [])
  await page.getByRole('button', { name: 'Send answer' }).press('Enter')
  const [event] = await page.evaluate(() => window.events.filter((e) => e.type))
  assert.deepEqual(event, {
    type: 'resolve',
    data: {
      id: issue.id,
      answer: expected.slice(issue.title.length + 1),
      expectedAnswerVersion: issue.answerVersion,
    },
  })
  recordAnswer(p, p.workers[0], issue, event.data.answer)
  assert.deepEqual(brief(p).decisions, [expected])
  assert.deepEqual(errors, [])
})

test('Reply only uses the exact Inbox draft and requires a current versioned Codex exchange', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 568 })
  const state = snapshot()
  const [p] = state.projects
  const [issue] = p.issues
  issue.answerVersion = 'a'.repeat(64)
  p.tasks[0].assignmentVersion = '1'.repeat(64)
  const show = (data = state) =>
    page.evaluate((s) => window.show([s.projects[0], { kind: 'issue', id: 'decision' }, s]), data)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const reply = button('Reply only')
  const save = button('Send answer')
  const draft = page.getByRole('textbox', { name: /Your decision/ })
  for (const change of [
    (q) => delete q.issues[0].answerVersion,
    (q) => delete q.tasks[0].assignmentVersion,
    (q) => (q.workers[0].provider = 'claude'),
    (q) => (q.workers[1].provider = 'claude'),
    (_, s) => (s.accounts[1].provider = 'claude'),
    (_, s) => s.accounts.pop(),
    (q) => (q.workers[1].threadAccountMismatch = true),
    (q) => (q.workers[1].run = { delivery: issue.message }),
    (q) => (q.activityStale = true),
  ]) {
    const changed = structuredClone(state)
    change(changed.projects[0], changed)
    await show(changed)
    assert.equal(await reply.count(), 0)
    assert.equal(await save.count(), 1)
  }
  await show()
  assert.equal(await reply.getAttribute('type'), 'button')
  assert.ok(await reply.isDisabled())
  assert.match(await page.locator('.rd-body').innerText(), /visible reply in the thread.*saves the decision/s)
  await draft.fill('Discard this outdated answer')
  await reply.focus()
  await page.keyboard.down('Space')
  issue.answerVersion = 'b'.repeat(64)
  await show()
  await page.keyboard.up('Space')
  assert.equal(await draft.inputValue(), '')
  await draft.fill('  Use /me.  ')
  await save.focus()
  await page.keyboard.press('Tab')
  assert.ok(await reply.evaluate((el) => document.activeElement === el))
  assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  assert.deepEqual(await page.evaluate(() => window.events), [])
  await page.keyboard.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.events), [
    {
      type: 'ack',
      data: { id: issue.message, result: 'Use /me.', expectedAnswerVersion: issue.answerVersion },
    },
  ])
  assert.deepEqual(errors, [])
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
        } else {
          const nav = page.getByRole('navigation', { name: 'Workspace', exact: true })
          await nav.getByRole('button', { name: 'More', exact: true }).click()
          await nav.getByRole('button', { name: 'Messages', exact: true }).click()
        }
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

test('Quick search keeps both sides of a peer question readable and never transfers an Inbox selection', async (t) => {
  const state = snapshot()
  const [p] = state.projects
  const [issue] = p.issues
  const ui = await workspace(t, state)
  if (!ui) return
  const { page, publish } = ui
  await page.setViewportSize({ width: 320, height: 740 })
  await page.locator('header h1').waitFor()
  await page.keyboard.press('Control+k')
  const dialog = page.getByRole('dialog', { name: 'Quick search' })
  const search = dialog.getByRole('combobox')
  const rows = dialog.getByRole('option')
  const inbox = rows.filter({ hasText: 'Open' })
  const message = rows.filter({ hasText: 'Received' })
  await search.fill('endpoint expert')
  await inbox.waitFor()
  await message.waitFor()
  assert.equal(await rows.count(), 2)
  const cue = message.getByText('Answer in Inbox', { exact: true })
  await cue.waitFor()
  const fits = (el) => {
    const box = el.closest('.quick-text').getBoundingClientRect()
    const rect = el.getBoundingClientRect()
    return rect.left >= box.left - 1 && rect.right <= box.right + 1 && el.scrollHeight <= el.clientHeight + 1
  }
  assert.ok(await cue.evaluate(fits))
  for (const row of [inbox, message]) {
    assert.match(await row.innerText(), /API Writer · asker → API +Writer · expert/)
    assert.ok(await row.locator('.quick-route').evaluate(fits))
  }
  if ((await inbox.getAttribute('aria-selected')) !== 'true') await search.press('ArrowDown')
  assert.equal(await inbox.getAttribute('aria-selected'), 'true')
  p.workers[0].name = p.workers[1].name = 'Platform Writer'
  p.workers.reverse()
  await publish()
  await inbox.getByText(/Platform Writer · asker → Platform Writer · expert/).waitFor()
  assert.ok(await inbox.locator('.quick-route').evaluate(fits))
  issue.closed = 'Answered'
  await publish()
  await inbox.waitFor({ state: 'detached' })
  await dialog.getByText(/This selection changed/).waitFor()
  await search.press('Enter')
  assert.equal(await rows.count(), 1)
  assert.doesNotMatch(await message.innerText(), /Answer in Inbox/)
  await search.press('ArrowDown')
  await search.press('Enter')
  await page.getByRole('dialog').getByText(issue.title, { exact: true }).first().waitFor()
})

function recordReply(p, issue, q, text) {
  issue.closed = text
  delete issue.answerVersion
  Object.assign(q, { state: 'acted', result: text, actedAt: 10, actedByUser: true })
  p.messages.unshift({
    id: 'reply',
    kind: 'message',
    from: q.to,
    to: q.from,
    text,
    at: 10,
    state: 'sent',
    replyTo: q.id,
    resume: q.task,
    createdByUser: true,
  })
}

for (const action of ['Send answer', 'Reply only', 'Submit answer']) {
  const inbox = action !== 'Submit answer'
  const post = action === 'Send answer' ? 'resolve' : 'ack'
  test(
    (inbox ? 'Inbox ' : 'Receipt ') +
      action +
      ' checks a lost peer answer without resending or replacing newer edits',
    async (t) => {
      const state = snapshot()
      const [p] = state.projects
      const [issue] = p.issues
      const q = p.messages.find((m) => m.id === issue.message)
      issue.answerVersion = 'a'.repeat(64)
      p.tasks[0].assignmentVersion = '1'.repeat(64)
      const ui = await workspace(t, state)
      if (!ui) return
      const { page } = ui
      const answer = 'Use the profile endpoint'
      const requests = []
      const commands = []
      // No SSE after boot. First POST never commits, second commits but loses its response.
      await page.route('**/api/action', (route) => {
        const command = route.request().postDataJSON()
        requests.push(command.type)
        commands.push(command)
        if (commands.length === 2) {
          const text = post === 'resolve' ? command.answer : command.result
          recordReply(p, issue, q, text)
        }
        return route.abort()
      })
      await page.route('**/api/state', (route) => {
        requests.push(route.request().method())
        return route.fulfill({ json: state })
      })
      await page
        .locator('nav')
        .getByRole('button', { name: /^Inbox/ })
        .click()
      const row = page.locator('.decision-row').filter({ hasText: q.text })
      await row.press('Enter')
      const modal = page.getByRole('dialog')
      const button = (name) => modal.getByRole('button', { name, exact: true })
      if (!inbox) {
        await button('Review message').click()
        await button('Answer question').click()
      }
      const draft = modal.getByRole('textbox', { name: inbox ? /Your decision/ : /Reply to/ })
      const submit = button(action)
      const check = button('Check saved answer')
      async function lose() {
        await submit.press('Enter')
        await check.waitFor()
        assert.equal(await submit.count(), 0)
        assert.equal(await button('Send answer').count(), 0)
        assert.equal(await button('Reply only').count(), 0)
        await draft.evaluate((el) => el.form.requestSubmit())
      }
      await draft.fill(answer)
      await lose()
      if (inbox) {
        await page.keyboard.press('Escape')
        await modal.waitFor({ state: 'detached' })
        await row.press('Enter')
        assert.equal(await draft.inputValue(), answer)
        assert.equal(await check.count(), 1, 'Reopening must retain the unconfirmed answer check')
        assert.equal(await submit.count(), 0)
      }
      assert.deepEqual(requests, [post])
      await check.click()
      await submit.waitFor()
      assert.deepEqual(requests, [post, 'GET'])
      assert.equal(await draft.inputValue(), answer)
      await lose()
      for (const command of commands) {
        assert.equal(command.id, post === 'resolve' ? issue.id : q.id)
        assert.equal(command.expectedAnswerVersion, 'a'.repeat(64))
        assert.equal(post === 'resolve' ? command.answer : command.result, answer)
      }
      await draft.fill('Keep this newer draft')
      assert.deepEqual(requests, [post, 'GET', post])
      await check.click()
      await modal.getByText(/saved answer differs/i).waitFor()
      assert.equal(await draft.inputValue(), 'Keep this newer draft')
      assert.equal(await submit.count(), 0)
      await draft.fill(inbox ? answer : '')
      await check.click()
      await check.waitFor({ state: 'detached' })
      if (inbox) {
        await modal.getByText(answer, { exact: true }).waitFor()
        if (action === 'Reply only')
          await modal.getByText('No verified link to a project decision.').waitFor()
        await button('Review message').click()
      }
      await button('View reply').click()
      await button('View original question').waitFor()
      assert.match(await modal.innerText(), new RegExp(answer))
      assert.deepEqual(requests, [post, 'GET', post, 'GET', 'GET'])
    },
  )
}

for (const [source, action, lost] of [
  ['Inbox after an open check', 'Send answer', true],
  ['Inbox during a successful send', 'Send answer', false],
  ['Reply only', 'Reply only', false],
  ['Receipt during a successful send', 'Submit answer', false],
]) {
  const inbox = action !== 'Submit answer'
  test(
    source +
      ' keeps a newer edit as a read-only copy beside the delivered answer when the response arrives late',
    async (t) => {
      const state = snapshot()
      const [p] = state.projects
      const [issue] = p.issues
      const q = p.messages.find((m) => m.id === issue.message)
      issue.answerVersion = 'a'.repeat(64)
      p.tasks[0].assignmentVersion = '1'.repeat(64)
      const ui = await workspace(t, state)
      if (!ui) return
      const { page, publish } = ui
      const answer = 'Use the profile endpoint'
      const newer = 'I still need this edit'
      let posts = 0
      let complete
      const pending = new Promise((resolve) => {
        complete = resolve
      })
      await page.route('**/api/action', async (route) => {
        posts++
        if (lost) return route.abort()
        await pending
        return route.fulfill({ json: { result: true } })
      })
      await page.route('**/api/state', (route) => route.fulfill({ json: state }))
      await page
        .locator('nav')
        .getByRole('button', { name: /^Inbox/ })
        .click()
      await page.locator('.decision-row').filter({ hasText: q.text }).press('Enter')
      const modal = page.getByRole('dialog')
      const button = (name) => modal.getByRole('button', { name, exact: true })
      if (!inbox) {
        await button('Review message').click()
        await button('Answer question').click()
      }
      const field = modal.getByRole('textbox')
      await field.fill(answer)
      const submit = button(action)
      await Promise.all([page.waitForRequest('**/api/action'), submit.click()])
      if (action === 'Reply only') {
        assert.ok(await submit.isDisabled())
        assert.ok(await button('Send answer').isDisabled())
        await field.evaluate((el) => el.form.requestSubmit())
      }
      if (lost) {
        await button('Check saved answer').click()
        await submit.waitFor()
      }
      await field.fill(newer)
      recordReply(p, issue, q, answer)
      if (lost) await publish()
      else {
        await Promise.all([page.waitForResponse('**/api/state'), Promise.resolve().then(complete)])
      }
      await modal.getByText(answer, { exact: true }).first().waitFor()
      const unsent = modal.getByRole('textbox', { name: inbox ? /Unsent draft/ : /Unsent answer/ })
      assert.equal(await unsent.inputValue(), newer)
      assert.equal(await unsent.isEditable(), false)
      assert.equal(posts, 1)
    },
  )
}

for (const inbox of [true, false]) {
  test(
    (inbox ? 'Inbox' : 'Receipt') +
      ' keeps a saved peer answer guarded through a failed refresh and stale read',
    async (t) => {
      const state = snapshot()
      const [p] = state.projects
      const [issue] = p.issues
      const q = p.messages.find((m) => m.id === issue.message)
      issue.answerVersion = 'a'.repeat(64)
      p.tasks[0].assignmentVersion = '1'.repeat(64)
      const ui = await workspace(t, state)
      if (!ui) return
      const { page } = ui
      const answer = 'Use the published endpoint'
      const posts = []
      let reads = 0
      await page.route('**/api/action', (route) => {
        posts.push(route.request().postDataJSON().type)
        return route.fulfill({ json: { result: true } })
      })
      await page.route('**/api/state', (route) => {
        // No stream. Two failed reads are followed by a stale open question.
        if (++reads <= 2) return route.abort()
        if (reads === 4) recordReply(p, issue, q, answer)
        return route.fulfill({ json: state })
      })
      await page
        .locator('nav')
        .getByRole('button', { name: /^Inbox/ })
        .click()
      const modal = page.getByRole('dialog')
      const button = (name) => modal.getByRole('button', { name, exact: true })
      const check = button('Check saved answer')
      const submit = button(inbox ? 'Send answer' : 'Submit answer')
      async function open() {
        await page.locator('.decision-row').filter({ hasText: q.text }).click()
        if (!inbox) {
          await button('Review message').click()
          const edit = button('Answer question')
          await edit.or(check).first().waitFor()
          if (await edit.isVisible()) await edit.click()
        }
      }
      await open()
      await modal.getByRole('textbox').fill(answer)
      await Promise.all([
        page.waitForEvent('requestfailed', (r) => r.url().endsWith('/api/state')),
        submit.press('Enter'),
      ])
      // Either the original editor or the reopened row must remember the save.
      await page.waitForFunction(
        () =>
          !document.querySelector('[role="dialog"]') || /check saved answer/i.test(document.body.innerText),
      )
      if (!(await modal.isVisible())) await open()
      const ready = check.and(page.locator(':enabled'))
      await ready.waitFor()
      assert.match(await modal.innerText(), /answer saved/i)
      assert.doesNotMatch(await modal.innerText(), /decision needed|needs you/i)
      assert.equal(await modal.getByRole('textbox').count(), 0)
      assert.equal(await button('Answer question').count(), 0)
      assert.equal(await submit.and(page.locator(':enabled')).count(), 0)
      await check.click()
      await modal.getByText(/Couldn’t refresh the receipt/).waitFor()
      assert.doesNotMatch(await modal.innerText(), /your draft/i)
      await Promise.all([page.waitForResponse('**/api/state'), check.click()])
      await ready.waitFor()
      assert.equal(await submit.and(page.locator(':enabled')).count(), 0)
      await check.click()
      await modal.getByText(answer, { exact: true }).first().waitFor()
      await button('View reply').waitFor()
      assert.deepEqual(posts, [inbox ? 'resolve' : 'ack'])
      assert.equal(reads, 4)
    },
  )
}

test('verified escalations distinguish the developer asking for an agent from the reply destination', async (t) => {
  const state = snapshot()
  const [p] = state.projects
  const question = p.messages[1]
  question.createdByUser = true
  const ui = await workspace(t, state)
  if (!ui) return
  const { page, publish } = ui
  const nav = page.locator('nav')
  const author = 'You for API Writer · asker'
  const pair = author + ' asked API Writer · expert'
  await page.getByRole('button', { name: 'Overview', exact: true }).press('Enter')
  const overview = page.getByRole('region', { name: 'Needs you' })
  await overview.getByRole('button', { name: /You for API Writer · asker → API Writer · expert/ }).waitFor()
  await overview.getByTitle('Open API Writer · asker thread in API').waitFor()
  await nav.getByRole('button', { name: /^Inbox/ }).click()
  await page.setViewportSize({ width: 320, height: 680 })
  const row = page.locator('.decision-row').filter({ hasText: 'Which endpoint?' })
  await row.getByText(author, { exact: true }).waitFor()
  assert.ok((await row.innerText()).includes(pair))
  assert.ok(await row.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  p.messages.push({ ...question })
  await publish()
  await row.getByText('Question details unavailable').waitFor()
  assert.doesNotMatch(await row.innerText(), /You for/)
  p.messages.pop()
  question.createdByUser = false
  question.actedByUser = true
  await publish()
  await row.getByText('API Writer · asker', { exact: true }).waitFor()
  assert.doesNotMatch(await row.innerText(), /You for/)
  question.createdByUser = true
  delete question.actedByUser
  await publish()
  await row.getByText(author, { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Attention center', exact: true }).press('Enter')
  await page.locator('.ac-preview').filter({ hasText: pair }).press('Enter')
  const request = page.locator('.ac-request')
  await request.getByRole('button', { name: author, exact: true }).waitFor()
  await request.getByRole('button', { name: 'View message · ' + pair, exact: true }).waitFor()
  await request.getByRole('button', { name: 'Answer question · ' + pair, exact: true }).press('Enter')
  await page
    .getByRole('textbox', { name: 'Replies to API Writer · asker on behalf of API Writer · expert' })
    .waitFor()
})

for (const escalated of [false, true]) {
  test(
    'Quick search credits a question sent on behalf of an agent ' +
      (escalated ? 'in Inbox' : 'without escalation'),
    async (t) => {
      const state = snapshot()
      const [p] = state.projects
      const [other, q] = p.messages
      q.createdByUser = true
      Object.assign(other, { text: 'Alternate endpoint?', receivedAt: 8, attempt: 'separate' })
      if (!escalated) p.issues = []
      const ui = await workspace(t, state)
      if (!ui) return
      const { page, publish } = ui
      await page.setViewportSize({ width: 320, height: 660 })
      await page.locator('header h1').waitFor()
      await page.keyboard.press('Control+k')
      const dialog = page.getByRole('dialog', { name: 'Quick search' })
      const rows = dialog.getByRole('option')
      await dialog.getByRole('combobox').fill('endpoint')
      const hits = rows.filter({ hasText: q.text })
      const receipt = hits.filter({ hasText: 'Received' })
      await receipt.waitFor()
      p.workers[0].name = p.workers[1].name = 'Platform Writer'
      p.workers.reverse()
      await publish()
      const route = 'Platform Writer · asker → Platform Writer · expert'
      await receipt.getByText(route, { exact: false }).waitFor()
      const agent = rows.filter({ hasText: other.text })
      assert.match(await agent.innerText(), /Platform Writer · asker → Writer/)
      assert.doesNotMatch(await agent.innerText(), /You for/)
      assert.equal(await hits.count(), escalated ? 2 : 1)
      const inbox = hits.filter({ hasText: 'Open' })
      const routes = await hits.allInnerTexts()
      for (const row of escalated ? [inbox, receipt] : [receipt]) {
        assert.ok(await row.locator('.quick-text').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      }
      const modal = page.getByRole('dialog')
      if (escalated) {
        await inbox.click()
        await modal.getByRole('group', { name: 'Peer question' }).waitFor()
        await modal.getByRole('button', { name: 'Review message', exact: true }).click()
      } else await receipt.click()
      await modal.getByText(q.text, { exact: true }).first().waitFor()
      assert.match(await modal.innerText(), /You asked on behalf of Platform Writer (?:· asker|\(asker\))/)
      assert.equal(await modal.getByRole('button', { name: /Review question/ }).count(), escalated ? 1 : 0)
      assert.doesNotMatch(await modal.innerText(), /Alternate endpoint/)
      for (const text of routes) assert.ok(text.includes('You for ' + route), text)
    },
  )
}

test('one in-flight peer answer across reopened Inbox and receipt editors', async (t) => {
  const state = snapshot()
  const [p] = state.projects
  const [issue] = p.issues
  const version = 'a'.repeat(64)
  issue.answerVersion = version
  p.tasks[0].assignmentVersion = '1'.repeat(64)
  const other = p.messages[0]
  other.receivedAt = 8
  p.issues.push({
    ...issue,
    id: 'other-issue',
    message: other.id,
    title: other.text,
    at: 9,
    answerVersion: 'f'.repeat(64),
  })
  const ui = await workspace(t, state)
  if (!ui) return
  const { page, publish } = ui
  const requests = []
  const gates = Array.from({ length: 4 }, () => Promise.withResolvers())
  await page.route('**/api/action', async (route) => {
    const index = requests.push(route.request().postDataJSON()) - 1
    await gates[index]?.promise
    if (index === 0) return route.fulfill({ status: 409, json: { error: 'Rejected answer' } })
    if (index === 1) return route.abort()
    return route.fulfill({ json: { result: 'saved-reply' } })
  })
  await page.route('**/api/state', (route) => route.fulfill({ json: state }))
  await page
    .locator('nav')
    .getByRole('button', { name: /^Inbox/ })
    .click()
  const row = page.locator('.decision-row').filter({ hasText: issue.title })
  const modal = page.getByRole('dialog')
  const button = (name) => modal.getByRole('button', { name, exact: true })
  const draft = modal.getByLabel(/Your decision/)
  const pending = modal.getByText('Sending answer…')
  const send = button('Send answer')
  const reply = button('Reply only')
  const check = button('Check saved answer')
  const submit = (control) => Promise.all([page.waitForRequest('**/api/action'), control.press('Enter')])
  async function reopen() {
    await button('Close').click()
    await row.press('Enter')
    await pending.waitFor()
    assert.ok(await send.isDisabled())
    assert.ok(await reply.isDisabled())
    assert.equal(await check.count(), 0)
    await draft.evaluate((el) => el.form.requestSubmit())
    await button('Review message').click()
    await pending.waitFor()
    assert.equal(await button('Answer question').count(), 0)
    await button('Back').click()
  }
  await row.press('Enter')
  await draft.fill('Initial answer')
  await submit(send)
  await button('Close').click()
  await page.locator('.decision-row').filter({ hasText: other.text }).press('Enter')
  assert.equal(await draft.inputValue(), '')
  await draft.fill('Unrelated draft')
  assert.ok(await send.isEnabled())
  await reopen()
  assert.equal(await draft.inputValue(), 'Initial answer')
  await draft.fill('Newer edit')
  gates[0].resolve()
  await page.getByText('Rejected answer').waitFor()
  assert.equal(await draft.inputValue(), 'Newer edit')
  assert.ok(await reply.isEnabled())

  await submit(reply)
  await reopen()
  gates[1].resolve()
  await check.click()
  await send.waitFor()
  assert.equal(await draft.inputValue(), 'Newer edit')

  await button('Review message').click()
  await button('Answer question').click()
  await modal.locator('textarea[name=result]').fill('From receipt')
  await submit(button('Submit answer'))
  await button('Back').click()
  await reopen()
  assert.equal(await draft.inputValue(), 'Newer edit')
  gates[2].resolve()
  await check.waitFor()
  assert.match(await modal.innerText(), /Answer saved/)
  assert.equal(await send.count(), 0)
  assert.equal(await draft.inputValue(), 'Newer edit')
  assert.deepEqual(
    requests.map((r) => [r.type, r.id, r.expectedAnswerVersion, r.answer ?? r.result]),
    [
      ['resolve', issue.id, version, 'Initial answer'],
      ['ack', issue.message, version, 'Newer edit'],
      ['ack', issue.message, version, 'From receipt'],
    ],
  )
  issue.answerVersion = 'b'.repeat(64)
  await publish()
  await send.waitFor()
  assert.equal(await draft.inputValue(), '')
  await draft.fill('Different version')
  await submit(send)
  issue.answerVersion = 'c'.repeat(64)
  await publish()
  await pending.waitFor({ state: 'detached' })
  assert.equal(await draft.inputValue(), '')
  await draft.fill('Replacement version')
  assert.ok(await send.isEnabled())
  await Promise.all([page.waitForResponse('**/api/state'), Promise.resolve().then(gates[3].resolve)])
  assert.equal(await draft.inputValue(), 'Replacement version')
  assert.ok(await send.isEnabled())
  assert.equal(requests.length, 4)
})
