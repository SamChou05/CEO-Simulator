import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { button, poll } from './helpers/loopback-host.mjs'
import { relayServer } from './helpers/relay-server.mjs'

test('App panes keep separate plans and views, edit saved records and resume drafts after restart', async (t) => {
  const relay = relayServer('pane-app', { built: true })
  const url = await relay.start()
  let browser, page
  const failures = []
  t.after(async () => {
    await relay.cleanup(browser)
    assert.deepEqual(failures, [])
  })
  async function launch() {
    browser = await chromium.launchPersistentContext(join(relay.home, 'profile'), {
      viewport: { width: 840, height: 560 },
      env: relay.env,
    })
    browser.setDefaultTimeout(6000)
    browser.on('weberror', (error) => failures.push(error.error().message))
    await browser.route('**/*', (route) => {
      const target = new URL(route.request().url())
      if (target.origin === url && !target.pathname.includes('assist')) return route.continue()
      failures.push(target.pathname)
      return route.abort()
    })
    page = browser.pages()[0]
    await page.goto(url + '/#personal')
  }
  const pane = (index) => page.getByRole('region', { name: 'Pane ' + index, exact: true })
  const picker = (index) => pane(index).getByLabel('Today plan', { exact: true })
  const view = (index) => pane(index).getByLabel('Plan view', { exact: true })
  const record = () => page.getByRole('dialog', { name: 'Record details' })
  const workspace = () => page.locator('dialog.linked-workspace[open]')
  const notes = () => record().getByRole('textbox', { name: 'Notes', exact: true })
  async function app(index) {
    await button(pane(index), 'Open tab').click()
    await button(pane(index), 'App').click()
    await pane(index).getByRole('tab', { name: 'App', selected: true }).waitFor()
  }
  async function create(index, client) {
    await button(pane(index), 'Import plan here').click()
    await page.getByLabel('Choose plan files').setInputFiles({
      name: 'Friday.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        'kind,title,body,owner,status,date\n' +
          'task,Confirm loading,' +
          client +
          ' loading dock,' +
          client +
          ',Waiting,2027-02-02\n' +
          'update,' +
          client +
          ' notice,Prepare message,Lee,Draft,2027-02-03',
      ),
    })
    await page.getByText('Import preview', { exact: true }).waitFor()
    await page.getByRole('textbox', { name: 'Workspace name' }).fill('Delivery plan')
    await button(page, 'Create workspace').click()
    await button(pane(index), 'Open ' + client + ' notice').waitFor()
    return picker(index).inputValue()
  }
  await launch()
  await button(page, 'Open panes').click()
  await app(1)
  const cedar = await create(1, 'Cedar')
  await view(1).selectOption({ label: 'Tasks' })
  await button(pane(1), 'Split right').click()
  await app(2)
  assert.equal(await picker(2).inputValue(), '')
  assert.equal(await pane(2).getByText(/Cedar/).count(), 0)
  const maple = await create(2, 'Maple')
  assert.notEqual(maple, cedar)
  await view(2).selectOption({ label: 'Timeline' })
  await poll(async () => (await picker(1).locator('option').count()) === 3, 'new plan in both selectors')
  assert.notEqual(
    await pane(1).locator('.app-pane h3').first().innerText(),
    await pane(2).locator('.app-pane h3').first().innerText(),
  )
  assert.doesNotMatch(await pane(1).innerText(), /Maple|Cedar notice/)
  assert.doesNotMatch(await pane(2).innerText(), /Cedar/)
  for (const index of [1, 2]) {
    assert.ok(
      await pane(index)
        .locator('.app-pane')
        .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    )
  }
  await button(page, 'Ask across panes').click()
  const review = page.getByRole('dialog', { name: 'Ask across panes' })
  await review.getByLabel('All panes', { exact: true }).check()
  await review.getByText('Preview data for Codex').click()
  const preview = JSON.parse(await review.locator('details pre').innerText())
  assert.deepEqual(
    preview.panes.map((source) => source.kind),
    ['app', 'app'],
  )
  assert.doesNotMatch(JSON.stringify(preview), /Cedar|Maple|Delivery plan|Friday|Confirm loading/)
  const include = review.getByLabel('Include visible records from Pane 1')
  await include.check()
  const scoped = JSON.parse(await review.locator('details pre').innerText())
  assert.match(scoped.panes[0].text, /Confirm loading.*Cedar/)
  assert.doesNotMatch(JSON.stringify(scoped), /Maple|Friday|loading dock|Cedar notice/)
  await review.getByLabel('All panes', { exact: true }).uncheck()
  await review.getByLabel('All panes', { exact: true }).check()
  assert.equal(await include.isChecked(), false)
  await include.check()
  let sent
  await page.route('**/api/desks/pane-assist', async (route) => {
    sent = route.request().postDataJSON()
    const { tab, revision } = sent.panes[0]
    await route.fulfill({
      json: {
        result: {
          answer: 'Loading is pending.',
          citations: [{ tab, revision, quote: 'Confirm loading' }],
          edits: [],
          commands: [],
        },
      },
    })
  })
  await review.getByRole('textbox').fill('What needs confirmation?')
  await button(review, 'Ask Relay').click()
  await review.locator('.pr-citations button').click()
  await review.waitFor({ state: 'hidden' })
  assert.equal(sent.panes[0].text, scoped.panes[0].text)
  assert.doesNotMatch(JSON.stringify(sent), /Maple|Friday|loading dock|Cedar notice/)
  await poll(
    () => button(pane(1), 'Open Confirm loading').evaluate((el) => el === document.activeElement),
    'focus exact cited task',
  )
  await button(page, 'Resume review').click()
  await button(review, 'Close pane review').click()
  await review.waitFor({ state: 'detached' })

  await button(pane(1), 'Open Confirm loading').press('Enter')
  assert.equal(await notes().inputValue(), 'Cedar loading dock')
  await notes().fill('Cedar unfinished draft')
  await record().getByText('Draft on this device').waitFor()
  await button(record(), 'Close record').click()
  await page.keyboard.press('Escape')
  await workspace().waitFor({ state: 'detached' })
  await pane(1)
    .getByText(/Unfinished/)
    .waitFor()
  await button(pane(2), 'Open Confirm loading').click()
  assert.equal(await notes().inputValue(), 'Maple loading dock')
  await record().getByRole('textbox', { name: 'Title', exact: true }).fill('Call Maple dispatch')
  await button(record(), 'Save changes').click()
  await record().waitFor({ state: 'detached' })
  await page.keyboard.press('Escape')
  await button(pane(2), 'Open Call Maple dispatch').waitFor()
  await browser.close()
  await relay.stop()
  assert.equal(await relay.start(), url)
  await launch()
  await pane(1)
    .getByText(/Unfinished/)
    .waitFor()
  await button(pane(2), 'Open Call Maple dispatch').waitFor()
  assert.equal(await picker(1).inputValue(), cedar)
  assert.equal(await picker(2).inputValue(), maple)
  assert.equal(await view(1).inputValue(), 'Tasks')
  assert.equal(await view(2).inputValue(), 'Timeline')
  await button(pane(1), 'Open Confirm loading').click()
  await record()
    .getByRole('button', { name: /Resume draft/ })
    .click()
  assert.equal(await notes().inputValue(), 'Cedar unfinished draft')
  await button(record(), 'Close record').click()
  await page.keyboard.press('Escape')
  await picker(1).selectOption('')
  await page.reload()
  assert.equal(await picker(1).inputValue(), '')
  await button(pane(2), 'Open Call Maple dispatch').waitFor()
  assert.equal(await pane(1).getByText(/Cedar/).count(), 0)

  await button(page, 'Switch workspace · Today').click()
  await button(page.locator('.pane-space'), 'Operations').click()
  await button(page, 'Switch workspace · Operations').waitFor()
  await app(1)
  await button(pane(1), 'Open Today').waitFor()
  assert.equal(await picker(1).count(), 0)
  assert.doesNotMatch(await pane(1).innerText(), /Cedar|Maple|Delivery plan/)
})
