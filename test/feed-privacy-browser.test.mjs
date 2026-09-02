import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

function fixture() {
  const at = Date.now() - 3600_000
  const worker = 'private-id'
  const p = {
    id: 'private-project',
    name: 'private-project-name',
    branch: 'main',
    cwd: '/private-folder',
    workers: [{ id: worker, name: 'private-agent', role: 'Engineer', skin: 2, chat: [] }],
    issues: [{ id: 'private-issue', worker, kind: 'question', title: 'private-question?', at }],
    tasks: [],
    notes: [],
    brief: { goals: '', constraints: '', conventions: '' },
    messages: [
      {
        id: 'private-message',
        kind: 'handoff',
        at,
        receivedAt: at,
        state: 'received',
        to: worker,
        text: 'private-content',
      },
    ],
    events: ['command', 'file', 'private-kind', 'message', 'task', 'constructor'].map((kind, i) => ({
      kind,
      id: 'private-event-' + i,
      text: i === 0 ? 'Running command' : 'private-event-text-' + i,
      at: i === 5 ? 'private-invalid-time' : at,
      worker,
      ref: i === 3 ? 'private-message' : 'private-ref-' + i,
      detail: 'private-path-' + i,
    })),
  }
  return { projects: [p], online: false }
}
test('sidebar privacy keeps raw activity out of the DOM and leaves detail views accessible', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for sidebar privacy')
  }
  t.after(() => browser.close())
  const output = await workspaceBundle({ fonts: true, production: true })
  const snapshot = fixture()
  const [project] = snapshot.projects
  const errors = []
  const context = await browser.newContext({ offline: true, viewport: { width: 1440, height: 850 } })
  context.setDefaultTimeout(5000)
  context.on('weberror', (event) => errors.push(event.error().message))
  const page = await context.newPage()
  await context.route('**/*', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/')
      return route.fulfill({ contentType: 'text/html', body: '<!DOCTYPE html><div id="root"></div>' })
    if (path === '/relay.svg') return route.fulfill({ status: 204 })
    if (path === '/api/state') return route.fulfill({ json: snapshot })
    if (path === '/api/action' && route.request().postDataJSON().type === 'history')
      return route.fulfill({ json: { result: [] } })
    errors.push(path)
    return route.abort()
  })
  const feed = page.locator('.feed')
  const button = (name) => page.getByRole('button', { name, exact: true })
  const show = button('Show activity sidebar details')
  const hide = button('Hide activity sidebar details')
  const row = feed.locator('.event-row')
  async function mount(tab = page) {
    await tab.goto('https://relay.invalid/')
    await tab.evaluate((data) => {
      window.EventSource = class {
        set onmessage(fn) {
          window.publish = (value) => fn({ data: JSON.stringify(value) })
          window.publish(data)
        }
        close() {}
      }
    }, snapshot)
    await tab.addStyleTag({ content: output('.css') })
    await tab.addScriptTag({ content: output('.js') })
    await tab.locator('header h1').waitFor()
  }
  async function checkSummary() {
    await show.waitFor()
    assert.doesNotMatch(await feed.evaluate((el) => el.outerHTML), /private-|NaN|Invalid Date/)
    assert.doesNotMatch(await feed.ariaSnapshot(), /private-/)
    assert.equal(await feed.locator('code').count(), 0)
    assert.equal(await row.count(), project.events.length)
    assert.equal(await row.locator('time').count(), project.events.length - 1)
    assert.equal(await row.first().locator('time').innerText(), '1h')
    assert.ok(await row.first().locator('time').getAttribute('title'))
    assert.equal(await feed.evaluate((el) => el.scrollWidth <= el.clientWidth), true)
  }
  await mount()
  await hide.waitFor()
  assert.match(await feed.innerText(), /private-agent/)
  assert.match(await feed.innerText(), /private-question/)
  assert.equal(await row.first().locator('code').getAttribute('title'), 'private-path-0')
  await hide.press('Space')
  await checkSummary()
  assert.deepEqual(await row.locator('div').allTextContents(), [
    'Command started',
    'File change event',
    'Project activity',
    'Handoff received',
    'Task update',
    'Project activity',
  ])
  await page.keyboard.press('Tab')
  assert.equal(await button('Expand activity').evaluate((el) => el === document.activeElement), true)
  project.events.unshift({
    kind: 'warning',
    text: 'private-live',
    detail: 'private-error',
    id: 'private-fresh',
    at: Date.now() - 3600_000,
  })
  await page.evaluate((value) => window.publish(value), snapshot)
  await feed.getByText('Warning', { exact: true }).waitFor()
  await checkSummary()
  await row.first().press('Enter')
  await page.getByRole('dialog').getByText('private-live').waitFor()
  await page.keyboard.press('Escape')
  await feed.locator('.attention-card').click()
  await page.getByRole('dialog').getByText('private-question?', { exact: true }).first().waitFor()
  await page.keyboard.press('Escape')
  await button('Expand activity').press('Enter')
  await page.locator('.records .event-row').getByText('private-path-0').waitFor()

  await page.setViewportSize({ width: 390, height: 790 })
  await mount()
  await button('Toggle activity').press('Enter')
  await checkSummary()
  await show.press('Enter')
  await hide.waitFor()
  assert.match(await feed.innerText(), /private-live/)
  await page.keyboard.press('Escape')
  await button('Toggle activity').press('Enter')
  await hide.waitFor()

  // A remote mask should apply immediately. A held key or another tab's
  // reveal must not unexpectedly re-expose this tab's activity.
  const other = await context.newPage()
  await mount(other)
  const otherHide = other.getByRole('button', { name: 'Hide activity sidebar details' })
  const otherShow = other.getByRole('button', { name: 'Show activity sidebar details' })
  await hide.focus()
  await page.keyboard.down('Space')
  await otherHide.click()
  await show.waitFor()
  await page.keyboard.up('Space')
  await checkSummary()
  await otherShow.click()
  await otherHide.waitFor()
  await feed.getByText(/until reload/).waitFor()
  await page.keyboard.press('Escape')
  await button('Toggle activity').press('Enter')
  await checkSummary()
  await show.click()
  await hide.waitFor()
  await hide.focus()
  await page.keyboard.down('Enter')
  await otherShow.waitFor()
  await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  await checkSummary()
  await show.click()
  await other
    .locator('.feed')
    .getByText(/until reload/)
    .waitFor()
  await otherShow.waitFor()
  assert.doesNotMatch(await other.locator('.feed').innerText(), /private-/)
  await mount(other)
  await otherHide.waitFor()

  await page.setViewportSize({ width: 320, height: 568 })
  await feed.waitFor({ state: 'hidden' })
  await page.keyboard.press('ControlOrMeta+Shift+y')
  await hide.waitFor()
  await page.evaluate(() => {
    const save = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key === 'relay:feed:hidden') throw new Error('no storage')
      save.call(this, key, value)
    }
  })
  await hide.click()
  await checkSummary()
  await feed.getByText(/could not be saved/).waitFor()

  // Reset the tabs between stale activation and storage failure cases.
  const card = feed.locator('.attention-card')
  async function resetTabs(masked) {
    await other.evaluate((masked) => {
      if (masked) localStorage.setItem('relay:feed:hidden', 'on')
      else localStorage.removeItem('relay:feed:hidden')
    }, masked)
    await mount()
    await mount(other)
  }
  await page.setViewportSize({ width: 1440, height: 850 })
  await t.test(
    'successful command bursts leave peer activity, failures and partial events visible',
    async () => {
      await resetTabs(false)
      await hide.waitFor()
      const next = structuredClone(snapshot)
      const p = next.projects[0]
      const now = Date.now()
      const pair = (n, worker = p.workers[0].id) =>
        ['Command finished', 'Running command'].map((text, i) => ({
          kind: 'command',
          id: 'event-' + n + i,
          ref: 'cmd-' + n,
          worker,
          at: now - 2 * n - i,
          text,
          detail: '/opt/homebrew/bin/bash -lc "rg private-' + n + ' src"' + (i ? '' : '\nprivate-output'),
        }))
      const [failed, start] = pair(15)
      failed.text = 'Command failed'
      p.events = [
        ...Array.from({ length: 14 }, (_, n) => pair(n)).flat(),
        { ...p.events[4], text: 'Waiting for a reply from Design' },
        failed,
        start,
        ...pair(16),
        ...pair(17, 'other'),
        pair(18)[1],
      ]
      await page.evaluate((value) => window.publish(value), next)
      await feed.getByText('14 commands finished').waitFor()
      assert.equal(await row.count(), 7)
      await feed.getByText('Waiting for a reply from Design').waitFor()
      await feed.getByText('Command failed', { exact: true }).waitFor()
      assert.equal(await row.first().locator('code').innerText(), 'rg private-0 src')
      assert.equal(await row.first().locator('code').getAttribute('title'), p.events[0].detail)
      await hide.click()
      await show.waitFor()
      assert.doesNotMatch(await feed.evaluate((el) => el.outerHTML), /private-|Design/)
      await show.click()
      await button('Expand activity').click()
      await page
        .locator('.records .event-row')
        .getByText(/private-13 src/)
        .first()
        .waitFor()
    },
  )

  await t.test('a held decision key cannot reveal details after another tab masks them', async () => {
    await resetTabs(false)
    await hide.waitFor()
    await card.focus()
    await page.keyboard.down('Space')
    await otherHide.click()
    await checkSummary()
    await page.keyboard.up('Space')
    assert.equal(await page.getByRole('dialog').count(), 0)
  })

  await t.test('a held masked decision cannot open a replacement issue', async () => {
    await resetTabs(true)
    await checkSummary()
    await card.focus()
    await page.keyboard.down('Space')
    const next = structuredClone(snapshot)
    Object.assign(next.projects[0].issues[0], {
      id: 'private-next',
      title: 'private-replacement',
      at: Date.now(),
    })
    await page.evaluate((value) => window.publish(value), next)
    await card.getByText('now', { exact: true }).waitFor()
    await page.keyboard.up('Space')
    assert.equal(await page.getByRole('dialog').count(), 0)
    await card.press('Enter')
    await page.getByRole('dialog').getByText('private-replacement', { exact: true }).first().waitFor()
  })

  await t.test('a temporary reveal cannot override a newer mask from another tab', async () => {
    await resetTabs(true)
    await checkSummary()
    await page.evaluate(() => {
      window.addEventListener('storage', (e) => {
        if (e.key === 'relay:feed:hidden' && e.newValue === 'on') window.peerMasked = true
      })
      const remove = Storage.prototype.removeItem
      Storage.prototype.removeItem = function (key) {
        if (key === 'relay:feed:hidden') {
          Storage.prototype.removeItem = remove
          throw new DOMException('Unavailable', 'SecurityError')
        }
        remove.call(this, key)
      }
    })
    await show.click()
    await otherShow.click()
    await otherHide.click()
    await page.waitForFunction(() => window.peerMasked)
    assert.doesNotMatch(await feed.innerText(), /private-/)
    await checkSummary()
  })
  assert.deepEqual(errors, [])
})
