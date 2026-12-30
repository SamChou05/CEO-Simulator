// Desktop Chromium with real draft and chat persistence. Replies are scripted.
import assert from 'node:assert/strict'
import test from 'node:test'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const filename = 'private-release-agenda.md'
const prefix = '# Private lead-in 🧭\nDo not send these internal reminders.\n\n'
const selected =
  '# Release readiness notes\n' +
  Array.from(
    { length: 64 },
    (_, index) =>
      `- Check ${index + 1}: Confirm the owner, confirm the date, and record the rollout decision.\n`,
  ).join('')
const suffix = '\n# Private appendix\nThese working notes remain local.\n'
const document = prefix + selected + suffix
const revisedDraft = prefix + 'This working draft was edited after attaching the passage.\n' + suffix
const prompt = 'Summarize the attached release notes for the team.'
const followUp = 'What should we confirm next?'
const unsharedPrompt = 'When is the release review?'
const answer = (text) => ({ text, kind: 'answer', name: '', instructions: '', fields: [] })
const reply = answer('Confirm an owner and date for each decision.')
const followUpReply = answer('Confirm the rollout owner.')
const unsharedReply = answer('Check the release calendar.')
const failure = 'The response was not available. Try again.'

const button = (root, name) => root.getByRole('button', { name, exact: true })
const click = (root, name) => button(root, name).click()
const textbox = (root, name) => root.getByRole('textbox', { name, exact: true })
const composer = (page) => textbox(page, 'Message Relay')
const workingDraft = (page) => page.getByRole('region', { name: 'Working draft', exact: true })
const draftText = (page) => textbox(workingDraft(page), 'Draft text')
const conversation = (page) => page.getByRole('log', { name: 'Conversation', exact: true })

async function fixture(t) {
  const relay = relayServer('chat-sources', { built: !process.argv.includes('--dev') })
  let browser
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  browser = await chromium.launch()
  const context = await browser.newContext({ viewport: { width: 1320, height: 900 } })
  const page = await context.newPage()
  page.setDefaultTimeout(12000)
  const requests = []
  const errors = []
  let attempts = 0
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route(url + '/api/desks/routine-assist', (route) => {
    const request = route.request().postDataJSON()
    requests.push(request)
    if (request.mode === 'chat' && request.prompt === prompt) {
      if (attempts++ === 0) return route.fulfill({ status: 503, json: { error: failure } })
      return route.fulfill({ json: { result: reply } })
    }
    if (request.mode === 'chat' && request.prompt === followUp)
      return route.fulfill({ json: { result: followUpReply } })
    if (request.mode === 'chat' && request.prompt === unsharedPrompt)
      return route.fulfill({ json: { result: unsharedReply } })
    return route.fulfill({ status: 422, json: { error: 'Unexpected test request.' } })
  })
  await page.goto(url + '/#start')
  await composer(page).waitFor()
  return { page, requests, errors }
}

async function openFile(page, text) {
  await click(page, 'Open file')
  const dialog = page.getByRole('dialog', { name: 'Open a draft', exact: true })
  await dialog.locator('input[type=file]').setInputFiles({
    name: filename,
    mimeType: 'text/markdown',
    buffer: Buffer.from(text, 'utf8'),
  })
  await click(dialog, 'Open copy')
  await dialog.waitFor({ state: 'hidden' })
  await draftText(page).waitFor()
  assert.equal(await draftText(page).inputValue(), text.replace(/\r\n?/g, '\n'))
}

async function selectDraft(page, start, end) {
  await draftText(page).evaluate(
    (field, range) => {
      field.focus()
      field.setSelectionRange(range.start, range.end)
    },
    { start, end },
  )
}

async function assertPreview(dialog, text) {
  const preview = dialog.locator('pre')
  await preview.waitFor()
  assert.equal(await preview.textContent(), text)
}

