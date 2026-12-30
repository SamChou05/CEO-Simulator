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

test('a paused review restores its exact selection and suggestion after reload without replaying the request', async (t) => {
  const selected = 'Check proof'
  const prefix = 'Keep this private.\nCheck proof • '
  const suffix = '\nInternal copy for Thursday.'
  const prompt = '  Use a specific time.\nInclude the reviewer.  '
  const result = 'Rita will check the proof at noon.'
  const { page, requests, errors } = await fixture(
    t,
    new Map([[prompt, { json: { result: { text: result } } }]]),
  )
  await page.setViewportSize({ width: 840, height: 560 })
  await draftText(page).fill(prefix + selected + suffix)
  await composer(page).fill(unsent)
  await savedDraft(page)
  const dialog = await revise(page, selected, prefix.length, prefix.length + selected.length)
  await suggest(dialog, prompt)
  await previewSuggestion(dialog, result)
  await page.waitForFunction(() =>
    document.querySelector('.working-draft footer')?.innerText.includes('Saved in this chat'),
  )
  await page.reload()
  assert.equal(await draftText(page).inputValue(), prefix + selected + suffix)
  assert.equal(
    await draftText(page).evaluate((el) => el.closest('.desk-stage').scrollTop),
    0,
    'Header clipped while resuming a short draft',
  )
  assert.equal(
    await button(workingDraft(page), 'Resume revision').count(),
    1,
    'The pending suggestion was lost on reload',
  )
  await button(workingDraft(page), 'Resume revision').press('Enter')
  await previewSuggestion(dialog, result)
  assert.equal(requests.length, 2)
  assertRewrite(requests[1], selected, prompt)
  await button(dialog, 'Apply revision').press('Enter')
  await savedDraft(page)
  assert.equal(await draftText(page).inputValue(), prefix + result + suffix)
  assert.equal(await composer(page).inputValue(), unsent)
  assert.equal(await button(workingDraft(page), 'Resume revision').count(), 0)
  await page.reload()
  await restoreVersion(page, /^Before revision/, prefix + selected + suffix)
  assert.equal(requests.length, 2)
  assert.deepEqual(errors, [])
})

test('new wording cannot inherit an old suggestion or broaden its scope on resume', async (t) => {
  const selected = 'Proof before noon'
  const prompt = 'Private style correction: use a deadline.'
  const result = 'Review by 12 pm.'
  const { page, requests, errors } = await fixture(
    t,
    new Map([[prompt, { json: { result: { text: result } } }]]),
  )
  const draft = draftText(page)
  await draft.fill(selected + '\nKeep this out of scope')
  const dialog = await revise(page, selected, 0, selected.length)
  await suggest(dialog, prompt)
  await button(dialog, 'Apply revision').waitFor()
  await button(dialog, 'Pause').click()
  const changed = 'Different account.\nReview by 10 am.\nSecret note'
  await draft.fill(changed)
  await savedDraft(page)
  await page.reload()
  await draft.evaluate((el) => el.setSelectionRange(0, 0))
  const resume = button(workingDraft(page), 'Resume revision')
  await resume.press('Enter')
  await dialog.getByText(prompt, { exact: true }).waitFor()
  assert.equal(await dialog.getByLabel('Earlier suggestion').textContent(), result)
  assert.ok(await button(dialog, 'Use instructions on selection').isDisabled())
  assert.equal(await button(dialog, 'Apply revision').count(), 0)
  assert.equal(await button(dialog, 'Suggest changes').count(), 0)
  await page.keyboard.press('Escape')
  await draft.evaluate((el) => el.setSelectionRange(el.value.indexOf('Review'), el.value.lastIndexOf('\n')))
  await resume.press('Enter')
  await button(dialog, 'Use instructions on selection').press('Enter')
  assert.equal(await textbox(dialog, 'Revision instructions').inputValue(), prompt)
  assert.equal(await dialog.locator('pre').textContent(), 'Review by 10 am.')
  await button(dialog, 'Cancel').click()
  await savedDraft(page)
  await page.reload()
  assert.equal(await draft.inputValue(), changed)
  assert.equal(await resume.count(), 0)
  assert.equal(requests.length, 2)
  await sendChat(page, followUp, followUpReply)
  assert.doesNotMatch(JSON.stringify(requests[2]), /style correction|Secret note|Proof before noon|12 pm/)
  assert.deepEqual(errors, [])
})

test('an interrupted rewrite restores the instructions without an automatic retry', async (t) => {
  const { page, requests, errors } = await fixture(t, new Map())
  const prompt = '  Keep exact spacing.\nUse an em dash.  '
  const dialog = await revise(page, original.text, 0, 0)
  const gate = Promise.withResolvers()
  t.after(gate.resolve)
  let calls = 0
  await page.route('**/api/desks/routine-assist', async (route) => {
    calls++
    assertRewrite(route.request().postDataJSON(), original.text, prompt)
    await gate.promise
    await route.fulfill({ json: { result: { text: 'Late answer' } } }).catch(() => {})
  })
  await textbox(dialog, 'Revision instructions').fill(prompt)
  await dialog.getByText(/Saved in this chat/).waitFor()
  await Promise.all([
    page.waitForRequest('**/api/desks/routine-assist'),
    button(dialog, 'Suggest changes').click(),
  ])
  await page.reload()
  gate.resolve()
  await button(workingDraft(page), 'Resume revision').click()
  assert.equal(await textbox(dialog, 'Revision instructions').inputValue(), prompt)
  assert.equal(await dialog.locator('pre').textContent(), original.text)
  assert.ok(await button(dialog, 'Suggest changes').isEnabled())
  assert.equal(await button(dialog, 'Apply revision').count(), 0)
  assert.equal(calls, 1)
  assert.equal(requests.length, 1)
  assert.deepEqual(errors, [])
})

test('a failed revision checkpoint keeps the quit guard and retries from the open review', async (t) => {
  const { page, requests, errors } = await fixture(t, new Map())
  const dialog = await revise(page, original.text, 0, 0)
  const prompt = '  Keep this private while offline.  '
  const canQuit = () =>
    page.evaluate(() => window.dispatchEvent(new Event('relay:can-quit', { cancelable: true })))
  await page.evaluate(() => {
    const transaction = IDBDatabase.prototype.transaction
    IDBDatabase.prototype.transaction = function (...args) {
      if (this.name === 'relay-chat' && args[1] === 'readwrite') {
        IDBDatabase.prototype.transaction = transaction
        throw new DOMException('Full', 'QuotaExceededError')
      }
      return transaction.apply(this, args)
    }
  })
  await textbox(dialog, 'Revision instructions').fill(prompt)
  await dialog.getByRole('alert').filter({ hasText: 'Only in this tab' }).waitFor()
  assert.equal(await canQuit(), false)
  await button(dialog, 'Retry saving').press('Enter')
  await dialog.getByText(/Saved in this chat/).waitFor()
  assert.equal(await canQuit(), true)
  await page.reload()
  await button(workingDraft(page), 'Resume revision').click()
  assert.equal(await textbox(dialog, 'Revision instructions').inputValue(), prompt)
  assert.equal(requests.length, 1)
  assert.deepEqual(errors, [])
})
