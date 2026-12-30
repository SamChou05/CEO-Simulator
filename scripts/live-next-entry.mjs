// Explicit opt-in. A disposable installation, synthetic inputs and one Default Codex request.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { button, poll } from '../test/helpers/loopback-host.mjs'
import { relayServer } from '../test/helpers/relay-server.mjs'

if (process.argv[2] !== '--live') {
  console.log('Build Relay and pass --live to run one Default Codex turn with synthetic data.')
  process.exit(0)
}
const relay = relayServer('live-next-entry', { built: true })
relay.env.CODEX_BIN = process.env.CODEX_BIN || 'codex'
relay.env.CODEX_HOME = process.env.CODEX_HOME || join(homedir(), '.codex')
let browser
try {
  const url = await relay.start()
  await poll(async () => {
    const s = await relay.state()
    return s.online && s.signedIn
  }, 'Default Codex')
  const client = 'Juniper Wayfinding, project JN-427'
  const progress = 'Completed the accessibility review of all 12 signs.'
  const requests = []
  const errors = []
  async function launch(path) {
    browser = await chromium.launchPersistentContext(join(relay.home, 'profile'), {
      viewport: { width: 1280, height: 840 },
    })
    const page = browser.pages()[0] ?? (await browser.newPage())
    page.on('pageerror', (e) => errors.push(e.message))
    await page.route('**/api/desks/routine-assist', (route) => {
      const body = route.request().postDataJSON()
      requests.push(body.mode)
      if (
        requests.length !== 1 ||
        body.mode !== 'draft' ||
        JSON.stringify(body.inputs) !== JSON.stringify([client, progress, '', '']) ||
        JSON.stringify(body).includes('EXCLUDED')
      )
        return route.abort()
      return route.continue()
    })
    await page.goto(url + path)
    return page
  }
  let page = await launch('/#start')
  const click = (name) => button(page, name).click()
  const field = (name) => page.getByRole('textbox', { name, exact: true })
  await click('Writing routine')
  await page.getByRole('button', { name: /^Client update/ }).click()
  await click('Create workspace')
  await field('Client and project').fill(client)
  await field('Decisions needed').fill('EXCLUDED private bid')
  await field('Next steps').fill('Complete the accessibility review.')
  await field('Entry title').fill('EXCLUDED last Friday')
  await field('Output').fill('EXCLUDED original')
  await click('Save entry')
  await button(page, 'Open EXCLUDED last Friday').waitFor()
  await click('Clear for next')
  await field('Entry title').fill('EXCLUDED second client')
  await field('Output').fill('EXCLUDED unfinished')
  await click('Start next entry from EXCLUDED last Friday')
  await page.getByLabel('Reuse Client and project').check()
  await page.getByLabel('Reuse Next steps').check()
  await page.getByLabel('Destination for Next steps').selectOption({ label: 'Progress this week' })
  await click('Start draft')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.equal(await field('Progress this week').inputValue(), 'Complete the accessibility review.')
  assert.equal(await field('Output').inputValue(), '')
  assert.deepEqual(requests, [])
  await field('Progress this week').fill(progress)
  await click('Draft with Codex')
  const use = button(page, 'Use draft')
  const alert = page.locator('.routine-assist').getByRole('alert')
  await use.or(alert).first().waitFor({ timeout: 310000 })
  if (await alert.count()) throw Error(await alert.innerText())
  await use.click()
  const title = await field('Entry title').inputValue()
  const output = await field('Output').inputValue()
  assert.match(output, /accessibility/i)
  assert.doesNotMatch(output + title, /EXCLUDED/)
  await click('Save entry')
  await button(page, 'Open ' + title).waitFor()
  await browser.close()
  await relay.stop()
  assert.equal(await relay.start(), url)
  page = await launch('/')
  await click('Open ' + title)
  assert.equal(await field('Output').inputValue(), output)
  await click('Open EXCLUDED last Friday')
  assert.equal(await field('Output').inputValue(), 'EXCLUDED original')
  await click('Review draft: EXCLUDED second client')
  await click('Reopen draft')
  assert.equal(await field('Output').inputValue(), 'EXCLUDED unfinished')
  const search = page.getByRole('searchbox', { name: 'Search history' })
  await search.fill('accessibility')
  await click('Save a copy of ' + title)
  const preview = page.getByRole('dialog', { name: 'Save a copy' })
  assert.equal(await preview.locator('pre').textContent(), output)
  await preview.getByLabel('File name').fill('Juniper weekly update')
  await preview.getByLabel('Format').selectOption('.md')
  const [download] = await Promise.all([page.waitForEvent('download'), click('Save copy')])
  assert.equal(download.suggestedFilename(), 'Juniper weekly update.md')
  assert.deepEqual(await readFile(await download.path()), Buffer.from(output))
  assert.equal(await field('Output').inputValue(), 'EXCLUDED unfinished')
  assert.deepEqual(requests, ['draft'])
  assert.deepEqual(errors, [])
  console.log(
    'One synthetic Codex draft used the selected client and revised progress. After restart, the saved report exported exactly and the other draft stayed open.',
  )
} finally {
  await relay.cleanup(browser)
}