async function attach(page, text) {
  await click(workingDraft(page), 'Attach to chat')
  const dialog = page.getByRole('dialog', { name: 'Attach to chat', exact: true })
  await assertPreview(dialog, text)
  await click(dialog, 'Attach to message')
  await dialog.waitFor({ state: 'hidden' })
  await button(page, 'Review attachment').waitFor()
}

async function inspectAttachment(page, trigger, text) {
  await click(page, trigger)
  const name = trigger === 'View sent attachment' ? 'Sent attachment' : 'Review attachment'
  const dialog = page.getByRole('dialog', { name, exact: true })
  await assertPreview(dialog, text)
  await click(dialog, 'Close')
  await dialog.waitFor({ state: 'hidden' })
}

async function savedDraft(page) {
  await workingDraft(page).getByText('Saved in this chat', { exact: true }).waitFor()
}

async function waitForReply(page, reply) {
  await conversation(page).getByText(reply.text, { exact: true }).waitFor()
}

function withoutAccount(request) {
  const { account, ...body } = request
  assert.ok(account === undefined || typeof account === 'string')
  return body
}

test('a long selected source stays frozen through reload and retry and is excluded from follow-ups', async (t) => {
  const { page, requests, errors } = await fixture(t)
  await openFile(page, document)
  await composer(page).fill(prompt)
  assert.ok(selected.length > 4000)
  await selectDraft(page, prefix.length, prefix.length + selected.length)
  await attach(page, selected)
  assert.equal(await composer(page).inputValue(), prompt)
  assert.deepEqual(requests, [])

  const review = button(page, 'Review attachment')
  await draftText(page).fill('A different introduction.\n' + selected + suffix)
  assert.equal(await review.getByText('Differs from current draft').count(), 0)
  await draftText(page).fill(revisedDraft)
  await savedDraft(page)
  await review.getByText('Differs from current draft').waitFor()
  await inspectAttachment(page, 'Review attachment', selected)
  await page.reload()
  await draftText(page).waitFor()
  assert.equal(await draftText(page).inputValue(), revisedDraft)
  assert.equal(await composer(page).inputValue(), prompt)
  await inspectAttachment(page, 'Review attachment', selected)
  assert.deepEqual(requests, [])

  const initial = { mode: 'chat', prompt, history: [], source: selected }
  await click(page, 'Send message')
  await page.getByRole('alert').filter({ hasText: failure }).waitFor()
  assert.equal(requests.length, 1)
  assert.deepEqual(withoutAccount(requests[0]), initial)
  assert.equal(await composer(page).inputValue(), prompt)
  assert.equal(await button(page, 'View sent attachment').count(), 0)
  await review.getByText('Differs from current draft').waitFor()
  await inspectAttachment(page, 'Review attachment', selected)
  await click(page, 'Send message')
  await waitForReply(page, reply)
  assert.equal(requests.length, 2)
  assert.deepEqual(withoutAccount(requests[1]), initial)
  assert.equal(await composer(page).inputValue(), '')
  assert.equal(await button(page, 'Remove attachment').count(), 0)
  await inspectAttachment(page, 'View sent attachment', selected)

  await savedDraft(page)
  await page.reload()
  await waitForReply(page, reply)
  await inspectAttachment(page, 'View sent attachment', selected)
  await composer(page).fill(followUp)
  await click(page, 'Send message')
  await waitForReply(page, followUpReply)
  assert.equal(requests.length, 3)
  assert.deepEqual(withoutAccount(requests[2]), {
    mode: 'chat',
    prompt: followUp,
    history: [{ prompt, reply }],
  })
  assert.deepEqual(errors, [])
})

