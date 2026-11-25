import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

test('closing one index.ts keeps keyboard focus when opening its sibling and rechecks the closed range', async (t) => {
  const app = await chatProject(t)
  if (!app) return
  const { page, button, actions, errors } = app
  const first = 'client/index.ts'
  const second = 'server/index.ts'
  const contents = new Map([
    [first, 'client one\nclient two'],
    [second, 'server one\nserver two'],
  ])
  const checkoutId = 'a'.repeat(43)
  const reads = []
  await page.route('**/api/action', (route) => {
    const { type, path } = route.request().postDataJSON()
    if (type === 'listFiles') {
      const files = [...contents.keys()].map((path) => ({ path }))
      return route.fulfill({
        json: { result: { files, total: 2, branch: 'main', truncated: false, checkoutId } },
      })
    }
    if (type !== 'readFile') return route.fallback()
    reads.push(path)
    const text = contents.get(path)
    return route.fulfill({
      json: { result: { path, text, size: text.length, binary: false, truncated: false, checkoutId } },
    })
  })
  await page.locator('.team-map').waitFor()
  await page.keyboard.press('Control+Shift+e')
  const files = page.locator('.files-view')
  for (const path of [first, second]) {
    await files.getByRole('textbox', { name: 'Filter files' }).fill(path)
    await files.locator('.files-item').and(button(path)).click()
    await files.locator('.files-name').filter({ hasText: path }).waitFor()
    await button('Line 2').click()
  }
  await button('Line 1').click({ modifiers: ['Shift'] })
  await button('Switch to ' + second).press('Delete')
  const sibling = button('Switch to ' + first)
  assert.ok(await sibling.evaluate((el) => document.activeElement === el))
  await page.keyboard.press('Enter')
  await files.getByLabel('Start line').waitFor()
  assert.equal(await files.getByLabel('Start line').inputValue(), '2')
  assert.ok(
    await files.evaluate((el) => el.contains(document.activeElement)),
    'focus stays in Files after the strip disappears',
  )

  contents.set(second, 'edited server')
  await button('File tabs').press('ArrowDown')
  await files.getByRole('menuitem', { name: 'Reopen ' + second + ' · Lines 1–2', exact: true }).press('Enter')
  await files.getByText(/file changed since you opened this tab/).waitFor()
  assert.equal(await files.locator('.files-name').textContent(), second)
  assert.match(await files.locator('.files-code').innerText(), /edited server/)
  assert.equal(await files.getByLabel('Start line').count(), 0)
  assert.deepEqual(reads, [first, second, first, second])
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})
