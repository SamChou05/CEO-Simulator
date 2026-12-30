// Desktop Chromium and real local drafts. Chat and rewrite responses are scripted.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const question = 'Draft an announcement for the release'
const original = {
  text: 'Start with the release date and tell customers what to expect.',
  kind: 'answer',
  name: '',
  fields: [],
  instructions: '',
}
const followUp = 'When should the announcement go out?'
const followUpReply = { ...original, text: 'Send it after the release checks pass.' }
const unsent = 'Private unsent question about the review schedule'

const button = (root, name) => root.getByRole('button', { name, exact: true })
const click = (root, name) => button(root, name).click()
const textbox = (root, name) => root.getByRole('textbox', { name, exact: true })
const composer = (page) => textbox(page, 'Message Relay')
const conversation = (page) => page.getByRole('log', { name: 'Conversation', exact: true })
const workingDraft = (page) => page.getByRole('region', { name: 'Working draft', exact: true })
const draftText = (page) => textbox(workingDraft(page), 'Draft text')
const draftValue = (page) => page.locator('textarea[aria-label="Draft text"]').inputValue()
const exactText = (root, text) => root.getByText(text, { exact: true })

async function editDraft(page) {
  await click(conversation(page), 'Edit draft')
  await draftText(page).waitFor()
}

async function savedDraft(page) {
  await exactText(workingDraft(page), 'Saved in this chat').waitFor()
}

async function sendChat(page, prompt, reply) {
  await composer(page).fill(prompt)
  await composer(page).press('Enter')
  await exactText(conversation(page), reply.text).waitFor()
}

async function fixture(t, rewriteReplies) {
  const relay = relayServer('draft-revisions', { built: !process.argv.includes('--dev') })
  let browser
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1320, height: 900 } })
  page.setDefaultTimeout(12000)
  const requests = []
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route(url + '/api/desks/routine-assist', (route) => {
    const request = route.request().postDataJSON()
    requests.push(request)
    if (request.mode === 'chat' && request.prompt === question)
      return route.fulfill({ json: { result: original } })
    if (request.mode === 'chat' && request.prompt === followUp)
      return route.fulfill({ json: { result: followUpReply } })
    if (request.mode === 'rewrite' && rewriteReplies.has(request.prompt))
      return route.fulfill(rewriteReplies.get(request.prompt))
    return route.fulfill({ status: 422, json: { error: 'Unexpected test request.' } })
  })
  await page.goto(url + '/#start')
  await sendChat(page, question, original)
  await editDraft(page)
  assert.equal(await draftText(page).inputValue(), original.text)
  return { page, requests, errors }
}

async function revise(page, text, start, end) {
  await draftText(page).evaluate(
    (el, range) => {
      el.focus()
      el.setSelectionRange(range.start, range.end)
    },
    { start, end },
  )
  await click(workingDraft(page), 'Revise')
  const dialog = page.getByRole('dialog', { name: 'Revise draft', exact: true })
  await exactText(dialog, start === end ? 'Full draft' : 'Selected text').waitFor()
  const source = exactText(dialog, text)
  await source.waitFor()
  assert.equal(await source.textContent(), text)
  return dialog
}

async function suggest(dialog, prompt) {
  await textbox(dialog, 'Revision instructions').fill(prompt)
  await click(dialog, 'Suggest changes')
}

async function previewSuggestion(dialog, text) {
  await button(dialog, 'Changes').waitFor()
  assert.equal(await button(dialog, 'Changes').getAttribute('aria-pressed'), 'true')
  await click(dialog, 'Preview')
  await exactText(dialog, text).waitFor()
}

function assertRewrite(request, text, prompt) {
  const { account, ...body } = request
  assert.ok(account === undefined || typeof account === 'string')
  assert.deepEqual(body, { mode: 'rewrite', text, prompt })
}

async function restoreVersion(page, label, text) {
  await click(workingDraft(page), 'Draft history')
  const history = page.getByRole('dialog', { name: 'Draft history', exact: true })
  const versions = history.getByRole('combobox', { name: 'Draft version', exact: true })
  await versions.selectOption({ label: 'Original answer' })
  assert.equal(await history.locator('pre').textContent(), original.text)
  const version = await versions.locator('option').filter({ hasText: label }).getAttribute('value')
  await versions.selectOption({ value: version })
  assert.equal(await history.locator('pre').textContent(), text)
  await click(history, 'Restore version')
  await history.waitFor({ state: 'hidden' })
  assert.equal(await draftText(page).inputValue(), text)
  await savedDraft(page)
}

