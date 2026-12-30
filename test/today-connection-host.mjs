// Production UI and real offline Relay server. No provider or sign-in.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const button = (page, name) => page.getByRole('button', { name, exact: true })
const focused = (field) => field.evaluate((node) => node === document.activeElement)

async function fixture(t) {
  const relay = relayServer('today-connection', { built: true })
  let browser
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1024, height: 620 } })
  page.setDefaultTimeout(8000)
  const requests = []
  await page.route('**/*', (route) => {
    const request = route.request()
    if (!request.url().startsWith(url + '/')) return route.abort()
    if (request.url() === url + '/api/desks/routine-assist') requests.push(request.postDataJSON())
    return route.continue()
  })
  const message = page.getByRole('textbox', { name: 'Message Relay' })
  return { page, url, message, requests }
}

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 840, height: 560 },
]) {
  test('Back to chat accepts the next keystrokes after a setup at ' + viewport.width, async (t) => {
    const { page, url, message, requests } = await fixture(t)
    await page.setViewportSize(viewport)
    await page.goto(url + '/#start')
    const prompt = 'Plan the spring visit 🌷'
    await message.fill(prompt)
    await button(page, 'Writing routine').press('Enter')
    const description = page.getByRole('textbox', { name: 'Describe your routine' })
    const setup = 'Turn my visitor notes into a briefing'
    await description.fill(setup)
    const back = button(page, 'Back to chat')
    await back.press('Enter')
    // Type without refocusing the composer or waiting for a later frame.
    await page.keyboard.type(' on Friday')
    assert.equal(await message.inputValue(), prompt + ' on Friday')
    assert.ok(await focused(message))

    // The saved setup remains available on reload, but the return action is over.
    await page
      .locator('.relay-meta')
      .getByText(/Chats stay/)
      .waitFor()
    await page.reload()
    assert.equal(await message.inputValue(), prompt + ' on Friday')
    assert.equal(await focused(message), false)

    await button(page, 'Drafts').press('Enter')
    const search = page.getByRole('combobox', { name: 'Search drafts' })
    await search.fill('visitor notes')
    await search.press('Enter')
    assert.equal(await description.inputValue(), setup)
    await back.press('Enter')
    await page.keyboard.type(' at noon')
    assert.equal(await message.inputValue(), prompt + ' on Friday at noon')
    assert.deepEqual(requests, [])
  })
}

test('Today opens ready to type and keeps an offline message through Connection', async (t) => {
  const { page, url, message, requests } = await fixture(t)
  await page.goto(url + '/#start')
  await message.waitFor()
  assert.ok(await focused(message))
  const prompt = 'List the launch risks for Friday’s review.'
  await page.keyboard.insertText(prompt)
  await page.keyboard.press('Enter')
  const alert = page.getByRole('alert').filter({ hasText: 'Connect the Default Codex account' })
  await alert.waitFor()
  assert.equal(await message.inputValue(), prompt)
  assert.deepEqual(requests, [{ mode: 'chat', prompt, history: [] }])
  const open = button(alert, 'Connection settings')
  const rect = await open.boundingBox()
  assert.ok(rect && rect.y >= 0 && rect.y + rect.height <= page.viewportSize().height)
  await open.press('Enter')
  const settings = page.getByRole('dialog', { name: 'Settings' })
  await settings.getByText(/couldn’t find the Codex CLI/).waitFor()
  await button(settings, 'Reconnect').waitFor()
  await button(settings, 'Close settings').click()
  await button(page, 'Switch workspace').click()
  await button(page, 'Today').press('Enter')
  assert.equal(await message.inputValue(), prompt)
  assert.ok(await focused(button(page, 'Today')))
  assert.equal(requests.length, 1)

  // Reload with a saved draft. Only a deliberate new send may retry.
  await page
    .locator('.relay-meta')
    .getByText(/Chats stay/)
    .waitFor()
  await page.reload()
  assert.equal(await message.inputValue(), prompt)
  assert.equal(await focused(message), false)
  assert.equal(requests.length, 1)
  await button(page, 'Send message').click()
  await open.waitFor()
  assert.deepEqual(requests, [requests[0], requests[0]])
})

test('a missing profile stays selected until the user explicitly chooses another account', async (t) => {
  const { page, url, message, requests } = await fixture(t)
  await page.addInitScript(() => localStorage.setItem('relay:design-account:today', 'unavailable'))
  await page.goto(url + '/#start')
  const prompt = 'What are the next steps?'
  await message.fill(prompt)
  await message.press('Enter')
  const alert = page.getByRole('alert').filter({ hasText: 'Connect the selected Codex account' })
  await button(alert, 'Connection settings').waitFor()
  const account = page.getByRole('combobox', { name: 'Codex account' })
  assert.equal(await account.inputValue(), 'unavailable')
  await account.selectOption('default')
  assert.equal(await message.inputValue(), prompt)
  assert.deepEqual(requests, [{ mode: 'chat', prompt, history: [], account: 'unavailable' }])
  await page.setViewportSize({ width: 840, height: 565 })
  await button(alert, 'Connection settings').click()
  await button(page.getByRole('dialog', { name: 'Settings' }), 'Reconnect').waitFor()
  assert.equal(requests.length, 1)
})

test('late Today startup respects keyboard navigation and unrelated failures have no connection advice', async (t) => {
  const { page, url, message } = await fixture(t)
  const ready = Promise.withResolvers()
  await page.route(url + '/api/desks', async (route) => {
    await ready.promise
    await route.continue()
  })
  await page.goto(url + '/#start')
  const tools = button(page, 'Workspace tools')
  try {
    await tools.focus()
  } finally {
    ready.resolve()
  }
  await message.waitFor()
  assert.ok(await focused(tools))
  await page.route(url + '/api/desks/routine-assist', (route) =>
    route.fulfill({ status: 400, json: { error: 'Shorten your message.' } }),
  )
  await message.fill('A synthetic validation failure')
  await message.press('Enter')
  await page.getByRole('alert').getByText('Shorten your message.').waitFor()
  assert.equal(await button(page, 'Connection settings').count(), 0)
})
