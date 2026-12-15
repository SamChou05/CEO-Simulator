import { workspaceLink } from './helpers/workspace-nav.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { chatProject } from './helpers/chat-project.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

function fixture() {
  const other = makeProject('Library', '/library', 'main')
  const p = makeProject('Studio', '/studio', 'main')
  const workers = ['Kai', 'Kai', 'Alex', 'Former'].map((name, skin) => ({
    id: 'worker-' + String(skin + 1).repeat(6),
    name,
    skin,
    role: 'Engineer',
    chat: [],
    archived: skin === 3,
  }))
  const [namesake, from, to, archived] = workers.map((w) => w.id)
  const now = Date.now() - 5000
  function receipt(id, text, age = 0) {
    const at = now - age * 1000
    return { id, text, from, to, kind: 'message', state: 'acted', at, receivedAt: at + 1, actedAt: at + 2 }
  }
  p.workers = workers
  p.messages = [
    { ...receipt('manual', 'Personal reminder'), from: undefined, createdByUser: true },
    { ...receipt('archived', 'Former colleague'), to: archived },
    {
      id: 'dismissed',
      kind: 'message',
      text: 'Withdrawn reminder',
      from,
      to,
      at: now,
      state: 'sent',
      dismissed: true,
    },
    { ...receipt('other', 'Different connection'), from: namesake },
    { ...receipt('scoped', 'Studio release review'), task: 'draft' },
    ...Array.from({ length: 125 }, (_, i) => receipt('update-' + i, 'Delivery update ' + i, i + 1)),
    receipt('deep', 'Confirm the release window', 200),
  ]
  // Start in a different project with matching local IDs.
  other.workers = workers
  other.messages = [{ ...receipt('deep', 'Library release review'), task: 'draft' }]
  for (const project of [other, p]) {
    const at = now - 300000
    project.tasks = [
      { id: 'draft', worker: from, title: 'Prepare release', status: 'completed', at, deps: [] },
    ]
    project.missions = [{ id: 'release', goal: 'Ship release', at, steps: [{ id: 'plan', task: 'draft' }] }]
  }
  return { projects: [other, p], online: true, signedIn: true, models: [] }
}

test('Map focuses a deep receipt and clears only the mission filter that excludes it', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, viewport: { width: 1366, height: 840 } })
  page.setDefaultTimeout(5000)
  const output = await workspaceBundle({ production: true })
  const snapshot = fixture()
  const calls = [],
    errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (r) => {
    const req = r.request(),
      path = new URL(req.url()).pathname
    if (path === '/')
      return r.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    if (path.startsWith('/api/')) calls.push(path === '/api/action' ? req.postDataJSON().type : path)
    if (path === '/api/state') return r.fulfill({ json: snapshot })
    return r.fulfill({ status: 204 })
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate((initial) => {
    localStorage.setItem('relay:project', initial.projects[0].id)
    localStorage.setItem('relay:view', 'list')
    localStorage.setItem('relay:prefs', JSON.stringify({ start: 'last' }))
    window.EventSource = class {
      set onmessage(fn) {
        window.publish = (value) => fn({ data: JSON.stringify(value) })
        window.publish(initial)
      }
      close() {}
    }
  }, snapshot)
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })

  const filter = (name) => page.getByRole('group', { name: 'Missions in ' + name }).getByRole('combobox')
  const messages = await workspaceLink(page, 'Messages')
  await filter('Library').selectOption('release')
  await page.locator('.project-name').filter({ hasText: 'Studio' }).click()
  await filter('Studio').selectOption('release')
  await page.locator('.project-name').filter({ hasText: 'Library' }).click()
  await messages.click()
  const dialog = page.getByRole('dialog')
  const show = dialog.getByRole('button', { name: /^Show on Map/ })
  const sequence = dialog.getByRole('button', { name: /^View in sequence/ })
  async function open(text) {
    await page.locator('button.record').filter({ hasText: text }).click()
    await dialog.getByText(text, { exact: true }).waitFor()
  }
  for (const text of ['Personal reminder', 'Former colleague', 'Withdrawn reminder']) {
    await open(text)
    assert.equal(await show.count(), 0, text)
    assert.equal(await sequence.count(), 0, text)
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
  }
  const target = 'Confirm the release window'
  await open(target)
  assert.deepEqual(calls, [])
  await dialog.getByRole('button', { name: 'View in sequence · All missions', exact: true }).waitFor()
  await dialog.getByRole('button', { name: 'Show on Map · All missions', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  const map = page.getByRole('region', { name: 'Team map' })
  await map.getByRole('button', { name: 'Messages', exact: true, pressed: true }).waitFor()
  assert.equal(await filter('Studio').inputValue(), '')
  const selected = map.locator('.team-map-link[aria-pressed=true]')
  assert.match(await selected.getAttribute('aria-label'), /222222/)
  const row = map.locator('.mi-row:focus').filter({ hasText: target })
  await row.waitFor()
  assert.ok((await map.locator('.mi-row').count()) < 100)
  await page.keyboard.press('Enter')
  await dialog.getByText(target, { exact: true }).waitFor()

  // Keeping the pair filter here would hide a later message from the namesake.
  await sequence.click()
  const current = map.locator('.sequence-row[aria-current=step]')
  await current.getByText(target, { exact: true }).waitFor()
  const slider = map.getByRole('slider', { name: 'Message number' })
  assert.equal(await slider.getAttribute('max'), '128')
  assert.equal(await slider.inputValue(), '1')
  await map.getByRole('button', { name: 'Play messages' }).waitFor()
  await map.getByRole('button', { name: 'Close replay' }).click()

  // Library has the same receipt and mission IDs. Its scoped link must retain its filter.
  await messages.click()
  const scoped = 'Library release review'
  await open(scoped)
  await dialog.getByRole('button', { name: 'Show on Map', exact: true }).click()
  await map.locator('.mi-row:focus').filter({ hasText: scoped }).waitFor()
  assert.equal(await filter('Library').inputValue(), 'release')

  await page.keyboard.press('Enter')
  await sequence.click()
  await current.getByText(scoped, { exact: true }).waitFor()
  assert.equal(await slider.getAttribute('max'), '1')
  assert.equal(await filter('Library').inputValue(), 'release')
  await map.getByRole('button', { name: 'Open receipt for step 1' }).click()
  await show.click()
  await map.locator('.mi-row:focus').filter({ hasText: scoped }).waitFor()
  // A replacement between Space down and up must not redirect the jump.
  await page.keyboard.press('Enter')
  await dialog.getByText(scoped, { exact: true }).waitFor()
  await show.focus()
  await page.keyboard.down('Space')
  const replacement = snapshot.projects[0].messages[0]
  Object.assign(replacement, { from: 'worker-111111', text: 'Updated Library review', at: Date.now() })
  await page.evaluate((state) => window.publish(state), snapshot)
  await dialog.getByText(replacement.text, { exact: true }).waitFor()
  await page.keyboard.up('Space')
  assert.ok(await dialog.isVisible())
  assert.equal(await show.evaluate((el) => el === document.activeElement), false)
  assert.deepEqual(calls, [])
  assert.deepEqual(errors, [])
})

