// Real UI over an offline snapshot, simulated file reads and a delayed message receipt.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

const memo = 'Ask Scout to double-check the release branch before the next change.'
async function setup(t) {
  const app = await chatProject(t)
  if (!app) return
  const { page, button, p, actions, errors } = app
  const other = { ...p, id: 'billing', name: 'Billing', cwd: '/billing' }
  const publish = () =>
    page.evaluate(
      (projects) => window.publish({ projects, online: true, signedIn: true, models: [] }),
      [p, other],
    )
  await publish()
  const path = 'dialog.ts'
  const source = 'export const initial = true\nexport const second = false\n'
  const reads = []
  await page.route('**/api/action', (route) => {
    const request = route.request().postDataJSON()
    const reply = (result) => {
      reads.push([request.type, request.project])
      return route.fulfill({ json: { result } })
    }
    if (request.type === 'listFiles')
      return reply({
        checkoutId: 'c'.repeat(43),
        files: [{ path }],
        branch: 'main',
        total: 1,
        truncated: false,
      })
    if (request.type === 'readFile' && request.path === path)
      return reply({ path, text: source, size: source.length, truncated: false, binary: false })
    return route.fallback()
  })
  t.after(() => {
    assert.deepEqual(errors, [])
    assert.deepEqual(actions, [])
    assert.ok(reads.every(([, project]) => project === p.id))
  })
  const hotkey = (key) => page.keyboard.press('ControlOrMeta+' + key)
  const quick = async (title) => {
    await hotkey('k')
    const search = page.getByRole('combobox', { name: 'Search workspace' })
    await search.fill(title)
    const target = page.getByRole('option', { name: new RegExp('^' + title) }).first()
    await target.waitFor()
    await target.click()
    await search.waitFor({ state: 'hidden' })
  }
  const shade = (kind) =>
    page.locator('.shade.panel-' + kind + ':visible').click({ position: { x: 2, y: 4 } })
  const prompt = page.getByRole('dialog', { name: 'Discard unsaved changes?' })
  const input = page.getByRole('textbox', { name: 'Message Ari', exact: true })
  const message = page.getByPlaceholder('Share a finding or change of direction…')
  return { ...app, other, path, reads, publish, quick, hotkey, shade, prompt, input, message }
}
async function focused(field) {
  await field.waitFor()
  assert.ok(await field.evaluate((el) => el === document.activeElement))
}
async function mark(field, text = memo) {
  await field.fill(text)
  await field.evaluate((el) => el.setSelectionRange(8, 21, 'backward'))
  const before = await field.elementHandle()
  return async () => {
    await focused(field)
    assert.ok(await field.evaluate((el, old) => el === old, before))
    assert.equal(await field.inputValue(), text)
    assert.deepEqual(
      await field.evaluate((el) => [el.selectionStart, el.selectionEnd, el.selectionDirection]),
      [8, 21, 'backward'],
    )
  }
}

