// Real app, synthetic projects and path listings. No agent, shell or file reads.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

async function setup(t) {
  const app = await chatProject(t, ({ ari }) => {
    ari.cwd = '/fixture/ari'
  })
  if (!app) return
  const { page, button, actions, errors, p } = app
  const tool = page.getByRole('dialog', { name: 'Project tools' })
  const strip = page.getByRole('region', { name: 'Workspace shortcuts' })
  const filter = page.getByRole('textbox', { name: 'Find shortcuts' })
  const edit = () => button('Edit shortcuts').click()
  const save = async (title) => {
    await page.keyboard.press('ControlOrMeta+,')
    await button('Workspace').click()
    await page.getByLabel('Layout name', { exact: true }).fill(title)
    await button('Save layout').click()
    await button('Restore layout ' + title).waitFor()
    await button('Close settings').click()
  }
  const prefs = () =>
    page.evaluate((id) => JSON.parse(localStorage.getItem('relay:prefs')).projectViews[id], p.id)
  const listings = []
  await page.route('**/api/action', (route) => {
    const request = route.request().postDataJSON()
    if (request.type !== 'listFiles') return route.fallback()
    listings.push([request.project, request.worker])
    return route.fulfill({
      json: {
        result: {
          checkoutId: 'a'.repeat(43),
          branch: 'main',
          files: [{ path: 'index.ts' }],
          total: 1,
          truncated: false,
        },
      },
    })
  })
  const fits = async () =>
    assert.deepEqual(
      await page.evaluate(() =>
        Array.from(document.querySelectorAll('.tool-launcher, .ws-row, .ws-editor, .ws-choices, main'))
          .filter((node) => node.scrollWidth > node.clientWidth + 1)
          .map((node) => node.className || node.nodeName),
      ),
      [],
    )
  t.after(() => {
    assert.deepEqual(actions, [])
    assert.deepEqual(errors, [])
  })
  return { ...app, tool, strip, edit, filter, save, prefs, listings, fits }
}

test('pin, filter and reorder without running anything, then launch a saved layout and Files over a draft', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, p, button, tool, strip, edit, filter, save, prefs, listings, fits } = app
  await button('Project tools').waitFor()
  assert.equal(await strip.count(), 0)
  await save('Garden board')
  await button('Project tools').press('Enter')
  await button('Pin Usage to toolbar').click()
  await edit()
  assert.ok(await filter.evaluate((el) => el === document.activeElement))
  await filter.fill('terminal')
  await filter.press('Enter')
  await filter.press('ArrowDown')
  await filter.press('ControlOrMeta+Shift+e')
  assert.ok(await tool.isVisible())
  assert.equal((await prefs()).shortcuts, undefined)
  await filter.press('Tab')
  await page.keyboard.press('Enter')
  await button('Move Terminal up').waitFor()
  await filter.fill('git')
  await button('Pin Changes shortcut').click()
  await button('Pin Files shortcut').click()
  await filter.fill('board')
  await button('Pin Garden board layout shortcut').click()
  await button('Move Files up').press('Enter')
  await button('Move Files up').press('Space')
  await page.getByText('Remove a shortcut to add another.').waitFor()
  const saved = await prefs()
  assert.equal(saved.tool, 'usage')
  assert.deepEqual(saved.shortcuts.slice(0, 3), ['files', 'terminal', 'git'])
  assert.match(saved.shortcuts[3], /^layout:/)
  assert.equal(saved.shortcuts.length, 4)
  await filter.press('Escape')
  assert.ok(await tool.isVisible())
  assert.ok(await button('Edit shortcuts').evaluate((el) => el === document.activeElement))
  await page.keyboard.press('Escape')
  await tool.waitFor({ state: 'hidden' })
  assert.deepEqual(await strip.getByRole('button').allInnerTexts(), [
    'Files',
    'Terminal',
    'Changes',
    'Garden board',
  ])
  await button('Terminal shortcut').focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Tab')
  assert.equal(await page.locator('.panel-terminal').count(), 0)
  assert.deepEqual(listings, [])
  await page.keyboard.press('ControlOrMeta+b')
  await button('Open Ari conversation').click()
  const input = page.getByRole('textbox', { name: 'Message Ari' })
  const draft = 'Keep the checkout and the draft'
  await input.fill(draft)
  const original = await input.elementHandle()
  await input.evaluate((el) => el.setSelectionRange(5, 17))
  await button('Garden board layout shortcut').click()
  await page.getByTitle('Hide sidebar', { exact: true }).waitFor()
  assert.ok(await input.evaluate((el, original) => el === original, original))
  assert.deepEqual(await input.evaluate((el) => [el.selectionStart, el.selectionEnd]), [5, 17])
  await fits()
  await button('Files shortcut').press('Enter')
  await button('index.ts').waitFor()
  assert.deepEqual(listings, [[p.id, 'a']])
  await button('Back').click()
  assert.ok(await input.evaluate((el, original) => el === original, original))
  assert.equal(await input.inputValue(), draft)
  assert.deepEqual(await prefs(), saved)
})

