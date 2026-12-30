// Desktop Chromium with real draft and chat persistence. Replies are scripted.
import assert from 'node:assert/strict'
import test from 'node:test'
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
  const page = await browser.newPage({ viewport: { width: 1320, height: 900 } })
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
  assert.equal(await draftText(page).inputValue(), text)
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

  await draftText(page).fill(revisedDraft)
  await savedDraft(page)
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
