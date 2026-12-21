import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

async function setup(t) {
  const app = await chatProject(t, ({ ari }) => {
    ari.chat.push({ id: 'reply', role: 'agent', text: 'Ready for review.', at: 1 })
  })
  if (!app) return
  const { page, button, actions, errors } = app
  t.after(() => {
    assert.deepEqual(errors, [])
    assert.deepEqual(actions, [])
  })
  await page.locator('.team-map').waitFor()
  const workspace = async () => {
    await page.keyboard.press('ControlOrMeta+,')
    await button('Workspace').click()
  }
  const prefs = () => page.evaluate(() => JSON.parse(localStorage.getItem('relay:prefs')))
  const mode = (name) => page.locator('html[data-ui-mode=' + name + ']').waitFor()
  return { ...app, workspace, prefs, mode }
}

const opacity = (item) => item.evaluate((el) => Number(getComputedStyle(el).opacity))

test('Simple reveals secondary controls on hover or focus and Full returns to a docked draft', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, workspace, prefs, mode } = app
  const grip = button('Move Ari')
  const port = button('Connect from Ari')
  const avatar = page.locator('.sidebar .agent-main canvas').first()
  await mode('full')
  assert.equal(await opacity(grip), 1)
  assert.ok(await avatar.isVisible())

  await workspace()
  assert.equal(await button('Full').getAttribute('aria-pressed'), 'true')
  await button('Fjord').click()
  const before = await prefs()
  await button('Simple').press('Space')
  await mode('simple')
  await page.getByText(/Choose Full here to switch back/).waitFor()
  assert.deepEqual(await prefs(), { ...before, uiMode: 'simple' })
  await button('Close settings').click()
  await page.mouse.move(1, 1)
  assert.ok(await avatar.isHidden())
  assert.ok(await page.locator('.map-card-account[data-warning=true]').isVisible())
  assert.equal(await page.locator('.map-card-id:visible').count(), 2)
  assert.equal(await opacity(grip), 0)
  assert.equal(await opacity(port), 0)
  await button('Focus Ari').hover()
  assert.equal(await opacity(grip), 1)
  await page.mouse.move(1, 1)
  await grip.focus()
  await page.keyboard.press('Tab')
  assert.ok(await port.evaluate((el) => el === document.activeElement))
  assert.equal(await opacity(port), 1)
  await page.keyboard.press('Enter')
  assert.equal(await opacity(button('Connect to Scout Park')), 1)
  await page.keyboard.press('Escape')
  await button('Open Ari conversation').click()
  const quote = page.getByTitle('Quote reply')
  await page.mouse.move(1, 1)
  assert.equal(await opacity(quote), 0)
  await quote.press('Shift+Tab')
  await page.keyboard.press('Tab')
  assert.ok(await quote.evaluate((el) => el === document.activeElement))
  assert.equal(await opacity(quote), 1)
  await page.keyboard.press('Enter')
  const input = page.getByRole('textbox', { name: 'Message Ari', exact: true })
  const draft = await input.elementHandle()
  await workspace()
  await button('Full').click()
  await mode('full')
  await button('Close settings').click()
  assert.ok(await input.evaluate((el, original) => el === original && el === document.activeElement, draft))
  assert.match(await input.inputValue(), /Ready for review/)
  assert.ok(await avatar.isVisible())
  assert.ok((await opacity(quote)) > 0)
  assert.equal((await prefs()).palette, 'Fjord')
})

test('Simple keeps touch tools visible and syncs across tabs with a safe Full fallback', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, workspace, mode, prefs } = app
  const session = await page.context().newCDPSession(page)
  await session.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
  await page.setViewportSize({ width: 320, height: 700 })
  await page.locator('.sidebar').waitFor({ state: 'hidden' })
  const [peer] = await Promise.all([
    page.waitForEvent('popup'),
    page.evaluate(() => void window.open('about:blank')),
  ])
  await page.bringToFront()
  const change = (uiMode) =>
    peer.evaluate(
      (uiMode) =>
        localStorage.setItem('relay:prefs', JSON.stringify({ uiMode, theme: 'dark', density: 'compact' })),
      uiMode,
    )
  await change('simple')
  await mode('simple')
  assert.equal(await opacity(button('Move Ari')), 1)
  assert.equal(await opacity(button('Connect from Ari')), 1)
  await button('Open Ari conversation').click()
  assert.ok((await opacity(page.getByTitle('Quote reply'))) > 0)
  await workspace()
  const group = page.getByRole('region', { name: 'Interface mode' })
  assert.ok(await group.getByText(/stay visible on touchscreens/).isVisible())
  assert.equal(await group.locator('.mode-preview:visible').count(), 2)
  assert.ok(await group.evaluate((el) => el.scrollWidth <= el.clientWidth))
  assert.equal(await button('Simple').getAttribute('aria-pressed'), 'true')
  await change('unknown')
  await mode('full')
  assert.equal(await button('Full').getAttribute('aria-pressed'), 'true')
  assert.equal((await prefs()).uiMode, 'unknown')
  await button('Simple').click()
  assert.equal((await prefs()).theme, 'dark')
  assert.equal((await prefs()).density, 'compact')
  await button('Reset workspace preferences').click()
  await mode('full')
  assert.equal((await prefs()).uiMode, 'full')
  await peer.close()
})