test('phone and short screens keep shortcuts in Project tools, scoped to its selected project', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, p, button, tool, strip, edit, listings, fits, prefs } = app
  const other = { ...p, id: 'other', name: p.name, cwd: '/other', workers: [] }
  await page.evaluate(
    (projects) => window.publish({ projects, online: true, signedIn: true, models: [] }),
    [p, other],
  )
  const selector = tool.getByLabel('Tools for project')
  await button('Project tools').click()
  await edit()
  await button('Pin Terminal shortcut').click()
  await button('Done').click()
  assert.equal(new Set(await selector.locator('option').allTextContents()).size, 2)
  await selector.selectOption(other.id)
  assert.equal(await button('Terminal shortcut').count(), 0)
  await edit()
  for (const name of ['Files', 'New message', 'Team templates', 'Workspace preferences'])
    await button('Pin ' + name + ' shortcut').click()
  for (const [width, height] of [
    [390, 844],
    [320, 568],
    [640, 360],
  ]) {
    await page.setViewportSize({ width, height })
    await fits()
    await button('Done').click()
    await fits()
    assert.equal(
      await tool.getByRole('region', { name: 'Workspace shortcuts' }).getByRole('button').count(),
      5,
    )
    await button('Close project tools').click()
    assert.equal(await strip.isVisible(), false)
    await button('Project tools').click()
    await button('Terminal shortcut').waitFor()
    await selector.selectOption(other.id)
    await edit()
  }
  await button('Done').click()
  assert.deepEqual(listings, [])
  await button('Files shortcut').click()
  await button('index.ts').waitFor()
  assert.deepEqual(listings, [[other.id, '']])
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 1320, height: 820 })
  await button('Files shortcut').waitFor()
  assert.equal(await button('Terminal shortcut').count(), 0)
  assert.deepEqual((await prefs()).shortcuts, ['terminal'])
})

test('stored shortcuts follow live layout IDs and key bindings while stale or corrupt references stay inert', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, p, strip, save, edit, listings } = app
  await save('Files')
  await button('Project tools').click()
  await edit()
  await button('Pin Files shortcut').click()
  await button('Pin Files layout shortcut').click()
  await button('Done').click()
  await button('Close project tools').click()
  const [peer] = await Promise.all([
    page.waitForEvent('popup'),
    page.evaluate(() => void window.open('about:blank')),
  ])
  const library = 'relay:workspace-layouts:v1'
  const update = (name, id) =>
    peer.evaluate(
      ({ key, name, id }) => {
        const [layout] = JSON.parse(localStorage.getItem(key))
        localStorage.setItem(key, JSON.stringify([{ ...layout, name, id: id ?? layout.id }]))
      },
      { key: library, name, id },
    )
  await update('Code review')
  await button('Code review layout shortcut').waitFor()
  // A different layout with the same name is a new target.
  await update('Code review', 'replacement')
  await button('Code review layout shortcut').waitFor({ state: 'detached' })
  await peer.evaluate((id) => {
    const prefs = JSON.parse(localStorage.getItem('relay:prefs'))
    const view = prefs.projectViews[id]
    prefs.keys.files = 'mod+shift+f'
    view.shortcuts = [null, {}, '__proto__', 'agent; run', 'tools', ...view.shortcuts, 'files']
    localStorage.setItem('relay:prefs', JSON.stringify(prefs))
  }, p.id)
  await page.getByTitle(/Files · .*F$/).waitFor()
  assert.deepEqual(await strip.getByRole('button').allInnerTexts(), ['Files'])
  await page.evaluate(
    (project) => window.publish({ projects: [project, { ...project, cwd: '/other' }], online: true }),
    p,
  )
  await strip.waitFor({ state: 'detached' })
  await app.publish()
  await button('Files shortcut').waitFor()
  await button('Project tools').click()
  await edit()
  await button('Remove Files shortcut').click()
  await button('Done').click()
  await button('Close project tools').click()
  assert.equal(await strip.count(), 0)
  assert.deepEqual(listings, [])
  await peer.close()
})

test('a shortcut in a thread’s tools cannot open Files for an archived checkout', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { ari, page, button, publish, edit, listings } = app
  await button('Open Ari conversation').click()
  await page.getByRole('textbox', { name: 'Message Ari' }).fill('Keep this on Ari')
  await page.keyboard.press('ControlOrMeta+Shift+p')
  await edit()
  await button('Pin Files shortcut').click()
  await button('Done').click()
  const card = page.locator('.team-map [aria-label="Open Ari conversation"]')
  await card.waitFor({ state: 'attached' })
  ari.archived = true
  await publish()
  await card.waitFor({ state: 'detached' })
  await button('Files shortcut').press('Enter')
  await page.getByText('Reopen Project tools to use an active checkout.').waitFor()
  assert.deepEqual(listings, [])
  assert.ok(await button('Close project tools').isVisible())
})

test('New message asks for review with the current thread as recipient and never submits the chat draft', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, scout, edit, listings } = app
  await button('Project tools').click()
  await edit()
  await button('Pin New message shortcut').click()
  await button('Done').click()
  await button('Close project tools').click()
  const open = button('Open Scout Park conversation')
  await open.click()
  const composer = page.getByRole('textbox', { name: 'Message Scout Park' })
  const draft = 'A private thought for later.'
  await composer.fill(draft)
  const original = await composer.elementHandle()
  await button('New message shortcut').press('Space')
  const dialog = page.getByRole('dialog', { name: 'New message', exact: true })
  const from = dialog.getByRole('combobox', { name: /^From/ })
  const to = dialog.getByRole('combobox', { name: /^To/ })
  assert.equal(await from.inputValue(), '')
  assert.equal(await to.inputValue(), scout.id)
  assert.equal(await dialog.getByRole('textbox').first().inputValue(), '')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  assert.ok(await composer.evaluate((el, old) => el === old, original))
  assert.equal(await composer.inputValue(), draft)
  assert.deepEqual(listings, [])
})