test('removing a whole-draft attachment preserves the prompt and leaves nothing to send', async (t) => {
  const fullDraft = '# Private draft\n\nKeep the release checklist in this local document.\n'
  const { page, requests, errors } = await fixture(t)
  await openFile(page, fullDraft)
  await composer(page).fill(unsharedPrompt)
  await selectDraft(page, 0, 0)
  await attach(page, fullDraft)
  assert.equal(await composer(page).inputValue(), unsharedPrompt)
  await savedDraft(page)
  await page.reload()
  await inspectAttachment(page, 'Review attachment', fullDraft)

  await click(page, 'Remove attachment')
  await button(page, 'Review attachment').waitFor({ state: 'hidden' })
  assert.equal(await composer(page).inputValue(), unsharedPrompt)
  assert.equal(await draftText(page).inputValue(), fullDraft)
  await savedDraft(page)
  await page.reload()
  await draftText(page).waitFor()
  assert.equal(await button(page, 'Review attachment').count(), 0)
  assert.equal(await composer(page).inputValue(), unsharedPrompt)
  assert.deepEqual(requests, [])
  await click(page, 'Send message')
  await waitForReply(page, unsharedReply)
  assert.equal(requests.length, 1)
  assert.deepEqual(withoutAccount(requests[0]), { mode: 'chat', prompt: unsharedPrompt, history: [] })
  assert.equal(await button(page, 'View sent attachment').count(), 0)
  assert.deepEqual(errors, [])
})

test('another Today window cannot replace a pending message or delete its frozen attachment', async (t) => {
  const relay = relayServer('pending-chat-sources', { built: true })
  const url = await relay.start()
  const requests = []
  const held = Promise.withResolvers()
  let context
  t.after(async () => {
    held.resolve()
    await relay.cleanup(context)
  })
  async function launch() {
    context = await chromium.launchPersistentContext(join(relay.home, 'profile'), {
      viewport: { width: 1300, height: 850 },
    })
    context.setDefaultTimeout(5500)
    await context.route('**/*', async (route) => {
      const target = new URL(route.request().url())
      if (target.origin !== url) return route.abort()
      if (target.pathname !== '/api/desks/routine-assist')
        return target.pathname.endsWith('-assist') ? route.abort() : route.continue()
      requests.push(route.request().postDataJSON())
      await held.promise
      return route.fulfill({ status: 503, json: { error: failure } })
    })
    return visit()
  }
  async function visit() {
    const page = await context.newPage()
    await page.goto(url + '/#start')
    await composer(page).waitFor()
    return page
  }
  async function resume(page, text) {
    await click(page, 'Drafts')
    const search = page.getByRole('combobox', { name: 'Search drafts' })
    await search.fill(text)
    await page.getByRole('option').filter({ hasText: 'Message' }).waitFor()
    await search.press('Enter')
    assert.equal(await composer(page).inputValue(), text)
  }

  const a = await launch()
  const otherText = 'Keep the revised notes here only'
  await openFile(a, document)
  await composer(a).fill(prompt)
  await selectDraft(a, prefix.length, prefix.length + selected.length)
  await attach(a, selected)
  await draftText(a).fill(revisedDraft)
  await savedDraft(a)
  const sent = a.waitForRequest('**/api/desks/routine-assist')
  await click(a, 'Send message')
  await sent
  const b = await visit()
  await resume(b, prompt)
  await inspectAttachment(b, 'Review attachment', selected)
  await click(b, 'Delete chat')
  await click(b, 'Confirm deletion')
  await b
    .getByRole('alert')
    .filter({ hasText: /waiting for a reply in another window/ })
    .waitFor()
  assert.equal(await composer(b).inputValue(), prompt)
  await click(b, 'Send message')
  await b
    .getByRole('alert')
    .filter({ hasText: /busy in another window/ })
    .waitFor()
  await click(b, 'Remove attachment')
  await composer(b).fill(otherText)
  await draftText(b).fill('Independent notes')
  await savedDraft(b)
  await b.getByText(/separate copy/).waitFor()
  await draftText(a).fill('Updated in the sending window')
  await savedDraft(a)
  assert.equal(requests.length, 1)
  await context.close()
  held.resolve()
  await relay.stop()
  assert.equal(await relay.start(), url)
  const again = await launch()
  await resume(again, otherText)
  assert.equal(await draftText(again).inputValue(), 'Independent notes')
  assert.equal(await button(again, 'Review attachment').count(), 0)
  await click(again, 'Delete chat')
  await click(again, 'Confirm deletion')
  await again.getByRole('heading', { name: 'What are you working on?' }).waitFor()
  await resume(again, prompt)
  await inspectAttachment(again, 'Review attachment', selected)
  assert.equal(await draftText(again).inputValue(), 'Updated in the sending window')
  await composer(again).fill('Manual edit after restart')
  await savedDraft(again)
  assert.equal(await again.getByText(/separate copy/).count(), 0)
  assert.deepEqual(requests.map(withoutAccount), [{ mode: 'chat', prompt, source: selected, history: [] }])
})

