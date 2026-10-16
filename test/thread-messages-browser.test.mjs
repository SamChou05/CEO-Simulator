import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

test('Thread Messages keeps pending receipts accessible and preserves steering drafts across snapshots', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 568 })
  await page.locator('.shade').evaluate((el) => (el.className = 'shade drawer panel-thread'))
  const owner = 'owner',
    peer = 'a-111111',
    other = 'b-222222'
  const worker = (id, name) => ({ id, name, role: 'Engineer', skin: 1, chat: [] })
  const me = worker(owner, 'Jay')
  me.run = { task: 'run', turn: 'original', key: 'attempt' }
  me.chat.push({ id: 'answer', at: 9, role: 'agent', text: 'Saved answer', completedReply: true })
  const receipt = (id, text, at) => ({ id, text, at, from: peer, to: owner, kind: 'message', state: 'acted' })
  const answer = { ...receipt('reply', 'Old response', 3), state: 'sent', replyTo: 'asked', resume: 'run' }
  const asked = {
    ...receipt('asked', 'Status?', 2),
    kind: 'question',
    from: owner,
    to: peer,
    task: 'run',
    result: answer.text,
  }
  const held = {
    ...receipt('held', 'Which build?', 1),
    from: owner,
    to: other,
    kind: 'question',
    state: 'sent',
  }
  const history = Array.from({ length: 5000 }, (_, i) => ({
    ...receipt('r' + i, 'Report ' + i + '!', 10000 - i),
    ...(i % 2 ? { defer: true, state: 'sent' } : {}),
  }))
  const p = {
    id: 'release',
    name: 'Release',
    workers: [me, worker(peer, 'QA'), worker(other, 'QA')],
    tasks: [{ id: 'run', worker: owner, status: 'working', title: 'Review changes', deps: [], at: 1 }],
    messages: [...history, answer, asked, held, { ...receipt('foreign', 'Unrelated', 0), to: other }],
    notes: [],
    events: [{ id: 'latest', kind: 'reply', worker: owner, ref: 'answer', at: 9 }],
    issues: [{ id: 'effort', worker: other, message: held.id, kind: 'effort', title: 'Check policy' }],
  }
  const cursor = 'relay:reply:v1:' + JSON.stringify([p.id, owner])
  await page.evaluate((cursor) => {
    const store = new Map([[cursor, JSON.stringify({ ref: 'answer', at: 9, unread: true })]])
    Object.defineProperty(window, 'localStorage', {
      value: {
        getItem: (key) => store.get(key) ?? null,
        setItem: (key, value) => store.set(key, value),
        removeItem: (key) => store.delete(key),
      },
    })
  }, cursor)
  const show = () =>
    page.evaluate(
      (p) =>
        window.show([
          p,
          { kind: 'thread', tab: 'messages', id: 'owner' },
          { online: true, signedIn: true, projects: [p] },
        ]),
      p,
    )
  const active = () => page.evaluate(() => document.activeElement.innerText)
  const events = () => page.evaluate(() => window.events.splice(0))
  const body = page.locator('.rd-body')
  const rows = body.locator('.rd-row')
  const jump = body.getByRole('button', { name: /Jump to pending/ })
  const more = body.getByRole('button', { name: /Show more messages/ })
  const text = page.getByLabel('Message Jay')
  await show()
  await text.fill('Preserve this steering draft')
  assert.equal(await rows.count(), 42)
  assert.match(await body.innerText(), /42 of 5003 messages/)
  assert.equal(await rows.filter({ hasText: 'Unrelated' }).count(), 0)
  assert.match(await rows.filter({ hasText: 'Which build?' }).innerText(), /QA · 222222.*On hold/s)
  assert.ok(await body.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await jump.press('Enter')
  assert.match(await active(), /QA · 111111.*Old response/s)
  await page.keyboard.down('Space')
  answer.state = 'acted'
  p.workers.reverse()
  await show()
  assert.match(await active(), /Old response.*Acted on/s)
  await page.keyboard.up('Space')
  assert.deepEqual(await events(), [{ kind: 'message', id: answer.id }])
  await jump.press('Space')
  assert.match(await active(), /Which build/)
  assert.equal(await rows.count(), 41)
  await more.press('Enter')
  assert.match(await active(), /Report 40!/)
  assert.equal(await rows.count(), 81)
  // Exercise browsers without native scroll anchoring.
  await body.evaluate((el) => (el.style.overflowAnchor = 'none'))
  p.messages.unshift(...Array.from({ length: 45 }, (_, i) => receipt('new' + i, 'New report', 11000 - i)))
  await show()
  assert.match(await active(), /Report 40!/)
  assert.ok(
    await body.evaluate((el) => {
      const r = document.activeElement.getBoundingClientRect(),
        b = el.getBoundingClientRect()
      return r.top < b.bottom && r.bottom > b.top
    }),
  )
  // A reader who moved away from keyboard focus must stay put.
  await body.evaluate((el) => (el.scrollTop = 0))
  p.messages.unshift(receipt('top', 'Latest', 12000))
  await show()
  assert.match(await active(), /Report 40!/)
  assert.equal(await body.evaluate((el) => el.scrollTop), 0)
  await page.keyboard.press('Enter')
  assert.deepEqual(await events(), [{ kind: 'message', id: 'r40' }])
  assert.equal(await text.inputValue(), 'Preserve this steering draft')
  assert.ok(await page.evaluate((cursor) => JSON.parse(localStorage.getItem(cursor)).unread, cursor))

  p.id = 'other-project'
  await show()
  assert.equal(await text.inputValue(), '')
  assert.equal(await rows.count(), 41)

  // A backlog of ordinary queued messages must not bury the oldest held
  // question. No shortcut may silently switch endpoints during a keypress.
  p.messages = [...history.slice(0, 110).map((m) => ({ ...m, state: 'sent', defer: false })), held]
  await show()
  assert.equal(await rows.count(), 41)
  await jump.press('Enter')
  assert.match(await active(), /Which build/)
  await jump.focus()
  await page.keyboard.down('Space')
  held.dismissed = true
  await show()
  await page.keyboard.up('Space')
  assert.equal(await rows.count(), 40)
  assert.equal(await body.locator('.rd-row:focus').count(), 0)
  assert.ok(await jump.evaluate((el) => el === document.activeElement))
  await page.keyboard.press('Enter')
  assert.match(await active(), /Report 0!/)
  await more.press('Enter')
  await more.press('Space')
  assert.equal(await more.count(), 0)
  assert.equal(await rows.count(), 111)
  assert.match(await active(), /Report 80!/)
  assert.match(await rows.last().innerText(), /Dismissed/)

  // A duplicate ID anywhere in the project invalidates the link, even
  // when the other copy would have been filtered out of this inbox.
  held.dismissed = false
  p.messages = [...history.slice(0, 40), held]
  await show()
  await jump.focus()
  await page.keyboard.down('Space')
  p.messages.push({ ...held, from: peer, to: other })
  await show()
  await page.keyboard.up('Space')
  assert.equal(await active(), 'No pending messages')
  assert.equal(await rows.filter({ hasText: held.text }).count(), 0)
  await page.keyboard.press('Enter')
  assert.equal(await active(), 'No pending messages')
  await page.keyboard.press('Tab')
  assert.match(await active(), /Report 0!/)
  assert.equal(await body.getByText('No pending messages').count(), 0)
  p.messages.pop()
  await show()
  assert.match(await active(), /Report 0!/)
  await jump.hover()
  await page.mouse.down()
  p.messages.unshift({ ...held, id: 'new-pending', text: 'New question' })
  await show()
  await page.mouse.up()
  assert.ok(await jump.evaluate((el) => el === document.activeElement))
  await body.evaluate((el) => (el.scrollTop = el.scrollHeight))
  p.messages.shift()
  await show()
  assert.ok(await body.evaluate((el) => el.scrollTop > 0))
  await page.keyboard.press('Space')
  assert.match(await active(), /Which build/)

  // Coming from the bottom of Chat must land at the newest messages.
  me.chat.push(
    ...Array.from({ length: 15 }, (_, i) => ({ id: 'chat' + i, role: 'user', text: 'Planning', at: 20 + i })),
  )
  await show()
  const tab = (name) => page.getByRole('button', { name, exact: true }).press('Enter')
  await tab('Chat')
  assert.ok(await body.evaluate((el) => el.scrollTop > 0))
  await tab('Messages')
  assert.equal(await body.evaluate((el) => el.scrollTop), 0)
  assert.equal(await rows.count(), 41)
  assert.deepEqual(await events(), [])
  assert.deepEqual(errors, [])
})

