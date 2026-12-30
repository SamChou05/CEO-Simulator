import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'
import { button } from './helpers/loopback-host.mjs'

test('an oversized paste never replaces the selection with a partial request or record', async (t) => {
  const relay = relayServer('paste', { built: true })
  const browser = await chromium.launch()
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  const page = await browser.newPage({ viewport: { width: 840, height: 560 } })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const sends = []
  await page.route('**/*', (route) => {
    const request = route.request()
    if (!request.url().startsWith(url + '/') || request.url().endsWith('-assist')) {
      sends.push(request.url())
      return route.abort()
    }
    return route.continue()
  })
  // Headless Chromium keeps this clipboard in its own process. Exercise the
  // native paste command so the browser would really truncate without the guard.
  await page.context().grantPermissions(['clipboard-write'], { origin: url })
  async function paste(text) {
    await page.evaluate((text) => navigator.clipboard.writeText(text), text)
    await page.keyboard.press('ControlOrMeta+v')
  }
  const warning = page.getByRole('alertdialog', { name: 'Paste too long' })
  async function exercise(name, escape = false) {
    const field = page.getByRole('textbox', { name, exact: true })
    const limit = await field.evaluate((el) =>
      el.maxLength >= 0 ? el.maxLength : Number(el.dataset.pasteLimit),
    )
    if (name === 'Notes' || name === 'Title') assert.equal(limit, name === 'Notes' ? 16000 : 160)
    assert.ok(limit > 12)
    const original = 'A few notes.'
    await field.fill(original)
    const range = () =>
      field.evaluate((el) => [
        el === document.activeElement,
        el.selectionStart,
        el.selectionEnd,
        el.selectionDirection,
      ])
    await field.evaluate((el) => el.setSelectionRange(2, 5, 'backward'))
    const fits = 'x'.repeat(limit - original.length + 3)
    await paste(fits.slice(0, 2) + '\r\n' + fits.slice(2))
    await warning.waitFor()
    assert.match(await warning.innerText(), /by 1 character to fit/)
    if (escape) await page.keyboard.press('Escape')
    else await button(warning, 'Back to editing').press('Enter')
    await warning.waitFor({ state: 'hidden' })
    assert.equal(await field.inputValue(), original)
    assert.deepEqual(await range(), [true, 2, 5, 'backward'], name)
    await paste(fits)
    assert.equal(await field.inputValue(), 'A ' + fits + ' notes.')
    assert.equal(await warning.count(), 0)
    await field.fill('')
  }
  await page.goto(url + '/#start')
  await exercise('Message Relay')
  await button(page, 'Import a plan').click()
  await button(page, 'Try a sample plan').click()
  await exercise('Workspace name', true)
  await page.locator('.linked-import-name input').fill('Short review')
  await button(page, 'Create workspace').click()
  await exercise('Ask about this workspace')
  await button(page, 'Open Launch Lantern Desk').click()
  await exercise('Notes', true)
  await exercise('Title')
  await button(page, 'Close record').click()
  await page.keyboard.press('Escape')
  await button(page, 'Open panes').click()
  await button(page, 'Layouts').click()
  await exercise('Layout name', true)
  await button(page, 'Close layouts').click()
  await button(page, 'Ask across panes').click()
  await exercise('Ask across panes', true)
  await button(page, 'Close pane review').click()
  await button(page, 'Return to workspace').click()
  await page.setViewportSize({ width: 1180, height: 790 })
  await button(page, 'Operations').click()
  await exercise('Ask Codex in Operations')
  await button(page, 'New task').click()
  await exercise('Owner', true)
  await button(page, 'Build with Codex').click()
  await exercise('Describe your workspace', true)
  assert.deepEqual(sends, [])
  assert.deepEqual(errors, [])
})
