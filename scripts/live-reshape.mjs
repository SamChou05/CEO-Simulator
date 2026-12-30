// Explicit opt-in. A disposable installation, synthetic inputs and two routine requests and an optional dashboard with up to three attempts.
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { button, poll } from '../test/helpers/loopback-host.mjs'
import { relayServer } from '../test/helpers/relay-server.mjs'

if (process.argv[2] !== '--live') {
  console.log('Build Relay and pass --live to run two Default Codex turns with synthetic data.')
  process.exit(0)
}
const relay = relayServer('live-reshape', { built: true })
relay.env.CODEX_BIN = process.env.CODEX_BIN || 'codex'
relay.env.CODEX_HOME = process.env.CODEX_HOME || join(homedir(), '.codex')
let browser
try {
  const url = await relay.start()
  await poll(async () => {
    const s = await relay.state()
    return s.online && s.signedIn
  }, 'Default Codex')
  const calls = [],
    errors = [],
    changes = []
  async function launch() {
    browser = await chromium.launchPersistentContext(join(relay.home, 'profile'), {
      viewport: { width: 1280, height: 850 },
    })
    const page = browser.pages()[0] ?? (await browser.newPage())
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('request', (r) => {
      if (r.url().endsWith('/api/desks/routine-assist')) calls.push(r.postDataJSON().mode)
      if (r.url().endsWith('/api/desks/routines') && r.method() === 'POST') {
        const action = r.postDataJSON().action
        if (action === 'revise' || action === 'restore') changes.push(action)
      }
    })
    await page.goto(url + '/#start')
    return page
  }
  let page = await launch()
  const click = (name) => button(page, name).click()
  const field = (name) => page.getByRole('textbox', { name, exact: true })
  async function waitForResult(locator, scope) {
    const error = page.locator(scope).getByRole('alert')
    await locator.or(error).first().waitFor({ timeout: 310000 })
    if (await error.count()) throw Error(await error.first().innerText())
  }
  await click('Writing routine')
  await page.getByRole('button', { name: /^Client update/ }).click()
  await click('Create workspace')
  await field('Client and project').fill('Project ABC-47')
  await field('Entry title').fill('First report')
  await field('Output').fill('Archived report ABC-47')
  await click('Save entry')
  await button(page, 'Open First report').waitFor()
  await click('Clear for next')
  await field('Entry title').fill('Next report')
  await field('Client and project').fill('Unfinished project ABC-52')
  await field('Decisions needed').fill('Keep this ABC-53')
  if (process.argv.includes('--dashboard')) {
    await click('Talk to Relay')
    await click('Full workspace')
    await field('Describe your workspace').fill(
      'Build a compact dashboard with a button labeled exactly Load titles. When I click it show the ten most recent saved report titles from this workspace. Show errors and let me retry.',
    )
    await click('Build preview')
    await waitForResult(button(page, 'View preview'), '.front-editor')
    await click('View preview')
    await click('Use this app')
    await click('Load titles')
    await click('Allow once')
    await page
      .locator('.front-canvas')
      .getByText(/First report/)
      .first()
      .waitFor()
    await click('Use built-in view')
    assert.equal(await field('Decisions needed').inputValue(), 'Keep this ABC-53')
    console.log(
      'Loaded the saved title with approval in a live-generated dashboard and returned to the draft.',
    )
  }
  await click('Talk to Relay')
  if (process.argv.includes('--dashboard')) await click('Routine')
  await field('Tell Relay what to change').fill(
    'Rename Client and project to Project. Remove Decisions needed. Keep other fields and put Project last. Use teal.',
  )
  await click('Suggest changes')
  await waitForResult(button(page, 'Apply changes'), '.change-routine')
  assert.equal(await page.getByLabel('Source for Project', { exact: true }).inputValue(), '0')
  console.log('Reviewed renamed field and source.')
  await field('Tell Relay what to change').fill(
    'Also add a new field called Budget at the top and use a stacked layout.',
  )
  await click('Refine proposal')
  await waitForResult(page.getByLabel('Source for Budget'), '.change-routine')
  assert.equal(await page.getByLabel('Source for Budget').inputValue(), '-1')
  await page.getByLabel('Source for Budget').selectOption('2')
  const followup = 'Keep the budget notes for review.'
  await field('Tell Relay what to change').fill(followup)
  await page.getByText('Saved on this device', { exact: true }).waitFor()
  await click('Today')
  await field('Message Relay').waitFor()
  await browser.close()
  await relay.stop()
  assert.equal(await relay.start(), url)
  page = await launch()
  const recent = page.getByRole('region', { name: 'Continue working' })
  await recent.getByRole('button', { name: /Entry · Next report/ }).waitFor()
  assert.doesNotMatch(await recent.innerText(), /ABC-5|Keep the budget notes/)
  await click('All drafts')
  const search = page.getByRole('combobox', { name: 'Search drafts' })
  await search.fill('Next report')
  await page.getByRole('option', { name: /Next report/ }).waitFor()
  await search.press('Enter')
  await click('Reopen draft')
  assert.equal(await field('Decisions needed').inputValue(), 'Keep this ABC-53')
  await click('Today')
  await recent.getByRole('button', { name: /^Proposal · / }).click()
  assert.equal(await page.getByLabel('Source for Project', { exact: true }).inputValue(), '0')
  assert.equal(await page.getByLabel('Source for Budget').inputValue(), '2')
  await click('Today')
  await recent.getByRole('button', { name: /Routine request/ }).click()
  await page
    .getByRole('region', { name: 'Saved designer drafts' })
    .getByText('Saved on this device', { exact: true })
    .waitFor()
  await poll(
    async () => (await field('Tell Relay what to change').inputValue()) === followup,
    'reopened follow-up',
  )
  assert.deepEqual(calls, ['revise', 'revise'])
  assert.deepEqual(changes, [])
  await field('Tell Relay what to change').fill('')
  console.log('Recovered both turns, manual field match, unsent follow-up and draft after a full restart.')
  await click('Apply changes')
  assert.equal(await field('Budget').inputValue(), 'Keep this ABC-53')
  assert.equal(await field('Project').inputValue(), 'Unfinished project ABC-52')
  await relay.restart(page)
  assert.equal(await field('Project').inputValue(), 'Unfinished project ABC-52')
  await click('Talk to Relay')
  await page.getByText(/Setup history/).click()
  await click('Review v1')
  await click('Restore setup')
  assert.equal(await field('Client and project').inputValue(), 'Unfinished project ABC-52')
  assert.equal(await field('Decisions needed').inputValue(), 'Keep this ABC-53')
  await button(page, 'Open First report').waitFor()
  assert.deepEqual(calls, ['revise', 'revise'])
  assert.deepEqual(changes, ['revise', 'restore'])
  assert.deepEqual(errors, [])
  console.log('Two live turns, restart, restore and retained draft values passed.')
} finally {
  await relay.cleanup(browser)
}