test('temporary Tools, Files and New message visits restore the same expanded chat on Back, X, Escape and backdrop', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, hotkey, quick, shade, input, path, reads } = app
  await button('Open Ari conversation').click()
  await button('Expand composer').click()
  const same = await mark(input, memo.repeat(80))
  await hotkey('Shift+p')
  await button('Close project tools').click()
  await same()
  await button('Project tools').click()
  await button('Files').click()
  await button(path).waitFor()
  await quick('Browse files')
  assert.equal(await page.locator('.files-view').count(), 1)
  assert.equal(reads.length, 1)
  await button('Back').click()
  await same()
  await hotkey('Shift+e')
  await button(path).waitFor()
  await button('Close project files').click()
  await same()
  await quick('Browse files')
  await button(path).waitFor()
  await shade('files')
  await same()
  await quick('New message')
  await app.message.waitFor()
  await page.keyboard.press('Escape')
  await same()
  assert.ok(await button('Restore composer').isVisible())
})
test('a rule keeps its text across tool selection, phone cancellation and stale project switch confirmation', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, quick, input, path, prompt } = app
  await button('Open Ari conversation').click()
  await input.fill('/connect Scout Park')
  await input.press('Enter')
  const same = await mark(page.getByRole('textbox', { name: /Note to recipient/ }))
  await quick('Project tools')
  await quick('Project tools')
  assert.equal(await page.locator('.tool-launcher').count(), 1)
  await button('Files').click()
  await button(path).waitFor()
  await button('Close project files').click()
  await same()
  await page.setViewportSize({ width: 320, height: 660 })
  await quick('Billing')
  await prompt.waitFor()
  await focused(button('Return to draft'))
  assert.match(await prompt.innerText(), /unsaved rule/)
  assert.equal(await prompt.evaluate((el) => el.scrollWidth > el.clientWidth), false)
  await page.keyboard.press('Shift+Tab')
  await focused(button('Discard and continue'))
  await page.keyboard.press('Escape')
  await same()
  await quick('Billing')
  await prompt.waitFor()
  app.other.cwd = '/elsewhere'
  await app.publish()
  await prompt.getByText(/workspace changed/).waitFor()
  assert.equal(await button('Discard and continue').count(), 0)
  await button('Return to draft').click()
  await same()
})
test('an unsent message survives self-navigation and Files, and only an explicit discard switches projects', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { button, page, quick, message, path, prompt } = app
  await quick('New message')
  const same = await mark(message)
  await quick('New message')
  await same()
  await quick('Browse files')
  await button(path).waitFor()
  await page.keyboard.press('Escape')
  await same()
  await quick('Billing')
  await prompt.waitFor()
  assert.equal(await page.locator('header h1').innerText(), 'Garden')
  await button('Return to draft').click()
  await same()
  await quick('Billing')
  await prompt.waitFor()
  app.ari.chat.push({ id: 'progress', text: 'In progress', role: 'assistant', at: 4 })
  await app.publish()
  await button('Discard and continue').click()
  await page.locator('header h1').filter({ hasText: 'Billing' }).waitFor()
  assert.equal(await page.locator('.panel-message').count(), 0)
  assert.equal(await page.evaluate((value) => JSON.stringify(localStorage).includes(value), memo), false)
})
test('a finding and a task from a file excerpt are protected without replacing the original Files view', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { button, page, quick, hotkey, shade, reads, path, prompt } = app
  await hotkey('Shift+b')
  await page.getByTitle('Add finding').click()
  const same = await mark(page.getByPlaceholder('Keep a concise, reusable finding…'))
  await hotkey('Shift+e')
  await button(path).waitFor()
  await shade('files')
  await same()
  await quick('New message')
  await app.message.waitFor()
  await button('Close').click()
  await same()
  await quick('Billing')
  await prompt.getByText(/unsaved finding/).waitFor()
  await button('Return to draft').click()
  await same()
  await page.keyboard.press('Escape')
  await hotkey('Shift+e')
  await button(path).click()
  await button('Line 1').click()
  await page
    .getByRole('dialog', { name: 'Project files' })
    .getByRole('button', { name: 'New task', exact: true })
    .click()
  const task = await mark(page.locator('[name=title]'))
  const original = await page.locator('.files-view').elementHandle()
  const count = reads.length
  await quick('Browse files')
  await task()
  assert.equal(reads.length, count)
  assert.ok(await page.locator('.files-view').evaluate((el, prior) => el === prior, original))
  await quick('Billing')
  await prompt.getByText(/unsaved task/).waitFor()
  await button('Return to draft').click()
  await task()
  await button('Back').click()
  await page
    .getByRole('dialog', { name: 'Project files' })
    .getByRole('button', { name: 'New task', exact: true })
    .click()
  assert.equal(await page.locator('[name=title]').inputValue(), memo)
  await quick('Billing')
  await prompt.getByText(/unsaved task/).waitFor()
})
test('ordinary switches need no confirmation for untouched or reverted forms, search, stored chats or recoverable tasks', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { button, quick, page, input, message, prompt } = app
  const switchTo = async (name) => {
    await quick(name)
    assert.equal(await prompt.count(), 0)
    await page.locator('header h1').filter({ hasText: name }).waitFor()
  }
  await button('Open Ari conversation').click()
  await input.fill(memo)
  await switchTo('Billing')
  await quick('New message')
  await message.waitFor()
  await switchTo('Garden')
  await button('Open Ari conversation').click()
  assert.equal(await input.inputValue(), memo)
  await quick('New message')
  await message.fill(memo)
  await message.fill('')
  await switchTo('Billing')
  await quick('New task')
  await page.locator('[name=title]').fill(memo)
  await switchTo('Garden')
  await quick('Workspace preferences')
  await page.getByLabel('Layout name', { exact: true }).waitFor()
  await switchTo('Billing')
})

test('a message acknowledged under Files returns to the receipt instead of a sendable duplicate', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, p, quick, path, message, prompt } = app
  const ack = Promise.withResolvers()
  const sends = []
  t.after(() => ack.resolve())
  await page.route('**/api/action', async (route) => {
    const request = route.request().postDataJSON()
    if (request.type !== 'message') return route.fallback()
    sends.push(request.text)
    await ack.promise
    p.messages.push({ ...request, id: 'confirmed', at: 42, state: 'sent' })
    return route.fulfill({ json: { result: 'confirmed' } })
  })
  await quick('New message')
  await message.fill(memo)
  const submitted = page.waitForRequest('**/api/action')
  await button('Send message').click()
  await submitted
  await quick('Browse files')
  await button(path).waitFor()
  ack.resolve()
  await page.locator('[aria-label="Message details"]').waitFor({ state: 'attached' })
  assert.ok(await button(path).isVisible())
  await button('Close project files').click()
  await page.getByRole('dialog', { name: 'Message details' }).waitFor()
  assert.equal(await button('Send message').count(), 0)
  await quick('Go to tasks')
  assert.equal(await prompt.count(), 0)
  assert.deepEqual(sends, [memo])
})