test('jumping to a recent receipt in a long sequence keeps its exact step visible and keyboard-ready on a phone', async (t) => {
  const app = await chatProject(t, ({ p, ari, scout, first }) => {
    const now = Date.now()
    p.messages = Array.from({ length: 500 }, (_, i) => ({
      id: 'receipt-' + i,
      from: i % 2 ? ari.id : scout.id,
      to: i % 2 ? scout.id : first.id,
      kind: 'message',
      state: 'received',
      text: i === 4 ? 'Check the navigation' : 'Delivery note ' + i,
      at: now - i * 1000,
    }))
  })
  if (!app) return
  const { page, actions, errors, p, publish, button } = app
  const route = page.getByRole('button', { name: 'View in sequence', exact: true })
  await (await workspaceLink(page, 'Messages')).click()
  await page.locator('.record').filter({ hasText: 'Check the navigation' }).click()
  await route.focus()
  await page.keyboard.down('Space')
  p.messages[4].at += 40
  await publish()
  await page.waitForFunction(() => document.activeElement?.textContent !== 'View in sequence')
  await page.keyboard.up('Space')
  assert.ok(await route.isVisible())
  await page.setViewportSize({ width: 320, height: 630 })
  await route.press('Enter')
  const map = page.getByRole('region', { name: 'Team map' })
  const current = map.locator('.sequence-row[aria-current=step]:focus')
  await current.getByText('Check the navigation').waitFor()
  const slider = map.getByRole('slider', { name: 'Message number' })
  assert.equal(await slider.inputValue(), '496')
  assert.equal(await button('Follow latest message').getAttribute('aria-pressed'), 'false')
  await page.waitForFunction(() => {
    const active = document.querySelector('.sequence-row:focus')
    if (!active) return false
    const viewport = active.closest('section').getBoundingClientRect()
    const box = active.getBoundingClientRect()
    return box.top >= viewport.top + 55 && box.bottom <= viewport.bottom + 1
  })
  await page.keyboard.press('ArrowUp')
  assert.match(await current.innerText(), /Delivery note 5/)
  await page.keyboard.press('ArrowDown')
  await button('Open receipt for step 496').click()
  await route.click()
  await current.getByText('Check the navigation').waitFor()
  p.messages[4].from = p.workers[0].id
  await publish()
  await map.getByText(/exchange is no longer available/).waitFor()
  assert.equal(await current.count(), 0)
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})
