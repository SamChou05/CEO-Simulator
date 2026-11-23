import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

const prefs = 'relay:prefs'
const layouts = 'relay:workspace-layouts:v1'

// Sample rendered colors, including the browser's color-mix tint. Use a
// separate contrast calculation so this also checks the theme's actual CSS.
async function verifyPreview(preview) {
  const [tint, primary, edge] = await preview.evaluate((node) => {
    const brush = document.createElement('canvas').getContext('2d')
    function luminance(color) {
      brush.fillStyle = color
      brush.fillRect(0, 0, 1, 1)
      const [r, g, b] = Array.from(brush.getImageData(0, 0, 1, 1).data, (n) => {
        const v = n / 255
        return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    function ratio(a, b) {
      const x = luminance(a),
        y = luminance(b)
      return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
    }
    const [active, solid] = [...node.children].map((el) => getComputedStyle(el))
    return [
      ratio(active.color, active.backgroundColor),
      ratio(solid.color, solid.backgroundColor),
      ratio(solid.backgroundColor, getComputedStyle(document.documentElement).backgroundColor),
    ]
  })
  assert.ok(tint >= 4.5 && primary >= 4.5 && edge >= 3, JSON.stringify({ tint, primary, edge }))
}

test('custom workspace accents stay readable across themes, switch with layouts and never change labels', async (t) => {
  const app = await chatProject(t)
  if (!app) return
  const { page, button, errors, actions, p } = app
  const get = (key) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), key)
  const sync = (key, data) =>
    page.evaluate(
      ([key, data]) => {
        const newValue = JSON.stringify(data)
        localStorage.setItem(key, newValue)
        window.dispatchEvent(new StorageEvent('storage', { key, newValue }))
      },
      [key, data],
    )
  const accent = () => page.evaluate(() => document.documentElement.style.getPropertyValue('--accent'))
  const settings = async () => {
    await page.keyboard.press('ControlOrMeta+,')
    await button('Workspace').click()
  }
  const save = async (name) => {
    await page.getByLabel('Layout name', { exact: true }).fill(name)
    await button('Save layout').click()
    await button('Restore layout ' + name).waitFor()
  }
  const custom = button('Custom accent')
  const field = page.getByLabel('Accent hex code')
  const well = page.getByLabel('Pick accent color')
  const preview = page.getByRole('group', { name: 'Accent preview' })
  const projectViews = { [p.id]: { color: 'Rose', label: 'My garden' } }
  const unsafe = 'url(https://invalid.example/never)'
  await page.locator('.team-map').waitFor()
  await sync(prefs, { color: 'Teal', customAccent: unsafe, projectViews })
  await settings()
  assert.equal(await accent(), '#087f75')
  await save('Standard')
  await custom.press('Enter')
  await field.fill('08BE89')
  assert.equal(await well.inputValue(), '#08be89')
  await field.fill(unsafe)
  assert.equal(await field.getAttribute('aria-invalid'), 'true')
  assert.equal((await get(prefs)).customAccent, '#08be89')
  await field.press('Escape')
  assert.equal(await field.inputValue(), '#08be89')
  await save('Green')
  for (const [theme, width] of [
    ['Dark', 320],
    ['Light', 390],
    ['Dark', 1366],
  ]) {
    await page.setViewportSize({ width, height: 760 })
    await button(theme).click()
    for (const hex of ['#ffffff', '#000000', '#ffff00', '#0000ff', '#22c97f']) {
      await well.fill(hex)
      assert.equal(await field.inputValue(), hex)
      await verifyPreview(preview)
    }
    assert.ok(await page.locator('.workspace-accent').evaluate((el) => el.scrollWidth <= el.clientWidth))
  }
  await button('System').click()
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.locator('html[data-theme=dark]').waitFor()
  const dark = await accent()
  await page.emulateMedia({ colorScheme: 'light' })
  await page.locator('html[data-theme=light]').waitFor()
  assert.notEqual(await accent(), dark)
  await button('Use Code review').click()
  assert.equal((await get(prefs)).customAccent, '#22c97f')
  await settings()
  const saved = await get(layouts)
  assert.equal(saved[0].prefs.customAccent, '#08be89')
  await sync(layouts, [
    { ...saved[0], id: 'invalid', name: 'Unsafe', prefs: { ...saved[0].prefs, customAccent: unsafe } },
    ...saved,
  ])
  assert.equal(await button('Restore layout Unsafe').count(), 0)
  await button('Restore layout Standard').click()
  assert.equal((await get(prefs)).customAccent, undefined)
  assert.equal(await accent(), '#087f75')
  await settings()
  await button('Restore layout Green').click()
  await settings()
  assert.equal(await field.inputValue(), '#08be89')
  await button('Blue').click()
  assert.equal(await accent(), '#3064d7')
  assert.equal((await get(prefs)).customAccent, undefined)
  await custom.click()
  await field.fill('#faceab')
  await button('Reset workspace preferences').click()
  assert.equal(await accent(), '#6755e7')
  assert.equal((await get(prefs)).customAccent, undefined)
  assert.deepEqual((await get(prefs)).projectViews, projectViews)
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})
