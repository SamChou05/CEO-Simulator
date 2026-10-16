import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

function project(id, binding) {
  const chat = [{ id: 'reply', role: 'agent', text: 'Private reply for ' + id, at: 100 }]
  return {
    id,
    name: 'Garden',
    branch: 'main',
    workers: [{ id: 'agent', name: 'Morgan', role: 'Reviewer', skin: 1, chat, ...binding }],
    issues: [],
    tasks: [],
    events: [],
    messages: [],
    notes: [],
    brief: { goals: '', constraints: '', conventions: '' },
  }
}

test('Quick search keeps mixed account labels and navigation bound to the current snapshot', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for Quick search')
  }
  t.after(() => browser.close())
  const output = await workspaceBundle({ fonts: true, production: true })
  const page = await browser.newPage({ offline: true, viewport: { width: 1200, height: 780 } })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (route) => {
    if (route.request().isNavigationRequest())
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    if (route.request().url() === 'https://relay.invalid/relay.svg') return route.fulfill({ status: 204 })
    errors.push(route.request().url())
    return route.abort()
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate(() => {
    sessionStorage.setItem(
      'relay:recent-threads:v1',
      JSON.stringify(['west', 'east'].map((project) => ({ project, worker: 'agent', demo: false }))),
    )
    window.EventSource = class {
      set onmessage(fn) {
        window.publish = (state) => fn({ data: JSON.stringify(state) })
      }
      close() {}
    }
  })
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  await page.waitForFunction(() => !!window.publish)

  const primary = { id: 'default', name: 'Personal', provider: 'codex', online: true, signedIn: true }
  const work = { ...primary, id: 'work', name: 'Studio' }
  const partner = { ...primary, id: 'partner', name: 'Lab', provider: 'claude' }
  const east = project('east')
  const west = project('west', { accountId: 'work' })
  const lab = project('lab', { accountId: 'partner', provider: 'claude' })
  const demo = { ...project('sample', { accountId: 'work' }), demo: true }
  const projects = [east, west, lab, demo]
  const accounts = [primary, work, partner]
  const publish = (ps = projects, list = accounts) =>
    page.evaluate((state) => window.publish(state), {
      online: true,
      signedIn: true,
      accounts: list,
      projects: ps,
    })
  const dialog = page.getByRole('dialog', { name: 'Quick search' })
  const options = dialog.getByRole('option')
  const selected = dialog.getByRole('option', { selected: true })
  const input = dialog.getByRole('combobox')
  const filter = (name) => dialog.getByRole('button', { name, exact: true }).click()
  const open = async () => {
    await page.keyboard.press('Control+k')
    await input.waitFor()
  }
  await publish()
  await page.locator('header h1').waitFor()
  await open()
  assert.match(await options.nth(2).innerText(), /west.*Codex · Studio.*Recent/s)
  assert.doesNotMatch(await dialog.innerText(), /Private reply/)
  await filter('Agents')
  assert.doesNotMatch(await options.filter({ hasText: 'Demo' }).innerText(), /Studio|Codex|Claude|Personal/)
  assert.match(await options.filter({ hasText: 'east' }).innerText(), /Codex · Personal/)
  assert.match(await input.getAttribute('placeholder'), /account/)
  await input.fill('claude lab reviewer')
  await selected.filter({ hasText: 'Claude · Lab' }).waitFor()
  assert.equal(await options.count(), 1)
  await input.fill('codex studio')
  await selected.filter({ hasText: 'west' }).waitFor()
  // A recycled nickname cannot switch the keyboard selection to another account.
  work.name = 'Office'
  primary.name = 'Studio'
  await publish()
  await dialog.getByText(/Choose a result again/).waitFor()
  await input.press('Enter')
  assert.equal(await selected.count(), 0)
  assert.match(await options.innerText(), /east/)
  await input.press('ArrowDown')
  await input.press('Enter')
  await page.getByText('Private reply for east', { exact: true }).waitFor()
  await page.keyboard.press('Escape')

  await page.setViewportSize({ width: 320, height: 680 })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  primary.name = work.name = 'Long shared nickname for the studio'
  await publish()
  await open()
  await filter('Recent threads')
  await input.fill('shared')
  await selected.filter({ hasText: '#1' }).waitFor()
  await input.press('ArrowDown')
  await selected.filter({ hasText: '#2' }).waitFor()
  // Observe the reordered snapshot itself, not the old matching label.
  west.workers[0].role = 'Release reviewer'
  await publish([...projects].reverse(), [...accounts].reverse())
  await selected.filter({ hasText: /west · Release reviewer.*#2/s }).waitFor()
  assert.ok(await dialog.getByRole('listbox').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  assert.ok(
    await selected
      .getByText('Codex · Long shared nickname for the studio #2', { exact: true })
      .evaluate(
        (el) =>
          el.parentElement.scrollHeight <= el.parentElement.clientHeight + 1 &&
          el.getBoundingClientRect().right <= innerWidth,
      ),
  )
  await input.press('Enter')
  await page.getByText('Private reply for west', { exact: true }).waitFor()
  await page.keyboard.press('Escape')

  // Dispatch input and keys within one browser task. Discrete updates can
  // commit between events while the deferred filter is still pending.
  const rapid = async (query, move = true) => {
    await open()
    await filter('Recent threads')
    return input.evaluate(
      async (el, { query, move }) => {
        const send = (key) =>
          el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, query)
        el.dispatchEvent(new InputEvent('input', { bubbles: true }))
        await Promise.resolve()
        if (move) send('ArrowDown')
        await Promise.resolve()
        const row = document.getElementById(el.getAttribute('aria-activedescendant')).innerText
        send('Enter')
        return row
      },
      { query, move },
    )
  }
  const opened = async (id) => {
    await page.getByRole('dialog', { name: 'Thread with Morgan' }).waitFor()
    assert.deepEqual(await page.getByText(/Private reply for/).allInnerTexts(), ['Private reply for ' + id])
    await page.keyboard.press('Escape')
  }
  // West is now first. Both still match, so the highlighted east must win.
  assert.match(await rapid('shared'), /east.*#1/s)
  await opened('east')
  // East is now first. The highlighted west is excluded by the new filter.
  assert.match(await rapid('east'), /west.*#2/s)
  await dialog.getByText(/Choose a result again/).waitFor()
  await input.press('Enter')
  assert.equal(await dialog.count(), 1)
  assert.equal(await selected.count(), 0)
  await input.press('ArrowDown')
  await input.press('Enter')
  await opened('east')
  // Without a subsequent choice, fast Enter still uses the new query.
  await rapid('west', false)
  await opened('west')

  // The same project and worker ID can outlive a binding. Do not attribute
  // missing, conflicting or ambiguous profiles to an online Default.
  primary.name = 'Personal'
  work.name = 'Studio'
  await publish()
  await open()
  await filter('Agents')
  await input.fill('west')
  await selected.filter({ hasText: 'Studio' }).waitFor()
  const worker = west.workers[0]
  worker.accountId = 'default'
  await publish()
  await dialog.getByText(/Choose a result again/).waitFor()
  assert.equal(await selected.count(), 0)
  // A key held through a binding recovery is not a new confirmation.
  await page.keyboard.down('Enter')
  worker.accountId = 'work'
  await publish()
  await selected.filter({ hasText: 'Studio' }).waitFor()
  await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  assert.equal(await dialog.count(), 1)
  for (const [fields, list] of [
    [{ accountId: 'missing' }, accounts],
    [{ accountId: null }, accounts],
    [{ accountId: 'partner' }, accounts],
    [{ accountId: 'work', threadAccountMismatch: true }, accounts],
    [{ accountId: 'work' }, [...accounts, { ...work, name: 'Shadow' }]],
    [{ accountId: 'default' }, [primary, primary]],
    [{ accountId: 'default' }, [work]],
  ]) {
    west.workers = [{ ...worker, ...fields }]
    await publish(projects, list)
    await options.filter({ hasText: /Account unavailable|Account mismatch|Ambiguous account/ }).waitFor()
    assert.doesNotMatch(await options.innerText(), /Personal|Studio|Shadow|Lab/)
    assert.equal(await selected.count(), 0)
  }
  west.workers = [worker]
  await publish(projects, [
    primary,
    { ...work, name: 'PERSONAL' },
    partner,
    { ...primary, id: 'literal', name: 'PERSONAL #2' },
  ])
  await options.filter({ hasText: 'PERSONAL #3' }).waitFor()
  await publish([east], [primary])
  await input.fill('Morgan')
  await options.filter({ hasText: 'Garden' }).waitFor()
  assert.doesNotMatch(await options.innerText(), /Codex|Personal|unavailable/)
  assert.deepEqual(errors, [])
})