test('Stop while the last edit is saving never dispatches the delayed message', async (t) => {
  const { page, requests, errors } = await fixture(t)
  await page.evaluate(() => {
    const transaction = IDBDatabase.prototype.transaction
    IDBDatabase.prototype.transaction = function (...args) {
      const tx = transaction.apply(this, args)
      if (this.name === 'relay-chat' && tx.mode === 'readwrite') {
        IDBDatabase.prototype.transaction = transaction
        tx.addEventListener('complete', (event) => {
          event.stopImmediatePropagation()
          window.acknowledge = () => tx.oncomplete(event)
        })
      }
      return tx
    }
  })
  await composer(page).fill(prompt)
  await page.waitForFunction(() => window.acknowledge !== undefined)
  await click(page, 'Send message')
  await click(page, 'Stop response')
  await button(page, 'Send message').waitFor()
  await page.evaluate(() => window.acknowledge())
  await page
    .locator('.relay-meta')
    .getByText(/Chats stay/)
    .waitFor()
  await page.reload()
  assert.equal(await composer(page).inputValue(), prompt)
  assert.deepEqual(requests, [])
  assert.deepEqual(errors, [])
})

test('a stale window cannot resend an attachment after the other window already got its answer', async (t) => {
  const { page, requests, errors } = await fixture(t)
  await openFile(page, document)
  await composer(page).fill(followUp)
  await selectDraft(page, prefix.length, prefix.length + selected.length)
  await attach(page, selected)
  await savedDraft(page)
  const peer = await page.context().newPage()
  peer.setDefaultTimeout(5000)
  await peer.route('**/api/desks/routine-assist', (route) => {
    requests.push(route.request().postDataJSON())
    return route.fulfill({ json: { result: reply } })
  })
  await peer.goto(new URL(page.url()).origin + '/#personal')
  await click(peer, 'Drafts')
  await peer.getByRole('combobox', { name: 'Search drafts' }).fill(followUp)
  await peer.getByRole('option').filter({ hasText: 'Message' }).click()
  await inspectAttachment(peer, 'Review attachment', selected)
  await click(page, 'Send message')
  await conversation(page).getByText(followUpReply.text).waitFor()
  await savedDraft(page)
  await click(peer, 'Send message')
  await peer.getByRole('alert').or(conversation(peer).getByText(reply.text)).first().waitFor()
  assert.equal(requests.length, 1)
  assert.equal(await composer(peer).inputValue(), followUp)
  await inspectAttachment(peer, 'Review attachment', selected)
  await click(peer, 'Open latest')
  await conversation(peer).getByText(followUpReply.text).waitFor()
  assert.equal(await composer(peer).inputValue(), '')
  assert.equal(requests.length, 1)
  assert.deepEqual(errors, [])
})

