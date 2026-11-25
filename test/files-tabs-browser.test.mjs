import assert from 'node:assert/strict'
import test from 'node:test'
import { checkoutChanged } from '../server/files/scope.mjs'
import { chatProject } from './helpers/chat-project.mjs'

async function fixture(t) {
  const app = await chatProject(t, ({ scout }) => {
    scout.cwd = '/fixture/isolated'
    scout.branch = 'docs'
  })
  if (!app) return
  const { page, scout, errors, actions, button } = app
  const paths = [
    'forms.ts',
    'Plan.md',
    'src/index.ts',
    'test/index.ts',
    ...Array.from({ length: 8 }, (_, i) => 'task-' + i + '.ts'),
  ]
  const reads = []
  const content = new Map([['Plan.md', '# Review notes\n\nCheck the field labels.\n']])
  const root = { key: 'a' }
  const checkout = (worker) => (worker ? 'b' : root.key).repeat(43)
  await page.route('**/api/action', async (route) => {
    const { type, worker, checkoutId, path } = route.request().postDataJSON()
    if (!['listFiles', 'readFile'].includes(type)) return route.fallback()
    if (worker !== '' && worker !== scout.id) errors.push(worker)
    const files = paths.map((path) => ({ path }))
    if (type === 'listFiles')
      return route.fulfill({
        json: {
          result: {
            files,
            total: paths.length,
            truncated: false,
            branch: worker ? scout.branch : 'main',
            checkoutId: checkout(worker),
          },
        },
      })
    reads.push(path)
    if (checkoutId !== checkout(worker)) errors.push('stale checkout')
    if (root.expired) return route.fulfill({ status: 400, json: { error: checkoutChanged } })
    if (content.get(path) === null) return route.fulfill({ status: 404, json: { error: 'File unavailable' } })
    const text =
      content.get(path) ?? Array.from({ length: 180 }, (_, i) => '// ' + path + ' line ' + (i + 1)).join('\n')
    return route.fulfill({
      json: { result: { path, text, size: text.length, checkoutId, truncated: false, binary: false } },
    })
  })
  t.after(() => {
    assert.deepEqual(actions, [])
    assert.deepEqual(errors, [])
  })
  await page.locator('.team-map').waitFor()
  await page.keyboard.press('Control+Shift+e')
  const files = page.locator('.files-view')
  await files.waitFor()
  const pick = async (name) => {
    const filter = files.getByRole('textbox', { name: 'Filter files' })
    await filter.fill(name)
    await files.locator('.files-item').and(button(name)).click()
    await files.getByRole('region', { name: 'Source code' }).waitFor()
  }
  const tab = (name) => button('Switch to ' + name)
  const tabs = files.getByRole('group', { name: 'Open files' })
  const find = files.getByLabel('Find in file', { exact: true })
  const menu = files.getByRole('menu', { name: 'File tabs' })
  const trigger = button('File tabs')
  const item = (name) => menu.getByRole('menuitem', { name, exact: true })
  return { ...app, files, paths, content, reads, pick, tab, tabs, find, menu, trigger, item, root }
}

test('open file tabs keep selection, search, scroll and Markdown only for matching previews', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { files, button, pick, tab, tabs, find, reads, content } = app
  await pick('forms.ts')
  assert.equal(await tabs.count(), 0)
  await button('Line 3').click()
  await button('Line 5').click({ modifiers: ['Shift'] })
  await find.fill('forms.ts line')
  const code = files.locator('.files-code')
  await code.evaluate((el) => (el.scrollTop = 1100))
  await button('Line 60').waitFor()
  await pick('Plan.md')
  await button('Markdown').click()
  await files.getByRole('heading', { name: 'Review notes' }).waitFor()
  assert.equal(await tabs.locator('[data-file-tab]').count(), 2)
  await tab('Plan.md').press('ArrowLeft')
  assert.ok(await tab('forms.ts').evaluate((el) => document.activeElement === el))
  assert.deepEqual(reads, ['forms.ts', 'Plan.md'])
  await tab('forms.ts').press('Enter')
  await find.waitFor()
  assert.equal(await find.inputValue(), 'forms.ts line')
  assert.equal(await files.getByLabel('Start line').inputValue(), '3')
  assert.equal(await files.getByLabel('End line').inputValue(), '5')
  await button('Line 60').waitFor()
  assert.equal(await code.evaluate((el) => el.scrollTop), 1100)
  await tab('Plan.md').click()
  await files.getByRole('heading', { name: 'Review notes' }).waitFor()
  content.set('forms.ts', 'The file was replaced')
  await tab('forms.ts').click()
  await files.getByText(/file changed since you opened this tab/).waitFor()
  assert.equal(await find.inputValue(), '')
  assert.equal(await files.getByLabel('Start line').count(), 0)
  assert.deepEqual(reads, ['forms.ts', 'Plan.md', 'forms.ts', 'Plan.md', 'forms.ts'])
  await tab('forms.ts').press('Delete')
  await files.getByRole('region', { name: 'Source code' }).waitFor({ state: 'hidden' })
  assert.equal(reads.length, 5)
  await tab('Plan.md').press('Enter')
  await files.getByRole('heading', { name: 'Review notes' }).waitFor()
  assert.equal(await tabs.count(), 0)
})

