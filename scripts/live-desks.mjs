// A disposable SQLite installation and the installed Default Codex account.
// Only the test's own instructions go to Codex. No channels or mail are used.
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'
import { button, poll } from '../test/helpers/loopback-host.mjs'
import { relayServer } from '../test/helpers/relay-server.mjs'

if (process.argv[2] !== '--live') {
  console.log('Pass --live to run three Default Codex turns in a disposable Relay installation.')
  process.exit(0)
}
const relay = relayServer('live-desks', { built: true })
relay.env.CODEX_BIN = process.env.CODEX_BIN || 'codex'
relay.env.CODEX_HOME = process.env.CODEX_HOME || join(homedir(), '.codex')
const browser = await chromium.launch()
try {
  const url = await relay.start()
  await poll(async () => {
    const s = await relay.state()
    return s.online && s.signedIn
  }, 'a connected Default Codex account')
  const records = async () => await fetch(url + '/api/desks').then((r) => r.json())
  const page = await browser.newPage({ viewport: { width: 1360, height: 830 } })
  page.setDefaultTimeout(10000)
  const errors = []
  const turns = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (r) => {
    if (new URL(r.url()).pathname === '/api/desks/assist') turns.push(r.postDataJSON())
  })
  await page.goto(url)
  const click = (name, root = page) => button(root, name).click()
  const switchTo = (name) => click(name, page.locator('.desk-side'))
  let retried = false
  async function prompt(space, request, action) {
    const region = page.getByRole('region', { name: space + ' assistant' })
    await region.getByRole('textbox').fill(request)
    await click('Send to Codex', region)
    const failure = region.getByRole('alert')
    const proposal = button(region, action)
    await failure.or(proposal).waitFor({ timeout: 305000 })
    if (await failure.isVisible()) {
      const message = await failure.innerText()
      assert.equal(await region.getByRole('textbox').inputValue(), request)
      if (retried || !message.includes('request limit')) throw new Error(message)
      // One bounded retry in the opt-in trial only. The app never resubmits automatically.
      retried = true
      console.log('Provider rate limit. Prompt retained. Waiting 65 seconds before a single retry.')
      const rejected = turns.pop()
      await delay(65000)
      await prompt(space, request, action)
      assert.deepEqual(turns.at(-1), rejected)
      return
    }
    await proposal.click()
  }
  await click('Switch workspace')
  await click('Content')
  await prompt(
    'Content',
    'Draft a short announcement for an editorial calendar in Relay. Include the exact phrase editorial calendar in the body. Do not claim it has shipped.',
    'Review new post',
  )
  assert.equal((await records()).revision, 0)
  const post = await page.getByRole('textbox', { name: 'Title', exact: true }).inputValue()
  const body = await page.getByRole('textbox', { name: 'Draft', exact: true }).inputValue()
  assert.match(body, /editorial calendar/i)
  await click('Save post')
  await page.getByText(post, { exact: true }).waitFor()
  console.log('Content draft generated, reviewed and committed')
  await switchTo('Operations')
  await prompt(
    'Operations',
    'Write a short preflight checklist for a release. Include a rollback step, using the word rollback.',
    'Review new task',
  )
  assert.equal((await records()).revision, 1)
  assert.match(await page.getByRole('textbox', { name: 'Notes', exact: true }).inputValue(), /rollback/i)
  await page.getByRole('combobox', { name: 'Stage', exact: true }).selectOption('blocked')
  await click('Save task')
  await page.locator('.ops-desk').waitFor()
  console.log('Operations checklist generated, reviewed and committed')
  await page.getByRole('combobox', { name: 'Codex mode' }).selectOption('view')
  await prompt(
    'Operations',
    'Create a board view named Blockers with only blocked tasks, any date and any owner.',
    'Review view',
  )
  const form = page.locator('form.desk-box')
  assert.equal(await form.getByRole('combobox', { name: 'Layout', exact: true }).inputValue(), 'board')
  assert.equal(await form.getByRole('combobox', { name: 'Stage', exact: true }).inputValue(), 'blocked')
  const view = await form.getByRole('textbox', { name: 'View name', exact: true }).inputValue()
  await click('Save view', form)
  await page.getByRole('heading', { name: view, exact: true }).waitFor()
  assert.deepEqual(
    turns.map(({ space, mode }) => [space, mode]),
    [
      ['content', 'draft'],
      ['operations', 'draft'],
      ['operations', 'view'],
    ],
  )
  for (const turn of turns) assert.deepEqual(Object.keys(turn).sort(), ['mode', 'prompt', 'space'])
  await relay.restart(page)
  await page.getByRole('heading', { name: view, exact: true }).waitFor()
  await page.locator('.ops-desk[data-view="board"]').waitFor()
  const saved = await records()
  assert.equal(saved.operations.length, 1)
  assert.equal(saved.content.length, 1)
  assert.equal(saved.content[0].body, body)
  await switchTo('Content')
  await page.getByText(post, { exact: true }).waitFor()
  assert.deepEqual(errors, [])
  console.log('Generated view and records restored after restart. Three live turns passed.')
} finally {
  await relay.cleanup(browser)
}
