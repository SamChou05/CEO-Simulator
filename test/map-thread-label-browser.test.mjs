import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

test('Map and the active conversation agree on same-named agents across accounts and roster updates', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const p = makeProject('Garden', '/fixture', 'main')
  const accounts = ['default', 'work'].map((id) => ({
    id,
    name: id === 'work' ? 'Studio' : 'Personal',
    online: true,
    signedIn: true,
    provider: 'codex',
    models: [],
  }))
  p.workers = ['agent-111111', 'agent-222222', 'helper'].map((id, skin) => ({
    id,
    name: skin === 2 ? 'Ivy' : 'Morgan',
    role: 'Engineer',
    skin,
    accountId: skin === 1 ? 'work' : 'default',
    chat: [{ role: 'agent', id: 'same', text: 'Reply for ' + id, at: 1 }],
  }))
  const [personal, studio, solo] = p.workers
  const state = { projects: [p], online: true, signedIn: true, accounts }
  const output = await workspaceBundle({ production: true, fonts: true })
  const page = await browser.newPage({ offline: true, viewport: { width: 1360, height: 820 } })
  page.setDefaultTimeout(4000)
  const actions = [],
    errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/')
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    if (path === '/api/state') return route.fulfill({ json: state })
    if (path === '/api/action') {
      actions.push(route.request().postDataJSON())
      return route.fulfill({ json: { result: 'created' } })
    }
    return route.fulfill({ status: 204 })
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate((s) => {
    localStorage.setItem('relay:view', 'map')
    window.EventSource = class {
      set onmessage(fn) {
        window.publish = (data) => fn({ data: JSON.stringify(data) })
        window.publish(s)
      }
      close() {}
    }
  }, state)
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })

  const map = page.getByRole('region', { name: 'Team map' })
  const dialog = page.getByRole('dialog')
  const check = async (label, w, account) => {
    await dialog.getByText('Reply for ' + w.id, { exact: true }).waitFor()
    const heading = dialog.getByRole('heading', { name: label, exact: true })
    await heading.waitFor()
    assert.equal(await dialog.getAttribute('aria-label'), 'Thread with ' + label)
    assert.ok(
      await heading.evaluate((el) =>
        [el, ...el.querySelectorAll('span,bdi')].every((node) => node.scrollWidth <= node.clientWidth + 1),
      ),
    )
    assert.equal(await dialog.locator('.rd-checkout-account bdi').innerText(), account)
    const input = dialog.getByRole('textbox', { name: 'Message ' + label, exact: true })
    await input.waitFor()
    return input
  }
  const open = async (label, w, account) => {
    await map.getByRole('button', { name: 'Open ' + label + ' conversation', exact: true }).press('Enter')
    return check(label, w, account)
  }
  const publish = () => page.evaluate((data) => window.publish(data), state)
  const composer = await open('Morgan · 222222', studio, 'Studio')
  const draft = 'Run a release check'
  await composer.fill(draft)
  p.workers.reverse()
  accounts.reverse()
  studio.chat.push({ role: 'agent', id: 'updated', text: 'New reply', at: 2 })
  await publish()
  await dialog.getByText('New reply', { exact: true }).waitFor()
  assert.equal(await (await check('Morgan · 222222', studio, 'Studio')).inputValue(), draft)
  assert.deepEqual(actions, [])
  const sent = page.waitForResponse((r) => r.url().endsWith('/api/action'))
  await composer.press('Enter')
  await sent
  assert.deepEqual(
    actions.map(({ type, project, worker, title }) => ({ type, project, worker, title })),
    [{ type: 'task', project: p.id, worker: studio.id, title: draft }],
  )
  await page.keyboard.press('Escape')
  // Visit the same worker from the sidebar, List, and Quick search.
  const verifyStudio = async () => {
    await check('Morgan · 222222', studio, 'Studio')
    await page.keyboard.press('Escape')
  }
  await page.locator('.agent-main').filter({ hasText: 'Morgan · 222222' }).click()
  await verifyStudio()
  await page.getByRole('button', { name: 'List', exact: true }).click()
  await page.getByPlaceholder('Search agents or waits').fill('222222')
  const row = page.locator('.thread-item .inline').filter({ hasText: 'Morgan · 222222' })
  await row.click()
  await verifyStudio()
  await page.keyboard.press('Control+k')
  const search = page.getByRole('dialog', { name: 'Quick search' })
  await search.getByRole('combobox').fill('morgan')
  await search.getByRole('option').filter({ hasText: 'Morgan · 222222' }).click()
  await verifyStudio()
  await page.getByRole('button', { name: 'Map', exact: true }).click()
  await page.setViewportSize({ width: 320, height: 680 })
  await open('Morgan · 111111', personal, 'Personal')
  // A refresh can lengthen the label or make a formerly shared name unique.
  personal.name = studio.name = 'Migration reviewer'
  await publish()
  await check('Migration reviewer · 111111', personal, 'Personal')
  personal.name = 'Morgan'
  await publish()
  await check('Morgan', personal, 'Personal')
  await page.keyboard.press('Escape')
  await open('Ivy', solo, 'Personal')
  await page.keyboard.press('Escape')

  // The archived literal still owns its name in history and on both live routes.
  studio.name = 'Morgan'
  const sender = 'You for Morgan · agent-111111'
  const route = sender + ' → Morgan · 222222'
  p.workers.push({ ...solo, id: 'former', name: 'Morgan · 111111', archived: true })
  p.messages = [
    {
      id: 'plan',
      from: personal.id,
      to: studio.id,
      kind: 'message',
      text: 'Check the build',
      state: 'received',
      at: 3,
      createdByUser: true,
    },
  ]
  await publish()
  await map.getByRole('button', { name: 'Messages', exact: true }).press('Enter')
  const edge = map.locator('.team-map-link')
  assert.ok((await edge.getAttribute('aria-label')).includes(route))
  await edge.press('Enter')
  assert.equal(await map.locator('.mi-list[data-detail] .mi-row strong').innerText(), route)
  await page.setViewportSize({ width: 1360, height: 820 })
  const press = (name) => page.getByRole('button', { name, exact: true }).press('Enter')
  await press('Office')
  await press('Connections')
  await press('All connections')
  const selector = dialog.getByRole('combobox', { name: 'Filter connections by agent' })
  assert.equal(
    await selector.locator('option', { hasText: 'Morgan · agent-111111' }).getAttribute('value'),
    personal.id,
  )
  await selector.selectOption(studio.id)
  p.workers.reverse()
  studio.chat.push({ id: 'after', role: 'agent', at: 4, text: 'Checked build' })
  await publish()
  await dialog.locator('.office-links-list strong').filter({ hasText: route }).waitFor()
  await press('Open Morgan · 222222’s thread')
  await check('Morgan · 222222', studio, 'Studio')
  await dialog.getByText('Checked build', { exact: true }).waitFor()
  const incoming = dialog.locator('.rd-chat-message').filter({ hasText: 'Check the build' })
  assert.deepEqual(await incoming.locator('.rd-name').allTextContents(), [sender, 'Morgan · 222222'])
  assert.equal(actions.length, 1)
  assert.deepEqual(errors, [])
})
