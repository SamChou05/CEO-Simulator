// Desktop Chromium with a disposable persistent profile and scripted replies.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const kickoff = 'Plan the kickoff'
const handoff = 'Outline the handoff'
const answer = (text) => ({ text, kind: 'answer', name: '', instructions: '', fields: [] })
const replies = new Map([
  [kickoff, answer('Start by agreeing on the kickoff agenda.')],
  [handoff, answer('Leave a written summary for the next owner.')],
])
const kickoffDraft = 'Draft an agenda with milestones and owners.'
const kickoffEditedAgain = 'Refine the kickoff agenda with named owners.'
const handoffNeedle = 'Include a contingency checklist'
const handoffDraft = handoffNeedle + '\nSave the decision log for the next owner.'
const unsent = 'Could you turn the handoff into a short checklist?'
const firstFile = {
  name: 'supplier-list.txt',
  original: 'Find suppliers.',
  edited: 'Compare supplier lead times.',
}
const secondFile = {
  name: 'launch-checklist.md',
  original: '# Launch checklist\n',
  edited: '# Launch checklist\n\nConfirm the customer rollout list.',
}

const button = (root, name) => root.getByRole('button', { name, exact: typeof name === 'string' })
const click = (root, name) => button(root, name).click()
const textbox = (root, name) => root.getByRole('textbox', { name, exact: true })
const composer = (page) => textbox(page, 'Message Relay')
const conversation = (page) => page.getByRole('log', { name: 'Conversation', exact: true })
const workingDraft = (page) => page.getByRole('region', { name: 'Working draft', exact: true })
const draftText = (page) => textbox(workingDraft(page), 'Draft text')
const chatHistory = (page) => page.getByRole('navigation', { name: 'Chat history', exact: true })

async function ask(page, prompt) {
  await composer(page).fill(prompt)
  await composer(page).press('Enter')
  await conversation(page).getByText(replies.get(prompt).text, { exact: true }).waitFor()
}

async function openReply(page, prompt) {
  const turn = conversation(page)
    .locator('article')
    .filter({ has: page.getByText(prompt, { exact: true }) })
  await click(turn, 'Edit draft')
  await draftText(page).waitFor()
}

async function closeDraft(page) {
  await click(workingDraft(page), 'Close draft')
  await workingDraft(page).waitFor({ state: 'hidden' })
}

async function savedDraft(page) {
  await workingDraft(page).getByText('Saved in this chat', { exact: true }).waitFor()
}

async function editFile(page, file) {
  await click(page, 'Open file')
  const dialog = page.getByRole('dialog', { name: 'Open a draft', exact: true })
  await dialog.locator('input[type=file]').setInputFiles({
    name: file.name,
    mimeType: file.name.endsWith('.md') ? 'text/markdown' : 'text/plain',
    buffer: Buffer.from(file.original, 'utf8'),
  })
  await click(dialog, 'Open copy')
  await dialog.waitFor({ state: 'hidden' })
  await draftText(page).fill(file.edited)
  await savedDraft(page)
}

async function attachDraft(page, text) {
  await draftText(page).evaluate((field) => {
    field.focus()
    field.setSelectionRange(0, 0)
  })
  await click(workingDraft(page), 'Attach to chat')
  const dialog = page.getByRole('dialog', { name: 'Attach to chat', exact: true })
  assert.equal(await dialog.locator('pre').textContent(), text)
  await click(dialog, 'Attach to message')
  await dialog.waitFor({ state: 'hidden' })
  await button(page, 'Review attachment').waitFor()
}