test('Back keeps the exact Messages opener in view after arrivals without following foreground updates', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const output = await workspaceBundle({ production: true })
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 600 } })
  page.setDefaultTimeout(4500)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', (route) => {
    const url = route.request().url()
    if (url === 'https://relay.invalid/')
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body><div id="root"></div>' })
    if (!url.endsWith('/relay.svg')) errors.push(url)
    return route.abort()
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate(() => {
    window.EventSource = class {
      set onmessage(handler) {
        window.publish = (p) =>
          handler({ data: JSON.stringify({ online: true, signedIn: true, projects: [p] }) })
      }
      close() {}
    }
  })
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const p = makeProject('Atlas', '/fixture', 'main')
  p.workers = ['Morgan', 'Paula'].map((name, skin) => ({
    id: name,
    name,
    skin,
    codex: name,
    chat: [],
    role: 'Engineer',
  }))
  function add() {
    const at = p.messages.length + 1
    p.messages.unshift({
      id: 'm' + at,
      text: 'Release report ' + at + '!',
      kind: 'message',
      from: 'Paula',
      to: 'Morgan',
      at,
      state: 'acted',
    })
  }
  while (p.messages.length < 140) add()
  const pending = p.messages.at(-1)
  Object.assign(pending, { kind: 'question', state: 'sent' })
  const publish = () => page.evaluate((p) => window.publish(p), p)
  await page.waitForFunction(() => !!window.publish)
  await publish()
  await page.locator('header h1').waitFor()
  await page.keyboard.press('Control+k')
  await page.getByRole('button', { name: 'Agents', exact: true }).click()
  await page.getByRole('option').filter({ hasText: 'Morgan' }).first().click()
  const thread = page.locator('.panel-thread')
  const composer = thread.getByLabel('Message Morgan', { exact: true })
  await composer.fill('Keep this draft')
  await thread.getByRole('button', { name: 'Messages', exact: true }).press('Enter')
  const more = thread.getByRole('button', { name: /Show more messages/ })
  await more.press('Enter')
  await more.press('Enter')
  const body = thread.locator('.rd-body')
  const row = body.locator('.rd-row').filter({ hasText: 'Release report 67!' })
  const back = page.getByRole('button', { name: 'Back', exact: true })
  const update = async () => {
    add()
    await publish()
    await body.getByText(p.messages[0].text, { exact: true }).waitFor({ state: 'attached' })
  }
  const top = () => body.evaluate((el) => el.scrollTop)
  await row.focus()
  await row.evaluate((el) => el.scrollIntoView({ block: 'end' }))
  await page.keyboard.press('Enter')
  await back.waitFor()
  await update()
  await back.press('Enter')
  const waitForVisibleFocus = () =>
    page.waitForFunction(() => {
      const el = document.activeElement
      const b = el.closest('.rd-body')?.getBoundingClientRect()
      const r = el.getBoundingClientRect()
      return b && r.top >= b.top - 1 && r.bottom <= b.bottom + 1
    })
  await waitForVisibleFocus()
  assert.ok(await row.evaluate((el) => document.activeElement === el))
  // Keep a visible opener in place when returning from the chevron, too.
  await row.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  const centered = await top()
  await row.locator('svg').last().click()
  await back.press('Enter')
  assert.equal(await top(), centered)
  assert.ok(await row.evaluate((el) => document.activeElement === el))
  await body.evaluate((el) => (el.scrollTop = 0))
  await update()
  assert.equal(await top(), 0)
  await composer.focus()
  await update()
  assert.ok(await composer.evaluate((el) => document.activeElement === el))
  // The oldest pending receipt is outside all three loaded pages.
  // Resolving it under the detail panel must not retarget Back.
  const jump = thread.getByRole('button', { name: /Jump to pending/ })
  const original = body.locator('.rd-row').filter({ hasText: pending.text })
  await jump.press('Enter')
  assert.ok(await original.evaluate((el) => document.activeElement === el))
  await page.keyboard.press('Enter')
  await back.waitFor()
  pending.state = 'acted'
  Object.assign(p.messages.at(-2), { kind: 'question', state: 'sent' })
  await update()
  await back.press('Enter')
  await waitForVisibleFocus()
  assert.match(await original.innerText(), /Acted on/)
  assert.ok(await original.evaluate((el) => document.activeElement === el))
  await page.keyboard.press('Enter')
  await back.waitFor()
  await page
    .getByRole('dialog', { name: 'Message details' })
    .getByText(pending.text, { exact: true })
    .waitFor()
  await back.press('Enter')
  await jump.press('Enter')
  assert.match(await body.locator('.rd-row:focus').innerText(), /Release report 2!/)
  assert.equal(await composer.inputValue(), 'Keep this draft')
  assert.deepEqual(errors, [])
})

