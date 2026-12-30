// Disposable SQLite installation, real production browser and offline provider.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

test('personal workspace from Today survives a restart without a repository or a provider', async (t) => {
  const relay = relayServer('routines', { built: true })
  let browser
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1300, height: 850 } })
  page.setDefaultTimeout(9000)
  const errors = [],
    calls = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (r) => {
    if (r.url().endsWith('/api/desks/routine-assist')) calls.push(r.postDataJSON())
  })
  const click = (name) => page.getByRole('button', { name, exact: typeof name === 'string' }).click()
  const field = (name) => page.getByRole('textbox', { name, exact: true })
  await page.goto(url)
  await click('Personal workspaces')
  await click('Writing routine')
  await field('Describe your routine').waitFor()
  await click('Coding')
  await page.goto('about:blank')
  await page.goto(url + '/#personal')
  await field('Describe your routine').fill('Help me write an update')
  await click('Suggest a setup')
  await page.locator('.routine-start [role=alert]').waitFor()
  assert.equal(await field('Describe your routine').inputValue(), 'Help me write an update')
  await click(/^Client update/)
  await field('Workspace name').fill('Monday reviews')
  await field('Field 1').fill('Project nickname')
  await click('+ Add field')
  await field('Field 5').fill('Project nickname')
  assert.ok(await page.getByRole('button', { name: 'Create workspace', exact: true }).isDisabled())
  await field('Field 5').fill('Budget')
  await page.reload()
  await field('Field 5').waitFor()
  assert.equal(await field('Field 5').inputValue(), 'Budget')
  await click('Create workspace')
  await field('Budget').waitFor()
  assert.equal(new URL(page.url()).hash, '')
  assert.equal(await page.getByRole('button', { name: 'Workspace tools' }).count(), 0)
  await field('Budget').fill('Confidential figures')
  await field('Entry title').fill('Week one')
  await field('Output').fill('Ready for review.')
  await click('Today')
  await click('New routine')
  await click(/^Meeting follow-up/)
  await field('Workspace name').fill('Monday reviews')
  await click('Create workspace')
  await page
    .getByRole('alert')
    .filter({ hasText: /already in use/ })
    .waitFor()
  await field('Workspace name').fill('Team sync')
  await click('Create workspace')
  await field('Meeting and attendees').waitFor()
  assert.equal(await field('Output').inputValue(), '')
  await click('Monday reviews')
  assert.equal(await field('Budget').inputValue(), 'Confidential figures')
  await click('Save entry')
  await page.getByRole('button', { name: 'Open Week one' }).waitFor()
  await click('Clear for next')
  await relay.restart(page)
  await click('Open Week one')
  assert.equal(await field('Output').inputValue(), 'Ready for review.')
  assert.equal(await field('Budget').inputValue(), 'Confidential figures')
  const state = await relay.state()
  assert.deepEqual(
    state.customSpaces.map((s) => [s.name, s.routine]),
    [
      ['Monday reviews', true],
      ['Team sync', true],
    ],
  )
  assert.doesNotMatch(
    JSON.stringify(state),
    /Confidential figures|Ready for review\.|Project nickname|Week one/,
  )
  await page.setViewportSize({ width: 390, height: 820 })
  const fits = () =>
    page.locator('.desk-home:visible .desk-stage').evaluate((s) => s.scrollWidth <= s.clientWidth + 1)
  assert.ok(await fits())
  await click('Remove Week one')
  await click('Remove entry')
  await page.getByRole('button', { name: 'Open Week one' }).waitFor({ state: 'hidden' })
  await click('Today')
  await click('New routine')
  await click('Start from scratch')
  assert.ok(await fits())
  await page.setViewportSize({ width: 1300, height: 850 })
  await click('Coding')
  await page.getByRole('button', { name: 'Switch workspace' }).waitFor()
  assert.deepEqual(calls, [{ mode: 'plan', prompt: 'Help me write an update' }])
  assert.deepEqual(errors, [])
})