test('tabs preserve opening order, evict by use and reset on a checkout switch', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { files, paths, pick, tab, tabs, reads, button, scout, publish } = app
  const names = () => tabs.locator('[data-file-tab]').allTextContents()
  for (const path of paths.slice(0, 8)) await pick(path)
  assert.deepEqual(await names(), paths.slice(0, 8))
  await tab('forms.ts').click()
  await files.getByRole('region', { name: 'Source code' }).waitFor()
  await publish()
  await pick(paths[8])
  assert.deepEqual(await names(), ['forms.ts', ...paths.slice(2, 9)])
  assert.equal(reads.length, 10)
  await button('Close tab test/index.ts').click()
  assert.equal(await tab('src/index.ts').textContent(), 'index.ts')
  assert.equal(reads.length, 10)
  await files.getByLabel('Checkout', { exact: true }).selectOption(scout.id)
  await tabs.waitFor({ state: 'hidden' })
  await pick('forms.ts')
  assert.equal(reads.length, 11)
  assert.equal(await tabs.count(), 0)
  await pick('task-7.ts')
  assert.deepEqual(await names(), ['forms.ts', 'task-7.ts'])
})

test('docked and phone tabs keep the active or keyboard-focused file in view without reading on focus or close', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { files, page, paths, pick, tab, tabs, reads, button, content } = app
  for (const path of paths.slice(0, 8)) await pick(path)
  const visible = (name) =>
    tab(name).evaluate((el) => {
      const strip = el.closest('.file-tabs').getBoundingClientRect()
      const item = el.parentElement.getBoundingClientRect()
      return item.left >= strip.left - 1 && item.right <= strip.right + 1
    })
  await button('Dock files').click()
  await button('Back to files').waitFor()
  assert.ok(await visible(paths[7]))
  await tab(paths[7]).press('Home')
  assert.ok(await visible(paths[0]))
  await tab(paths[0]).press('ArrowLeft')
  assert.ok(await visible(paths[7]))
  assert.equal(reads.length, 8)
  await button('Undock files').click()
  await page.setViewportSize({ width: 320, height: 568 })
  await button('Back to files').waitFor()
  assert.ok(await visible(paths[7]))
  await button('Back to files').click()
  content.set(paths[7], 'The text changed')
  await tab(paths[7]).click()
  await files.getByText(/file changed since you opened this tab/).waitFor()
  assert.equal(reads.length, 9)
  await tab(paths[7]).press('Delete')
  assert.ok(await visible(paths[6]))
  assert.equal(await tabs.locator('[data-file-tab]:focus').getAttribute('data-file-tab'), paths[6])
  assert.equal(reads.length, 9)
  assert.ok(await files.evaluate((el) => el.scrollWidth <= el.clientWidth))
})