test('Thread Messages and Chat mark only the received question awaiting an answer in Inbox', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.locator('.shade').evaluate((el) => (el.className = 'shade drawer panel-thread'))
  const p = makeProject('Release', '/fixture', 'main')
  p.workers = ['Ada', 'Ben'].map((id, skin) => ({ id, name: id, role: 'Engineer', skin, chat: [] }))
  const task = { id: 'release', title: 'Prepare release', worker: 'Ada', status: 'waiting', deps: [], at: 1 }
  const question = {
    id: 'endpoint',
    from: 'Ada',
    to: 'Ben',
    task: task.id,
    kind: 'question',
    text: 'Which endpoint?',
    state: 'received',
    at: 2,
    receivedAt: 3,
    attempt: 'original',
  }
  const other = { ...question, id: 'branch', text: 'Which branch?', at: 5, receivedAt: 6, attempt: 'live' }
  p.tasks = [task]
  p.messages = [other, question]
  p.issues = [
    {
      id: 'escalation',
      kind: 'question',
      peerQuestion: true,
      message: question.id,
      worker: question.from,
      task: question.task,
      at: 4,
      title: 'Private question',
      reason: 'Private reason',
    },
  ]
  p.workers[1].chat = [question, other].map(({ id, text, receivedAt }) => ({
    id,
    text,
    role: 'peer',
    at: receivedAt,
  }))
  await page.evaluate(
    (p) => window.show([p, { kind: 'thread', id: 'Ben' }, { online: true, signedIn: true, projects: [p] }]),
    p,
  )
  const labels = {}
  for (const tab of ['Messages', 'Chat']) {
    await page.getByRole('button', { name: tab, exact: true }).click()
    const rows = page.locator(tab === 'Messages' ? '.rd-body .rd-row' : '.rd-chat-message')
    const normal = await rows.filter({ hasText: other.text }).innerText()
    assert.match(normal, /Received/)
    assert.doesNotMatch(normal, /Answer in Inbox/)
    const row = rows.filter({ hasText: question.text })
    const text = await row.innerText()
    assert.doesNotMatch(text, /Private/)
    labels[tab] = text.match(/Received(?: · Answer in Inbox)?/)?.[0]
    await row.click()
    assert.deepEqual(await page.evaluate(() => window.events.splice(0)), [
      { kind: 'message', id: question.id },
    ])
  }
  assert.deepEqual(errors, [])
  assert.deepEqual(labels, { Messages: 'Received · Answer in Inbox', Chat: 'Received · Answer in Inbox' })
})
