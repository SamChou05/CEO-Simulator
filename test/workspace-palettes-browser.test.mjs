import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

const prefs = 'relay:prefs'

async function setup(t) {
  const app = await chatProject(t)
  if (!app) return
  const { page, button } = app
  const settings = async () => {
    await page.keyboard.press('ControlOrMeta+,')
    await button('Workspace').click()
  }
  const get = (key) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), key)
  const sync = (key, data) =>
    page.evaluate(
      ([key, data]) => {
        localStorage.setItem(key, JSON.stringify(data))
        window.dispatchEvent(new StorageEvent('storage', { key }))
      },
      [key, data],
    )
  await page.locator('.team-map').waitFor()
  await settings()
  return { ...app, settings, get, sync }
}

// Sample the actual light-dark and color-mix results, including overrides.
async function checkColors(page, name) {
  const result = await page
    .locator('.palette-choices [aria-pressed=true] .palette-sample')
    .evaluate((sample) => {
      const css = (selector) => getComputedStyle(document.querySelector(selector))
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
      function contrast(one, two) {
        const a = luminance(one)
        const b = luminance(two)
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
      }
      const root = css('html')
      const surface = root.backgroundColor
      const selected = css('.accent-preview span')
      const primary = css('.accent-preview span + span')
      return {
        palette: document.documentElement.dataset.palette,
        surface,
        matches:
          getComputedStyle(sample).backgroundColor === surface &&
          getComputedStyle(sample).fill === root.color &&
          getComputedStyle(sample.querySelector('circle')).fill === selected.color &&
          getComputedStyle(sample.lastElementChild).fill === primary.backgroundColor,
        ratios: [
          contrast(root.color, surface),
          contrast(css('.pref-content p').color, surface),
          contrast(selected.color, selected.backgroundColor),
          contrast(primary.color, primary.backgroundColor),
        ],
        edge: contrast(primary.backgroundColor, surface),
        fits: sample.closest('section').scrollWidth <= sample.closest('section').clientWidth,
      }
    })
  assert.equal(result.palette, name)
  assert.ok(
    result.matches && result.fits && result.ratios.every((r) => r >= 4.5) && result.edge >= 3,
    JSON.stringify(result),
  )
  return result.surface
}

test('workspace swatches match both system themes, stay readable and preserve accent overrides', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, get, sync, errors, actions, p } = app
  const projectViews = { [p.id]: { color: 'Rose', label: 'My garden' } }
  await sync(prefs, { palette: '__proto__', projectViews, density: 'compact', motion: false })
  await button('Classic').and(page.locator('[aria-pressed=true]')).waitFor()
  await button('System').click()
  await button('Custom accent').click()
  const surfaces = new Set()
  for (const [colorScheme, width] of [
    ['light', 1320],
    ['dark', 320],
  ]) {
    await page.setViewportSize({ width, height: 760 })
    await page.emulateMedia({ colorScheme })
    await page.locator('html[data-theme=' + colorScheme + ']').waitFor()
    for (const name of ['Grove', 'Fjord', 'Clay']) {
      await button(name).press('Enter')
      surfaces.add(await checkColors(page, name))
    }
    await page.getByLabel('Accent hex code').fill(colorScheme === 'light' ? '#ffffff' : '#000000')
    await button('Grove').click()
    await checkColors(page, 'Grove')
    assert.equal((await get(prefs)).customAccent, colorScheme === 'light' ? '#ffffff' : '#000000')
    await button('Match preset').click()
  }
  assert.equal(surfaces.size, 6)
  await button('Blue').click()
  await button('Fjord').click()
  await button('Clay').click()
  assert.equal((await get(prefs)).color, 'Blue')
  await button('Match preset').click()
  assert.equal((await get(prefs)).color, 'Orange')
  await button('Reset colors').click()
  const saved = await get(prefs)
  assert.equal(saved.palette, 'Classic')
  assert.equal(saved.color, 'Violet')
  assert.equal(saved.customAccent, undefined)
  assert.equal(saved.accentOverride, undefined)
  assert.equal(saved.theme, 'system')
  assert.equal(saved.density, 'compact')
  assert.deepEqual(saved.projectViews, projectViews)
  // A preset click may precede delivery of a storage event from another tab.
  await page.evaluate((key) => {
    const remote = JSON.parse(localStorage.getItem(key))
    localStorage.setItem(key, JSON.stringify({ ...remote, color: 'Rose' }))
  }, prefs)
  await button('Fjord').click()
  assert.equal((await get(prefs)).color, 'Rose')
  await button('Reset workspace preferences').click()
  assert.equal((await get(prefs)).palette, 'Classic')
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('named layouts remember palette and accent choices while older layouts restore Classic', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, get, sync, settings, errors, actions } = app
  await button('Dark').click()
  await button('Grove').click()
  await button('Teal').click()
  await page.getByLabel('Layout name', { exact: true }).fill('Forest')
  await button('Save layout').click()
  const layouts = 'relay:workspace-layouts:v1'
  const [saved] = await get(layouts)
  assert.equal(saved.prefs.palette, 'Grove')
  assert.equal(saved.prefs.accentOverride, true)
  await button('Reset colors').click()
  await button('Light').click()
  const preview = page.locator('.layout-preview')
  assert.equal(await preview.getAttribute('data-palette'), 'Grove')
  assert.equal(await preview.evaluate((el) => getComputedStyle(el).colorScheme), 'dark')
  await button('Restore layout Forest').click()
  await page.locator('html[data-palette=Grove][data-theme=dark]').waitFor()
  await settings()
  await button('Clay').click()
  assert.equal((await get(prefs)).color, 'Teal')
  await button('Use Code review').click()
  assert.equal((await get(prefs)).palette, 'Clay')
  await settings()
  delete saved.prefs.palette
  delete saved.prefs.accentOverride
  await sync(layouts, [
    { ...saved, name: 'Legacy' },
    { ...saved, id: 'bad', name: 'Corrupt', prefs: { ...saved.prefs, palette: '__proto__' } },
    { ...saved, id: 'invalid', name: 'Invalid', prefs: { ...saved.prefs, accentOverride: 'true' } },
  ])
  await button('Restore layout Legacy').waitFor()
  assert.equal(await button('Restore layout Corrupt').count(), 0)
  assert.equal(await button('Restore layout Invalid').count(), 0)
  await button('Restore layout Legacy').click()
  await page.locator('html[data-palette=Classic]').waitFor()
  assert.equal((await get(prefs)).color, 'Teal')
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})
