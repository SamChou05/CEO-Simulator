// Desktop Chromium, real chat persistence and scripted conversational replies.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const viewport = { width: 1320, height: 900 }
const answer = (text) => ({ text, kind: 'answer', name: '', instructions: '', fields: [] })
const button = (root, name) => root.getByRole('button', { name, exact: typeof name === 'string' })
const click = (root, name) => button(root, name).click()
const textbox = (root, name) => root.getByRole('textbox', { name, exact: true })
const composer = (page) => textbox(page, 'Message Relay')
const conversation = (page) => page.getByRole('log', { name: 'Conversation', exact: true })
const draftPanel = (page) => page.getByRole('region', { name: 'Working draft', exact: true })
const draftText = (page) => textbox(draftPanel(page), 'Draft text')
const history = (page) => page.getByRole('navigation', { name: 'Chat history', exact: true })
const searchDialog = (page) => page.getByRole('dialog', { name: 'Search chats', exact: true })

async function fixture(t, replies) {
  const relay = relayServer('desktop-chat', { built: !process.argv.includes('--dev') })
  let browser
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  browser = await chromium.launch()
  const page = await browser.newPage({ viewport })
  page.setDefaultTimeout(12000)
  const calls = []
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route(url + '/api/desks/routine-assist', (route) => {
    const request = route.request().postDataJSON()
    calls.push(request)
    const reply = replies.get(request.prompt)
    if (reply) return route.fulfill({ json: { result: reply } })
    return route.fulfill({ status: 422, json: { error: 'Unexpected test prompt.' } })
  })
  await page.goto(url + '/#start')
  await composer(page).waitFor()
  return { page, calls, errors }
}

async function ask(page, prompt, replyText) {
  await composer(page).fill(prompt)
  await composer(page).press('Enter')
  await conversation(page).getByText(replyText, { exact: true }).waitFor()
}

async function editDraft(page, prompt) {
  const turn = conversation(page)
    .locator('article')
    .filter({ has: page.getByText(prompt, { exact: true }) })
  await click(turn, 'Edit draft')
  await draftText(page).waitFor()
  return draftText(page)
}

async function closeDraft(page) {
  await click(draftPanel(page), 'Close draft')
  await draftPanel(page).waitFor({ state: 'hidden' })
}

async function awaitSavedDraft(page) {
  await draftPanel(page).getByText('Saved in this chat', { exact: true }).waitFor()
}

async function newChat(page) {
  await page.keyboard.press('ControlOrMeta+n')
  await page.getByRole('heading', { name: 'What are you working on?', exact: true }).waitFor()
  assert.equal(await composer(page).inputValue(), '')
}

async function openSearch(page) {
  await page.keyboard.press('ControlOrMeta+f')
  const search = searchDialog(page).getByRole('combobox', { name: 'Search chats', exact: true })
  await search.waitFor()
  return search
}