test('reopen the last tab only on explicit activation, preserving a checked range and draft excerpts', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { files, button, pick, page, find, reads, menu, trigger, item } = app
  await pick('forms.ts')
  await button('Line 7').click()
  await button('Line 3').click({ modifiers: ['Shift'] })
  await button('Add excerpt').click()
  await button('Review excerpts').waitFor()
  await find.fill('forms.ts line')
  const code = files.locator('.files-code')
  await code.evaluate((el) => (el.scrollTop = 1100))
  await button('Line 60').waitFor()
  await trigger.press('ArrowUp')
  await page.keyboard.press('Enter')
  await menu.waitFor({ state: 'hidden' })
  assert.equal(await code.count(), 0)
  assert.ok(await button('Review excerpts').isVisible())
  const reopen = item('Reopen forms.ts · Lines 3–7')
  await trigger.press('Enter')
  await reopen.waitFor()
  assert.ok(await reopen.evaluate((el) => document.activeElement === el))
  await page.keyboard.press('Escape')
  assert.ok(await trigger.evaluate((el) => document.activeElement === el))
  // Closing, focusing and inspecting a menu must not cause a read.
  assert.deepEqual(reads, ['forms.ts', 'forms.ts'])
  await trigger.focus()
  await page.keyboard.down('Enter')
  await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  assert.ok(await reopen.isVisible())
  await page.keyboard.press('Enter')
  await button('Line 60').waitFor()
  assert.equal(await find.inputValue(), 'forms.ts line')
  assert.equal(await code.evaluate((el) => el.scrollTop), 1100)
  assert.equal(await files.getByLabel('Start line').inputValue(), '3')
  assert.equal(await files.getByLabel('End line').inputValue(), '7')
  assert.ok(await button('Add excerpt').isDisabled())
  assert.deepEqual(reads, ['forms.ts', 'forms.ts', 'forms.ts'])
  await button('Review excerpts').click()
  await files.getByText('forms.ts#L3-L7', { exact: true }).waitFor()
  assert.equal(await trigger.count(), 0)
  await button('Continue browsing').click()
  await trigger.click()
  assert.equal(await reopen.count(), 0)
  await page.keyboard.press('Tab')
  await menu.waitFor({ state: 'hidden' })
  assert.ok(await button('Refresh files').evaluate((el) => document.activeElement === el))
})

test('the tab menu reaches hidden paths and keeps the last three deliberate closures in a phone or dock', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, files, paths, pick, tab, button, menu, trigger, item, reads } = app
  await pick('forms.ts')
  await pick('Plan.md')
  await button('Markdown').click()
  await files.getByRole('heading', { name: 'Review notes' }).waitFor()
  for (const path of paths.slice(2, 9)) await pick(path)
  await button('Dock files').click()
  await button('Back to files').waitFor()
  await page.getByRole('separator', { name: 'Resize files' }).press('Home')
  await button('Open Ari conversation').click()
  const draft = page.getByRole('textbox', { name: 'Message Ari', exact: true })
  await draft.fill('Review the change after I verify this line.')
  await trigger.click()
  await draft.focus()
  await menu.waitFor({ state: 'hidden' })
  await trigger.click()
  assert.ok(await files.locator('.files-head').evaluate((el) => el.scrollWidth <= el.clientWidth))
  assert.equal(await menu.getByText('Recently closed').count(), 0)
  assert.equal(await tab('forms.ts').count(), 0)
  assert.equal(reads.length, 9)
  await item('Switch to src/index.ts').click()
  await files.locator('.files-name').filter({ hasText: 'src/index.ts' }).waitFor()
  assert.equal(await draft.inputValue(), 'Review the change after I verify this line.')
  await button('Line 4').click()
  await tab(paths[4]).press('Delete')
  await tab(paths[5]).press('Delete')
  await tab('src/index.ts').press('Delete')
  await tab('Plan.md').press('Delete')
  assert.equal(reads.length, 10)
  await button('Undock files').click()
  await page.setViewportSize({ width: 320, height: 568 })
  await trigger.click()
  const recent = menu.getByRole('menuitem', { name: /^Reopen / })
  assert.deepEqual(await recent.evaluateAll((rows) => rows.map((row) => row.getAttribute('aria-label'))), [
    'Reopen Plan.md',
    'Reopen src/index.ts · Line 4',
    'Reopen task-1.ts',
  ])
  assert.ok(await files.evaluate((el) => el.scrollWidth <= el.clientWidth))
  assert.ok(await menu.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await item('Reopen Plan.md').click()
  await files.getByRole('heading', { name: 'Review notes' }).waitFor()
  await trigger.click()
  await item('Reopen src/index.ts · Line 4').click()
  await files.getByLabel('Start line').waitFor()
  assert.equal(await files.getByLabel('Start line').inputValue(), '4')
  assert.deepEqual(reads.slice(9), ['src/index.ts', 'Plan.md', 'src/index.ts'])
  await button('Close project files').click()
  await page.keyboard.press('Control+Shift+e')
  await files.getByRole('textbox', { name: 'Filter files' }).waitFor()
  assert.equal(await trigger.count(), 0)
  assert.equal(reads.length, 12)
})

