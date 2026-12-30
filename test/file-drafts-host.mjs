// Desktop Chromium, real browser file handling and persistence, scripted AI responses.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const unsent = 'An unsent question from the previous chat'
const filename = 'agenda.md'
const original =
  '# Private agenda\n\n**Review notes** stay on this device.\n<em>Read this tag literally.</em>\n'
const excerpt = 'Publish the schedule on Tuesday.'
const edited = original + '\nEditorial note 🧭\n' + excerpt + '\n'
const revisedExcerpt = 'Send the schedule to the team on Tuesday.'
const revised = edited.replace(excerpt, revisedExcerpt)
const instructions = 'Say who should receive the schedule.'
const firstPrompt = 'What is the next step?'
const followUp = 'Who should check it?'
const answer = (text) => ({ text, kind: 'answer', name: '', instructions: '', fields: [] })
const firstReply = answer('Confirm the owner first.')
const followUpReply = answer('Ask the project lead to check.')

const button = (root, name) => root.getByRole('button', { name, exact: typeof name === 'string' })
const click = (root, name) => button(root, name).click()
const textbox = (root, name) => root.getByRole('textbox', { name, exact: true })
const composer = (page) => textbox(page, 'Message Relay')
const workingDraft = (page) => page.getByRole('region', { name: 'Working draft', exact: true })
const draftText = (page) => textbox(workingDraft(page), 'Draft text')
const conversation = (page) => page.getByRole('log', { name: 'Conversation', exact: true })
const chats = (page) => page.getByRole('navigation', { name: 'Chat history', exact: true })
const exactText = (root, text) => root.getByText(text, { exact: true })

async function fixture(t) {
  const relay = relayServer('file-drafts', { built: !process.argv.includes('--dev') })
  let browser
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1320, height: 900 }, acceptDownloads: true })
  page.setDefaultTimeout(12000)
  const requests = []
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route(url + '/api/desks/routine-assist', (route) => {
    const request = route.request().postDataJSON()
    requests.push(request)
    if (request.mode === 'chat' && request.prompt === firstPrompt)
      return route.fulfill({ json: { result: firstReply } })
    if (request.mode === 'chat' && request.prompt === followUp)
      return route.fulfill({ json: { result: followUpReply } })
    if (request.mode === 'rewrite' && request.prompt === instructions)
      return route.fulfill({ json: { result: { text: revisedExcerpt } } })
    return route.fulfill({ status: 422, json: { error: 'Unexpected test request.' } })
  })
  await page.goto(url + '/#start')
  await composer(page).waitFor()
  return { page, requests, errors }
}

async function openFile(page, file) {
  await click(page, 'Open file')
  const dialog = page.getByRole('dialog', { name: 'Open a draft', exact: true })
  await dialog.locator('input[type=file]').setInputFiles(file)
  return dialog
}

async function assertFilePreview(dialog, expected) {
  const preview = dialog.locator('pre')
  await preview.waitFor()
  assert.equal(await preview.textContent(), expected)
}

async function savedDraft(page) {
  await exactText(workingDraft(page), 'Saved in this chat').waitFor()
}

async function restore(page, choice, text) {
  await click(workingDraft(page), 'Draft history')
  const history = page.getByRole('dialog', { name: 'Draft history', exact: true })
  const versions = history.getByRole('combobox', { name: 'Draft version', exact: true })
  const value = await versions.locator('option').filter({ hasText: choice }).getAttribute('value')
  await versions.selectOption({ value })
  assert.equal(await history.locator('pre').textContent(), text)
  await click(history, 'Restore version')
  await history.waitFor({ state: 'hidden' })
  assert.equal(await draftText(page).inputValue(), text)
  await savedDraft(page)
}

function withoutAccount(request) {
  const { account, ...body } = request
  assert.ok(account === undefined || typeof account === 'string')
  return body
}

async function sendChat(page, prompt, reply) {
  await composer(page).fill(prompt)
  await composer(page).press('Enter')
  await exactText(conversation(page), reply.text).waitFor()
}