test('working drafts stay beside the conversation, recover per answer, and stay out of follow-ups', async (t) => {
  const firstPrompt = 'Summarize the launch plan'
  const firstReply = answer(
    '## Launch outline\n\nStage the customer update on Tuesday.\n\n- Confirm the owner.',
  )
  const followUp = 'What should we confirm first?'
  const secondReply = answer('Start by confirming the operations owner.\n\nThen check the release calendar.')
  const otherPrompt = 'Brainstorm onboarding practices'
  const otherReply = answer('Pair a new teammate with a guide for the first week.')
  const firstDraft = 'Private working copy of the launch outline.\nReword before sharing.'
  const revisedFirstDraft = firstDraft + '\nKeep the first version specific to launch day.'
  const secondDraft = 'Private alternatives for the operations owner.'
  const { page, calls, errors } = await fixture(
    t,
    new Map([
      [firstPrompt, firstReply],
      [followUp, secondReply],
      [otherPrompt, otherReply],
    ]),
  )

  await ask(page, firstPrompt, 'Stage the customer update on Tuesday.')
  await editDraft(page, firstPrompt)
  assert.equal(await draftText(page).inputValue(), firstReply.text)
  const original = conversation(page).getByRole('heading', { name: 'Launch outline', exact: true })
  const [originalBox, draftBox, draftEditorBox, inputBox] = await Promise.all([
    original.boundingBox(),
    draftPanel(page).boundingBox(),
    draftText(page).boundingBox(),
    composer(page).boundingBox(),
  ])
  for (const [label, box] of [
    ['Original answer', originalBox],
    ['Draft editor', draftEditorBox],
    ['Composer', inputBox],
  ]) {
    assert.ok(box, `${label} is visible at desktop width.`)
    assert.ok(box.x >= -1 && box.x + box.width <= viewport.width + 1, `${label} fits horizontally.`)
    assert.ok(box.y >= -1 && box.y + box.height <= viewport.height + 1, `${label} is in the viewport.`)
  }
  assert.ok(draftBox)
  const beside = (box) => box.x + box.width <= draftBox.x + 1 || draftBox.x + draftBox.width <= box.x + 1
  assert.ok(beside(originalBox), 'The draft is beside the original answer.')
  assert.ok(originalBox.y < draftBox.y + draftBox.height && draftBox.y < originalBox.y + originalBox.height)
  assert.ok(beside(inputBox), 'The draft leaves room for the chat composer.')
  await composer(page).click()
  assert.ok(await composer(page).evaluate((element) => document.activeElement === element))

  await draftText(page).fill(firstDraft)
  await awaitSavedDraft(page)
  await closeDraft(page)
  await editDraft(page, firstPrompt)
  assert.equal(await draftText(page).inputValue(), firstDraft)
  const context = page.locator('.relay-context')
  await context.locator('summary').click()
  const preview = await context.locator('section').allTextContents()
  assert.deepEqual(preview, ['You' + firstPrompt + 'Relay' + firstReply.text])
  await ask(page, followUp, 'Start by confirming the operations owner.')
  assert.deepEqual(calls[1].history, [{ prompt: firstPrompt, reply: firstReply }])

  await editDraft(page, followUp)
  assert.equal(await draftText(page).inputValue(), secondReply.text)
  await draftText(page).fill(secondDraft)
  await awaitSavedDraft(page)
  await closeDraft(page)
  await editDraft(page, firstPrompt)
  assert.equal(await draftText(page).inputValue(), firstDraft)
  await draftText(page).fill(revisedFirstDraft)
  await awaitSavedDraft(page)
  await closeDraft(page)
  await newChat(page)
  await ask(page, otherPrompt, otherReply.text)
  assert.deepEqual(calls[2].history, [])
  await click(history(page), /^Summarize the launch plan/)
  await editDraft(page, followUp)
  assert.equal(await draftText(page).inputValue(), secondDraft)
  await closeDraft(page)
  await page.reload()
  await editDraft(page, firstPrompt)
  assert.equal(await draftText(page).inputValue(), revisedFirstDraft)
  await closeDraft(page)
  await editDraft(page, followUp)
  assert.equal(await draftText(page).inputValue(), secondDraft)
  await original.waitFor()
  assert.equal(calls.length, 3)
  assert.doesNotMatch(
    JSON.stringify(calls),
    /Private working copy|Private alternatives|Reword before sharing/,
  )
  assert.deepEqual(errors, [])
})

test('desktop chat shortcuts select the top search match and leave drafts alone', async (t) => {
  const staging = 'Release readiness for staging'
  const production = 'Release readiness for production'
  const budget = 'Outline the budget review'
  const replies = new Map([
    [staging, answer('Staging checks are complete.')],
    [production, answer('Production checks are due Friday.')],
    [budget, answer('Lead with the cost forecast.')],
  ])
  const { page, calls, errors } = await fixture(t, replies)
  await ask(page, staging, replies.get(staging).text)
  await newChat(page)
  await ask(page, production, replies.get(production).text)
  await newChat(page)
  await ask(page, budget, replies.get(budget).text)
  const answerDraft = 'Keep this separate version of the cost forecast.'
  const unsentMessage = 'Draft a follow-up about next quarter'
  await editDraft(page, budget)
  await composer(page).fill(unsentMessage)
  await draftText(page).fill(answerDraft)
  await awaitSavedDraft(page)

  const search = await openSearch(page)
  assert.ok(await search.evaluate((element) => document.activeElement === element))
  await search.pressSequentially('Release readiness')
  await searchDialog(page)
    .getByRole('option', { name: /^Release readiness for staging/ })
    .waitFor()
  await search.press('Escape')
  await searchDialog(page).waitFor({ state: 'hidden' })
  assert.equal(await draftText(page).inputValue(), answerDraft)
  assert.equal(await composer(page).inputValue(), unsentMessage)

  await click(page.getByRole('group', { name: 'Workspaces', exact: true }), 'Operations')
  await button(page, 'Build with Codex').waitFor()
  await page.keyboard.press('ControlOrMeta+n')
  assert.equal(await composer(page).count(), 0)
  await click(page.getByRole('group', { name: 'Workspaces', exact: true }), 'Today')
  await conversation(page).getByText(replies.get(budget).text, { exact: true }).waitFor()
  assert.equal(await composer(page).inputValue(), unsentMessage)

  const reopenedSearch = await openSearch(page)
  await reopenedSearch.fill('Release readiness')
  const results = searchDialog(page).getByRole('listbox', { name: 'Search results' }).getByRole('option')
  await results.nth(1).waitFor()
  assert.equal(await results.count(), 2)
  const top = (await results.first().getByRole('strong').innerText()).trim()
  await reopenedSearch.press('Enter')
  await searchDialog(page).waitFor({ state: 'hidden' })
  await conversation(page).getByText(replies.get(top).text, { exact: true }).waitFor()
  await click(history(page), /^Outline the budget review/)
  assert.equal(await composer(page).inputValue(), unsentMessage)
  await editDraft(page, budget)
  assert.equal(await draftText(page).inputValue(), answerDraft)
  assert.equal(calls.length, 3)
  assert.ok(calls.every((request) => request.history.length === 0))
  assert.deepEqual(errors, [])
})