test('missing, interrupted and changed reopens never display cached source or apply stale line numbers', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, files, pick, tab, button, trigger, item, content, find } = app
  content.set('forms.ts', 'Old body\nSecond line')
  await pick('forms.ts')
  await button('Line 2').click()
  await find.fill('Old body')
  await pick('Plan.md')
  await tab('forms.ts').press('Delete')
  const reopen = item('Reopen forms.ts · Line 2')
  content.set('forms.ts', null)
  await trigger.click()
  await reopen.click()
  await files.getByText('File unavailable').waitFor()
  assert.equal(await files.getByText('Old body').count(), 0)
  const gate = Promise.withResolvers()
  await page.route('**/api/action', async (route) => {
    const { type, path } = route.request().postDataJSON()
    if (type !== 'readFile' || path !== 'forms.ts') return route.fallback()
    await gate.promise
    await route.fallback()
  })
  content.set('forms.ts', 'New body\nSecond line')
  await trigger.click()
  const started = page.waitForRequest((r) => r.postDataJSON()?.path === 'forms.ts')
  await reopen.click()
  await started
  await files.getByText('Reading file…').waitFor()
  await tab('Plan.md').click()
  await files.locator('.files-code').waitFor()
  const response = page.waitForResponse((r) => r.request().postDataJSON()?.path === 'forms.ts')
  gate.resolve()
  await (await response).finished()
  await trigger.click()
  assert.ok(await reopen.isVisible())
  assert.equal(await files.locator('.files-name').textContent(), 'Plan.md')
  await reopen.click()
  await files.getByText(/file changed since you opened this tab/).waitFor()
  assert.match(await files.locator('.files-code').innerText(), /New body/)
  assert.equal(await find.inputValue(), '')
  assert.equal(await files.getByLabel('Start line').count(), 0)
  const stored = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, history.state]))
  assert.doesNotMatch(stored, /Old body|New body|Second line/)
})

test('closed tabs never cross a checkout switch or replacement during refresh or reopen', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { files, pick, button, trigger, item, root, scout, reads, p, publish, page } = app
  async function closeFile() {
    await pick('forms.ts')
    await trigger.click()
    await item('Close current tab').click()
  }
  await closeFile()
  const checkout = files.getByLabel('Checkout', { exact: true })
  const filter = files.getByRole('textbox', { name: 'Filter files' })
  await checkout.selectOption(scout.id)
  await filter.waitFor()
  assert.equal(await trigger.count(), 0)
  await checkout.selectOption('')
  await filter.waitFor()
  assert.equal(await trigger.count(), 0)
  await closeFile()
  await button('Refresh files').click()
  await filter.waitFor()
  assert.equal(await trigger.count(), 1)
  root.key = 'c'
  await button('Refresh files').click()
  await filter.waitFor()
  assert.equal(await trigger.count(), 0)
  await closeFile()
  root.expired = true
  await trigger.click()
  await item('Reopen forms.ts').click()
  await files.getByText(checkoutChanged).waitFor()
  root.expired = false
  await button('Refresh file list').click()
  await filter.waitFor()
  assert.equal(await trigger.count(), 0)
  assert.deepEqual(reads, Array(4).fill('forms.ts'))
  await closeFile()
  await button('Dock files').click()
  await trigger.click()
  await item('Reopen forms.ts').waitFor()
  p.cwd = '/fixture/replaced'
  await publish()
  await files.waitFor({ state: 'detached' })
  await page.keyboard.press('Control+Shift+e')
  await filter.waitFor()
  assert.equal(await trigger.count(), 0)
  assert.deepEqual(reads, Array(5).fill('forms.ts'))
})

for (const [width, height] of [
  [320, 568],
  [1280, 720],
]) {
  test('file tab shortcuts keep a stable return point for search on a ' + width + 'px screen', async (t) => {
    const app = await fixture(t)
    if (!app) return
    const { page, files, trigger, menu, pick, button, reads } = app
    await pick('forms.ts')
    await page.setViewportSize({ width, height })
    if (width >= 1120) await button('Dock files').click()
    for (const [shortcut, label, cancel] of [
      ['k', 'Search workspace', true],
      ['f', 'Find in file'],
      ['g', 'Line or range', true],
      ['Shift+f', 'Search file contents'],
    ]) {
      await trigger.press('ArrowDown')
      await menu.getByRole('menuitem').first().waitFor()
      await page.keyboard.press('ControlOrMeta+' + shortcut)
      await menu.waitFor({ state: 'hidden' })
      await page.getByLabel(label, { exact: true }).and(page.locator(':focus')).waitFor()
      if (cancel) {
        await page.keyboard.press('Escape')
        await trigger.and(page.locator(':focus')).waitFor()
      }
    }
    assert.ok(await files.isVisible())
    assert.deepEqual(reads, ['forms.ts'])
  })
}