test('Today resumes the latest individual drafts after fully quitting Chromium and restarting Relay', async (t) => {
  const relay = relayServer('resume-drafts', { built: !process.argv.includes('--dev') })
  const profile = await mkdtemp(join(tmpdir(), 'relay-resume-drafts-'))
  let context
  t.after(async () => {
    try {
      await relay.cleanup(context)
    } finally {
      await rm(profile, { recursive: true, force: true, maxRetries: 3 })
    }
  })
  const url = await relay.start()
  const requests = []
  const errors = []

  async function launch() {
    context = await chromium.launchPersistentContext(profile, { viewport: { width: 1320, height: 900 } })
    context.setDefaultTimeout(12000)
    await context.route(url + '/api/desks/routine-assist', (route) => {
      const request = route.request().postDataJSON()
      requests.push(request)
      const reply = replies.get(request.prompt)
      if (request.mode === 'chat' && reply) return route.fulfill({ json: { result: reply } })
      return route.fulfill({ status: 422, json: { error: 'Unexpected test request.' } })
    })
    const page = context.pages()[0] ?? (await context.newPage())
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(url + '/#start')
    await composer(page).waitFor()
    return page
  }

  let page = await launch()
  await ask(page, kickoff)
  await openReply(page, kickoff)
  await draftText(page).fill(kickoffDraft)
  await savedDraft(page)
  await closeDraft(page)
  await ask(page, handoff)
  await openReply(page, handoff)
  await draftText(page).fill(handoffDraft)
  await savedDraft(page)

  await editFile(page, firstFile)
  await editFile(page, secondFile)
  await click(chatHistory(page), /^Plan the kickoff/)
  await openReply(page, kickoff)
  await draftText(page).fill(kickoffEditedAgain)
  await savedDraft(page)
  await openReply(page, handoff)
  assert.equal(await draftText(page).inputValue(), handoffDraft)
  await attachDraft(page, handoffDraft)
  await composer(page).fill(unsent)
  await savedDraft(page)

  // Merely opening older work should neither move it up the list nor reopen
  // its editor when the browser next starts.
  await click(chatHistory(page), /^supplier-list\.txt/)
  await draftText(page).waitFor()
  assert.equal(await draftText(page).inputValue(), firstFile.edited)
  assert.deepEqual(
    requests.map(({ prompt }) => prompt),
    [kickoff, handoff],
  )
  await context.close()
  context = undefined
  await relay.stop()
  assert.equal(await relay.start(), url)
  page = await launch()

  const recent = page.getByRole('region', { name: 'Continue working', exact: true })
  await recent.waitFor()
  assert.equal(await workingDraft(page).count(), 0)
  assert.equal(await composer(page).inputValue(), '')
  const recentDrafts = recent.getByRole('button', { name: /^(?!All drafts$).+/ })
  await recentDrafts.nth(2).waitFor()
  const cards = await recentDrafts.allTextContents()
  assert.equal(cards.length, 3)
  assert.match(cards[0], /Plan the kickoff/)
  assert.match(cards[0], /Message/)
  assert.match(cards[1], /Plan the kickoff/)
  assert.match(cards[1], /Reply 1/)
  assert.match(cards[2], /launch-checklist\.md/)
  assert.match(cards[2], /File/)

  await click(recent, 'All drafts')
  const dialog = page.getByRole('dialog', { name: 'Drafts', exact: true })
  const search = dialog.getByRole('combobox', { name: 'Search drafts', exact: true })
  const options = dialog.getByRole('option')
  await options.nth(4).waitFor()
  assert.equal(await options.count(), 5)
  await search.fill(firstFile.name)
  await options.filter({ hasText: firstFile.name }).waitFor()
  assert.equal(await options.count(), 1)
  assert.match(await options.first().textContent(), /File/)
  await search.fill(handoffNeedle)
  await options.filter({ hasText: handoff }).waitFor()
  assert.equal(await options.count(), 1)
  assert.match(await options.first().textContent(), /Reply 2/)
  await search.press('Enter')
  await dialog.waitFor({ state: 'hidden' })
  await draftText(page).waitFor()
  assert.equal(await draftText(page).inputValue(), handoffDraft)
  assert.equal(await composer(page).inputValue(), unsent)
  await click(page, 'Review attachment')
  const attachment = page.getByRole('dialog', { name: 'Review attachment', exact: true })
  assert.equal(await attachment.locator('pre').textContent(), handoffDraft)
  await click(attachment, 'Close')
  assert.deepEqual(
    requests.map(({ prompt }) => prompt),
    [kickoff, handoff],
  )
  assert.deepEqual(errors, [])
})
