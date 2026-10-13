import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

test('sidebar profiles track the exact thread across account refreshes and narrow layouts', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const bundle = await workspaceBundle({ production: true, fonts: true })
  const page = await browser.newPage({
    offline: true,
    hasTouch: true,
    viewport: { width: 1330, height: 810 },
  })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (route) => {
    const url = route.request().url()
    if (url === 'https://relay.invalid/')
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    if (url === 'https://relay.invalid/relay.svg') return route.fulfill({ status: 204 })
    errors.push(url)
    return route.abort()
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate(() => {
    localStorage.setItem('relay:view', 'list')
    localStorage.setItem(
      'relay:prefs',
      JSON.stringify({
        density: 'compact',
        sidebarWidth: 200,
        projectViews: { east: { pins: ['agent-222222'] } },
      }),
    )
    localStorage.setItem('relay:draft:east:agent-222222', 'Private draft')
    window.EventSource = class {
      set onmessage(fn) {
        window.publish = (state) => fn({ data: JSON.stringify(state) })
      }
      set onerror(fn) {
        window.disconnect = fn
      }
      close() {}
    }
  })
  await page.addStyleTag({ content: bundle('.css') })
  await page.addScriptTag({ content: bundle('.js') })
  await page.waitForFunction(() => !!window.publish)
  const worker = (id, name, fields = {}) => ({
    id,
    name,
    role: 'Engineer',
    skin: 1,
    chat: [{ id: 'reply', at: 1, role: 'agent', text: 'Reply for ' + id }],
    ...fields,
  })
  const east = { ...makeProject('East', '/fixture/East', 'main'), id: 'east' }
  const west = { ...makeProject('West', '/fixture/West', 'main'), id: 'west' }
  const primary = {
    id: 'default',
    provider: 'codex',
    name: 'Studio',
    online: true,
    signedIn: true,
    models: [],
  }
  const work = { ...primary, id: 'work' }
  const second = { ...primary, id: 'second', provider: 'claude', name: 'Research' }
  const state = { projects: [east, west], accounts: [primary], online: true, signedIn: true }
  const publish = () => page.evaluate((s) => window.publish(s), state)
  const sidebar = page.locator('.sidebar')
  const project = (name) => sidebar.locator('.side-project').filter({ hasText: name })
  const agent = (name, id) => project(name).locator('.agent-main').filter({ hasText: id })
  const selected = agent('East', '222222')
  const label = selected.locator('small')
  const fits = async () =>
    assert.ok(
      await sidebar.locator('.agent-main[data-profile]').evaluateAll(
        (rows) =>
          rows.length > 0 &&
          rows.every((row) => {
            const small = row.querySelector('small')
            const menu = row.nextElementSibling.getBoundingClientRect()
            const profile = small.getBoundingClientRect()
            return (
              small.scrollWidth <= small.clientWidth + 1 &&
              small.scrollHeight <= small.clientHeight + 1 &&
              row.scrollWidth <= row.clientWidth + 1 &&
              row.getBoundingClientRect().right <= row.closest('.sidebar').getBoundingClientRect().right &&
              (profile.right <= menu.left + 1 || profile.top >= menu.bottom - 1)
            )
          }),
      ),
    )
  const name = 'Migration reviewer for the shared repository'
  const owner = worker('agent-222222', name, { lead: true, accountId: 'work' })
  east.workers = [worker('agent-111111', name)]
  west.workers = [worker(owner.id, 'Ivy')]
  await publish()
  await sidebar.locator('.agent-main').first().waitFor()
  assert.equal(await sidebar.locator('.agent-main small').count(), 0)
  east.workers.push(owner, worker('research', 'Analyst', { provider: 'claude', accountId: 'second' }))
  state.accounts.push(work, second)
  await publish()
  await selected.getByText('Codex · Studio #2', { exact: true }).waitFor()
  assert.equal(await sidebar.evaluate((el) => el.offsetWidth), 200)
  assert.equal(await agent('East', '111111').locator('small').innerText(), 'Codex · Studio #1')
  assert.equal(await agent('East', 'Analyst').locator('small').innerText(), 'Claude · Research')
  assert.match(await selected.getAttribute('title'), /222222.*Engineer.*Studio #2/)
  await selected.focus()
  await fits()
  assert.ok(
    await selected
      .locator('.tree-thread bdi')
      .evaluate(
        (el) => el.getBoundingClientRect().right <= el.parentElement.getBoundingClientRect().right + 1,
      ),
  )
  assert.ok(await selected.locator('.has-draft').isVisible())
  assert.equal(await sidebar.getByRole('button', { name: /222222.*Codex · Studio #2/ }).count(), 1)
  await page.keyboard.press('Tab')
  const menu = project('East').getByRole('button', {
    name: 'Options for agent ' + name + ' · 222222',
    exact: true,
  })
  assert.ok(await menu.evaluate((el) => el === document.activeElement))
  await menu.press('Enter')
  await page.getByRole('menuitem', { name: 'Unpin agent' }).waitFor()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Shift+Tab')
  state.accounts.reverse()
  east.workers.reverse()
  await publish()
  await project('East').locator('.agent-main').nth(1).getByText('Analyst').waitFor()
  assert.ok(await selected.evaluate((el) => document.activeElement === el))
  await page.keyboard.press('Enter')
  const thread = page.getByRole('dialog', { name: 'Thread with ' + name + ' · 222222', exact: true })
  await thread.getByText('Reply for ' + owner.id, { exact: true }).waitFor()
  assert.equal(await selected.getAttribute('aria-current'), 'true')
  assert.equal(await project('West').locator('[aria-current]').count(), 0)
  await page.keyboard.press('Escape')

  work.online = false
  await publish()
  await label.getByText('Codex · Studio #2 · Offline').waitFor()
  await page.evaluate(() => window.disconnect())
  await label.getByText('Codex · Studio #2 · Last known').waitFor()
  state.accounts = [primary, second]
  await publish()
  await label.getByText('Codex · Account unavailable').waitFor()
  assert.doesNotMatch(await selected.innerText(), /Studio/)
  state.accounts.push(work)
  state.accounts.push({ ...work, name: 'Unrelated' })
  await publish()
  await label.getByText('Codex · Ambiguous account').waitFor()
  state.accounts.pop()
  work.online = true
  primary.name = work.name = 'DesignEngineeringAndOperationsDepartment'
  await publish()
  await label.getByText(/Department #2/).waitFor()
  await fits()
  await page.setViewportSize({ width: 320, height: 568 })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  await page.getByTitle('Show sidebar', { exact: true }).click()
  await label.waitFor()
  await fits()
  await selected.press('Enter')
  await thread.waitFor()
  await page.keyboard.press('Escape')
  const demo = { ...east, id: 'demo', name: 'Sandbox', demo: true }
  state.projects = [demo]
  await publish()
  await page.getByTitle('Show sidebar', { exact: true }).click()
  await project('Sandbox').locator('.agent-main').first().waitFor()
  assert.equal(await sidebar.locator('.agent-main small').count(), 0)
  assert.deepEqual(errors, [])
})