test('canceling a replacement file preserves the preview, blank draft name and unsent chat', async (t) => {
  const { page, requests, errors } = await fixture(t)
  await page.setViewportSize({ width: 840, height: 560 })
  await composer(page).fill(unsent)
  const dialog = await openFile(page, {
    name: filename,
    mimeType: 'text/markdown',
    buffer: Buffer.from(original),
  })
  await assertFilePreview(dialog, original)
  await click(dialog, 'Blank draft')
  await textbox(dialog, 'Draft name').fill('Festival agenda')
  await click(dialog, 'From a file')
  const change = button(dialog, 'Change file')
  const picker = page.waitForEvent('filechooser')
  await change.press('Enter')
  // Playwright's setFiles([]) fires change. Dispatch the chooser's cancel instead.
  await (await picker).element().dispatchEvent('cancel', { bubbles: true, cancelable: false })
  assert.equal(await dialog.isVisible(), true)
  await assertFilePreview(dialog, original)
  await click(dialog, 'Blank draft')
  assert.equal(await textbox(dialog, 'Draft name').inputValue(), 'Festival agenda')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await composer(page).inputValue(), unsent)
  assert.deepEqual(requests, [])
  assert.deepEqual(errors, [])
})

test('opens a Markdown file as a separate local draft and exports an exact copy', async (t) => {
  const { page, requests, errors } = await fixture(t)
  const directory = await mkdtemp(join(tmpdir(), 'relay-file-draft-test-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const source = join(directory, filename)
  await writeFile(source, original, 'utf8')
  await composer(page).fill(unsent)
  const opened = await openFile(page, source)
  await assertFilePreview(opened, original)
  assert.equal(await opened.getByRole('heading', { name: 'Private agenda', exact: true }).count(), 0)
  assert.equal(await opened.locator('pre em').count(), 0)
  assert.deepEqual(requests, [])
  await click(opened, 'Open copy')
  await opened.waitFor({ state: 'hidden' })
  await draftText(page).waitFor()
  assert.equal(await draftText(page).inputValue(), original)
  const fileChat = button(chats(page), /^agenda\.md(?:\s|$)/)
  await fileChat.waitFor()
  assert.equal(await fileChat.getAttribute('aria-current'), 'page')
  await button(chats(page), /^An unsent question from the previous chat/).waitFor()
  assert.equal(await composer(page).inputValue(), '')
  assert.deepEqual(requests, [])

  await draftText(page).fill(edited)
  await savedDraft(page)
  await page.reload()
  await draftText(page).waitFor()
  assert.equal(await draftText(page).inputValue(), edited)
  assert.equal(await fileChat.getAttribute('aria-current'), 'page')
  assert.deepEqual(requests, [])

  await draftText(page).evaluate((field, selected) => {
    const start = field.value.indexOf(selected)
    field.focus()
    field.setSelectionRange(start, start + selected.length)
  }, excerpt)
  await click(workingDraft(page), 'Revise')
  const review = page.getByRole('dialog', { name: 'Revise draft', exact: true })
  await exactText(review, excerpt).waitFor()
  await textbox(review, 'Revision instructions').fill(instructions)
  await click(review, 'Suggest changes')
  await click(review, 'Preview')
  await exactText(review, revisedExcerpt).waitFor()
  assert.equal(requests.length, 1)
  assert.deepEqual(withoutAccount(requests[0]), { mode: 'rewrite', text: excerpt, prompt: instructions })
  await click(review, 'Apply revision')
  await review.waitFor({ state: 'hidden' })
  assert.equal(await draftText(page).inputValue(), revised)
  await savedDraft(page)

  await restore(page, /^Original draft/, original)
  await restore(page, /^Before restore/, revised)
  const save = page.getByRole('dialog', { name: 'Save a copy', exact: true })
  await click(workingDraft(page), 'Save a copy')
  const [download] = await Promise.all([page.waitForEvent('download'), click(save, 'Save copy')])
  assert.equal(download.suggestedFilename(), 'agenda-copy.md')
  assert.deepEqual(await readFile(await download.path()), Buffer.from(revised, 'utf8'))
  assert.deepEqual(await readFile(source), Buffer.from(original, 'utf8'))
  await save.waitFor({ state: 'hidden' })
  assert.ok(await draftText(page).evaluate((el) => el === document.activeElement))
  assert.equal(requests.length, 1)

  await sendChat(page, firstPrompt, firstReply)
  await sendChat(page, followUp, followUpReply)
  assert.deepEqual(requests.slice(1).map(withoutAccount), [
    { mode: 'chat', prompt: firstPrompt, history: [] },
    { mode: 'chat', prompt: followUp, history: [{ prompt: firstPrompt, reply: firstReply }] },
  ])
  assert.deepEqual(errors, [])
})

test('invalid files and a cancelled import leave the previous unsent message alone', async (t) => {
  const { page, requests, errors } = await fixture(t)
  await composer(page).fill(unsent)
  const input = (name, buffer) => ({ name, mimeType: 'text/plain', buffer })
  for (const [file, message] of [
    [input('broken.txt', Buffer.from([0xc3, 0x28])), /UTF.?8/i],
    [input('too-long.txt', Buffer.from('a'.repeat(100001))), /100[,. ]?000/],
  ]) {
    const dialog = await openFile(page, file)
    await dialog.getByRole('alert').filter({ hasText: message }).waitFor()
    const open = button(dialog, 'Open copy')
    if (await open.isVisible()) assert.ok(await open.isDisabled())
    await click(dialog, 'Cancel')
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(await composer(page).inputValue(), unsent)
    assert.equal(await workingDraft(page).count(), 0)
  }

  const sample = 'Plain text can be inspected without opening a copy.\n'
  const dialog = await openFile(page, input('notes.txt', Buffer.from(sample, 'utf8')))
  await assertFilePreview(dialog, sample)
  await click(dialog, 'Cancel')
  await dialog.waitFor({ state: 'hidden' })
  await page.reload()
  assert.equal(await composer(page).inputValue(), unsent)
  assert.equal(await workingDraft(page).count(), 0)
  assert.deepEqual(requests, [])
  assert.deepEqual(errors, [])
})

test('export shortcut keeps typing in the message even with draft text selected', async (t) => {
  const { page, requests, errors } = await fixture(t)
  await page.setViewportSize({ width: 840, height: 560 })
  const opened = await openFile(page, {
    name: filename,
    mimeType: 'text/markdown',
    buffer: Buffer.from(original),
  })
  await click(opened, 'Open copy')
  const editor = draftText(page)
  const message = composer(page)
  await editor.fill(edited)
  await editor.evaluate((el) => el.setSelectionRange(5, 22))
  await message.fill(unsent)
  await message.evaluate((el) => el.setSelectionRange(3, 9, 'backward'))
  const save = page.getByRole('dialog', { name: 'Save a copy', exact: true })
  for (const action of ['cancel', 'download']) {
    await page.keyboard.press('Control+s')
    await assertFilePreview(save, edited)
    if (action === 'cancel') await page.keyboard.press('Escape')
    else {
      const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter')])
      assert.deepEqual(await readFile(await download.path()), Buffer.from(edited))
    }
    await save.waitFor({ state: 'hidden' })
    // Include any focus changes scheduled just after the dialog closes.
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
    await page.keyboard.type('x')
    assert.equal(await editor.inputValue(), edited)
    assert.equal(await message.inputValue(), unsent.replace('unsent', action === 'cancel' ? 'x' : 'xx'))
  }
  await savedDraft(page)
  await page.reload()
  await editor.waitFor()
  assert.equal(await editor.inputValue(), edited)
  assert.equal(await message.inputValue(), unsent.replace('unsent', 'xx'))
  assert.deepEqual(requests, [])
  assert.deepEqual(errors, [])
})

test('keyboard export can retry a canceled or failed native save without leaving the dialog', async (t) => {
  const { page, requests, errors } = await fixture(t)
  await page.setViewportSize({ width: 840, height: 560 })
  await click(page, 'Open file')
  const dialog = page.getByRole('dialog', { name: 'Open a draft' })
  await click(dialog, 'Blank draft')
  await textbox(dialog, 'Draft name').fill('Agenda')
  await click(dialog, 'Create draft')
  const editor = draftText(page)
  await editor.fill(edited)
  // Delay the simulated Mac response until the controls have been disabled.
  await page.evaluate(() => {
    window.copies = []
    window.webkit = {
      messageHandlers: {
        saveDraft: {
          postMessage(copy) {
            window.copies.push(copy)
            return new Promise((resolve, reject) => {
              window.finish = (result) =>
                result === 'failed' ? reject(Error('Unavailable')) : resolve(result)
            })
          },
        },
      },
    }
  })
  const save = page.getByRole('dialog', { name: 'Save a copy' })
  const name = textbox(save, 'File name')
  await page.keyboard.press('Control+s')
  await name.fill('Weekend notes')
  for (const result of [false, 'failed', true]) {
    await page.keyboard.press('Enter')
    await name.and(page.locator(':disabled')).waitFor()
    await page.evaluate((result) => window.finish(result), result)
    if (result === true) break
    await name.and(page.locator(':enabled')).waitFor()
    if (result === 'failed') await save.getByRole('alert').waitFor()
    assert.ok(await name.evaluate((el) => document.activeElement === el))
  }
  await save.waitFor({ state: 'hidden' })
  assert.ok(await editor.evaluate((el) => document.activeElement === el))
  assert.deepEqual(
    await page.evaluate(() => window.copies),
    Array(3).fill({ name: 'Weekend notes.txt', text: edited }),
  )
  assert.deepEqual(requests, [])
  assert.deepEqual(errors, [])
})

test('failed file changes keep the previous preview and keyboard retry opens the right copy', async (t) => {
  const { page, requests, errors } = await fixture(t)
  await page.setViewportSize({ width: 840, height: 560 })
  await composer(page).fill(unsent)
  // Two directories can contain different drafts with identical names.
  const file = (text) => ({
    name: 'Launch plan – ' + '地域別の予定'.repeat(11) + '.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from(text),
  })
  const first = original.repeat(80)
  const replacement = edited.repeat(75)
  const dialog = await openFile(page, file(first))
  await assertFilePreview(dialog, first)
  const preview = dialog.locator('pre')
  await preview.evaluate((element) => (element.scrollTop = 540))
  const change = button(dialog, 'Change file')
  async function replace(text) {
    const chooser = page.waitForEvent('filechooser')
    await change.press('Enter')
    await (await chooser).setFiles(file(text))
  }

  await replace([0xc3, 0x28])
  await dialog.getByRole('alert').filter({ hasText: /UTF-8/ }).waitFor()
  assert.equal(await preview.count(), 1)
  await assertFilePreview(dialog, first)
  assert.equal(await preview.evaluate((element) => element.scrollTop), 540)
  assert.ok(await change.evaluate((element) => document.activeElement === element))
  assert.ok(await button(dialog, 'Open previous copy').isVisible())
  assert.ok(await dialog.evaluate((element) => element.scrollHeight <= element.clientHeight))

  await replace(replacement)
  await button(dialog, 'Open copy').waitFor()
  await assertFilePreview(dialog, replacement)
  assert.equal(await preview.evaluate((element) => element.scrollTop), 0)
  assert.equal(await dialog.getByRole('alert').count(), 0)
  await click(dialog, 'Open copy')
  await savedDraft(page)
  await page.reload()
  assert.equal(await draftText(page).inputValue(), replacement)
  await click(workingDraft(page), 'Save a copy')
  const save = page.getByRole('dialog', { name: 'Save a copy' })
  await assertFilePreview(save, replacement)
  const [download] = await Promise.all([page.waitForEvent('download'), click(save, 'Save copy')])
  assert.deepEqual(await readFile(await download.path()), Buffer.from(replacement))
  await page.setViewportSize({ width: 1320, height: 900 })
  await click(chats(page), /^An unsent question from the previous chat/)
  assert.equal(await composer(page).inputValue(), unsent)

  await openFile(page, file(first))
  await assertFilePreview(dialog, first)
  await replace([0xc3, 0x28])
  await click(dialog, 'Open previous copy')
  assert.equal(await draftText(page).inputValue(), first)
  assert.deepEqual(requests, [])
  assert.deepEqual(errors, [])
})