test('a redaction flags the frozen copy until the user reviews and replaces it', async (t) => {
  const { page, requests, errors } = await fixture(t)
  await page.setViewportSize({ width: 840, height: 560 })
  const privateDraft = 'Client: Birch\nPrivate contact: +1 555-0123\nLaunch review on Friday.'
  const shareable = 'Client: Birch\nLaunch review on Friday.'
  await openFile(page, privateDraft)
  await composer(page).fill(followUp)
  await selectDraft(page, 0, 0)
  await attach(page, privateDraft)
  const review = button(page, 'Review attachment')
  const warning = review.getByText('Differs from current draft')
  assert.equal(await warning.count(), 0)
  await draftText(page).fill(shareable)
  await savedDraft(page)
  await warning.waitFor()
  assert.ok(
    await warning.evaluate((el) => {
      const { left, top, width, height } = el.getBoundingClientRect()
      return el === document.elementFromPoint(left + width / 2, top + height / 2)
    }),
  )
  await click(workingDraft(page), 'Close draft')
  await page.reload()
  await warning.waitFor()
  assert.equal(await workingDraft(page).count(), 0)
  await review.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Review attachment' })
  await assertPreview(dialog, privateDraft)
  assert.match(await dialog.innerText(), /removed text/)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.ok(await review.evaluate((el) => el === document.activeElement))
  assert.equal(await composer(page).inputValue(), followUp)
  await button(page, 'Open draft · ' + filename).press('Enter')
  assert.equal(await draftText(page).inputValue(), shareable)
  await selectDraft(page, 0, 0)
  await button(workingDraft(page), 'Attach to chat').press('Enter')
  await assertPreview(page.getByRole('dialog', { name: 'Attach to chat' }), shareable)
  await button(page, 'Replace attachment').press('Enter')
  await composer(page).and(page.locator(':focus')).waitFor()
  assert.equal(await warning.count(), 0)
  assert.deepEqual(requests, [])
  await page.keyboard.press('Enter')
  await waitForReply(page, followUpReply)
  assert.deepEqual(requests.map(withoutAccount), [
    { mode: 'chat', prompt: followUp, source: shareable, history: [] },
  ])
  assert.deepEqual(errors, [])
})

test('a frozen attachment follows its original reply across a second editor, reload and closure', async (t) => {
  const { page, requests, errors } = await fixture(t)
  await composer(page).fill(unsharedPrompt)
  await composer(page).press('Enter')
  await waitForReply(page, unsharedReply)
  await composer(page).fill(followUp)
  await composer(page).press('Enter')
  await waitForReply(page, followUpReply)
  const editors = button(conversation(page), 'Edit draft')
  const privateText = 'Include the personal contact.'
  await editors.first().click()
  await draftText(page).fill(privateText)
  await savedDraft(page)
  await selectDraft(page, 0, 0)
  await attach(page, privateText)
  const warning = button(page, 'Review attachment').getByText('Differs from current draft')
  await editors.last().click()
  assert.equal(await warning.count(), 0)
  await draftText(page).fill(privateText)
  await savedDraft(page)
  await editors.first().click()
  await draftText(page).fill('Personal contact removed.')
  await savedDraft(page)
  await editors.last().click()
  assert.equal(await draftText(page).inputValue(), privateText)
  await warning.waitFor()
  await page.reload()
  await warning.waitFor()
  await click(workingDraft(page), 'Close draft')
  await warning.waitFor()
  await click(page, 'Review attachment')
  await page.getByText(/may include removed text/).waitFor()
  assert.equal(requests.length, 2)
  assert.deepEqual(errors, [])
})

test('a duplicate passage cannot mask removal of the attached occurrence', async (t) => {
  const { page, requests, errors } = await fixture(t)
  const shared = 'Private email'
  const prefix = shared + '\r\nClient address: '
  await openFile(page, prefix + shared + '\r\n')
  const start = prefix.replace('\r\n', '\n').length
  await selectDraft(page, start, start + shared.length)
  await attach(page, shared)
  const warning = button(page, 'Review attachment').getByText('Differs from current draft')
  assert.equal(await warning.count(), 0)
  await draftText(page).fill(prefix + '[removed]\n')
  await savedDraft(page)
  await page.reload()
  await warning.waitFor()
  await inspectAttachment(page, 'Review attachment', shared)
  assert.deepEqual(requests, [])
  assert.deepEqual(errors, [])
})