test('selected revisions send just the excerpt, apply only on approval and retain displaced draft versions', async (t) => {
  const selected = 'Draft a concise launch note.'
  const prefix = 'Private header — keep intact 🧭.\nReference only: ' + selected + '\n\n'
  const suffix = '\n\nPrivate footer — no provider needs this.'
  const before = prefix + selected + suffix
  const prompt = 'Make this one sentence specific to customers.'
  const suggestion = 'Write a two-sentence release announcement for customers.'
  const after = prefix + suggestion + suffix
  const { page, requests, errors } = await fixture(
    t,
    new Map([[prompt, { json: { result: { text: suggestion } } }]]),
  )

  await draftText(page).fill(before)
  await composer(page).fill(unsent)
  await savedDraft(page)
  const review = await revise(page, selected, prefix.length, prefix.length + selected.length)
  assert.equal(requests.length, 1)
  await suggest(review, prompt)
  await previewSuggestion(review, suggestion)
  assertRewrite(requests[1], selected, prompt)
  assert.equal(await draftValue(page), before)
  await click(review, 'Apply revision')
  await review.waitFor({ state: 'hidden' })
  assert.equal(await draftText(page).inputValue(), after)
  await savedDraft(page)
  assert.equal(await composer(page).inputValue(), unsent)
  await exactText(conversation(page), original.text).waitFor()

  await page.reload()
  await editDraft(page)
  assert.equal(await draftText(page).inputValue(), after)
  assert.equal(await composer(page).inputValue(), unsent)
  await restoreVersion(page, /^Before revision/, before)
  await page.reload()
  await editDraft(page)
  assert.equal(await draftText(page).inputValue(), before)
  await restoreVersion(page, /^Before restore/, after)
  assert.equal(await composer(page).inputValue(), unsent)
  assert.equal(requests.length, 2)

  const context = page.locator('.relay-context')
  await context.locator('summary').click()
  assert.deepEqual(await context.locator('section').allTextContents(), [
    'You' + question + 'Relay' + original.text,
  ])
  await sendChat(page, followUp, followUpReply)
  assert.equal(requests.length, 3)
  assert.equal(requests[2].mode, 'chat')
  assert.equal(requests[2].prompt, followUp)
  assert.deepEqual(requests[2].history, [{ prompt: question, reply: original }])
  assert.doesNotMatch(
    JSON.stringify(requests[2]),
    /Private header|Private footer|Private unsent|two-sentence/,
  )
  await exactText(conversation(page), original.text).waitFor()
  assert.deepEqual(errors, [])
})

test('whole-draft revisions leave the draft intact on failure or cancellation', async (t) => {
  const before = 'The full working draft.\n\nKeep these release details in order.'
  const retry = 'Try a shorter announcement.'
  const cancelled = 'Preview a formal announcement.'
  const final = 'Polish the whole announcement.'
  const abandoned = 'A formal announcement that will be discarded.'
  const after = 'A clear announcement covering the full release.'
  const { page, requests, errors } = await fixture(
    t,
    new Map([
      [retry, { status: 503, json: { error: 'The rewrite is temporarily unavailable.' } }],
      [cancelled, { json: { result: { text: abandoned } } }],
      [final, { json: { result: { text: after } } }],
    ]),
  )
  await draftText(page).fill(before)
  await composer(page).fill(unsent)
  await savedDraft(page)
  let review = await revise(page, before, 0, 0)
  await suggest(review, retry)
  await review.getByRole('alert').filter({ hasText: 'The rewrite is temporarily unavailable.' }).waitFor()
  assertRewrite(requests[1], before, retry)
  assert.equal(await draftValue(page), before)

  await suggest(review, cancelled)
  await previewSuggestion(review, abandoned)
  assertRewrite(requests[2], before, cancelled)
  assert.equal(await draftValue(page), before)
  await click(review, 'Cancel')
  await review.waitFor({ state: 'hidden' })
  assert.equal(await draftText(page).inputValue(), before)
  assert.equal(await composer(page).inputValue(), unsent)

  review = await revise(page, before, 0, 0)
  await suggest(review, final)
  await previewSuggestion(review, after)
  assertRewrite(requests[3], before, final)
  assert.equal(await draftValue(page), before)
  await click(review, 'Apply revision')
  await review.waitFor({ state: 'hidden' })
  assert.equal(await draftText(page).inputValue(), after)
  await savedDraft(page)
  await page.reload()
  await editDraft(page)
  assert.equal(await draftText(page).inputValue(), after)
  assert.equal(await composer(page).inputValue(), unsent)
  await exactText(conversation(page), original.text).waitFor()
  assert.equal(requests.length, 4)
  assert.deepEqual(errors, [])
})
