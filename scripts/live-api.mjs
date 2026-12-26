// Opt-in provider trial. Both variants use a new database and a temporary
// repository without remotes. Nothing is installed into the user's projects.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { button, poll } from '../test/helpers/loopback-host.mjs'
import { relayServer } from '../test/helpers/relay-server.mjs'

const history = process.argv.length === 4 && process.argv[3] === '--history'
if (process.argv[2] !== '--live' || (!history && process.argv.length !== 3)) {
  console.log(
    'Pass --live or --live --history to spend up to three Codex turns generating and reviewing a new API and its UI.',
  )
  process.exit(0)
}
const relay = relayServer('live-api', { built: true })
relay.env.CODEX_BIN = process.env.CODEX_BIN || 'codex'
relay.env.CODEX_HOME = process.env.CODEX_HOME || join(homedir(), '.codex')
const cwd = join(relay.home, 'Sample')
const name = history ? 'Count fixes' : 'Log review'
const prompt = history
  ? 'Build one workspace component with a button named "Count fixes". Write a new backend API to count commit subjects starting with "Fix " in recent Git history. Render the result as "Fixes N" using the actual number N from the server. No other changes.'
  : 'Build one workspace component with one button named "Log review". Write a new backend API to increment a per-project review tally by one in persistent server storage each time I approve. Show the result as "Reviews N" using the actual server total N. No other changes.'
let browser
try {
  mkdirSync(cwd)
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        '-c',
        'core.hooksPath=/dev/null',
        ...args,
      ],
      { cwd, env: relay.env },
    )
  git('init', '--quiet', '-b', 'main')
  const fixes = 2 + Math.floor(Math.random() * 4)
  for (let n = 0; n < fixes; n++) git('commit', '--allow-empty', '-qm', 'Fix example ' + n)
  git('commit', '--allow-empty', '-qm', 'Add sample')
  const url = await relay.start()
  await poll(async () => {
    const s = await relay.state()
    return s.online && s.signedIn
  }, 'a connected Default Codex account')
  browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(12000)
  let turns = 0,
    calls = 0,
    tests = 0
  await page.route('**/api/workspace-design', (route) => {
    const raw = route.request().postData()
    const body = route.request().postDataJSON()
    if (
      ++turns > 3 ||
      raw.includes(cwd) ||
      raw.includes('Fix example') ||
      (turns === 1 && body.request !== prompt)
    )
      return route.abort()
    console.log('Turn', turns, body.review ? 'review' : 'generate')
    return route.continue()
  })
  page.on('response', async (res) => {
    if (res.url().endsWith('/api/workspace-design')) {
      const body = await res.json().catch(() => ({}))
      console.log(
        res.status(),
        body.error ||
          body.review ||
          body.design?.components.map((c) => c.apis?.map((a) => [a.id, a.resources, a.tests.length])),
      )
    }
  })
  page.on('request', (req) => {
    if (req.url().endsWith('/api/component-api')) calls++
    if (req.url().endsWith('/api/component-api/test')) tests++
  })
  await page.goto(url)
  await page.locator('.side-bottom').getByText('Open repository').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByPlaceholder('~/Projects/my-app').fill(cwd)
  await button(dialog, 'Open repository').click()
  await button(page, 'More actions').waitFor()
  await page.keyboard.press('ControlOrMeta+k')
  const search = page.getByRole('combobox', { name: 'Search workspace' })
  await search.fill('/ui ' + prompt)
  await search.press('Enter')
  await button(page, 'Generate with Codex').click()
  const open = button(page, 'View workspace'),
    error = page.locator('.workspace-prompt [role=alert]').first()
  await open.or(error).first().waitFor({ timeout: 940000 })
  if (!(await open.isVisible())) throw new Error(await error.innerText())
  await open.click()
  const ui = page.locator('.design-slot[data-location=workspace] .live-component')
  await button(ui, name).click()
  await ui.locator('.component-receipt').filter({ hasText: 'Keep this design' }).waitFor()
  assert.ok(tests >= 2)
  assert.equal(calls, 0)
  await button(page, 'Keep design').click()
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('relay:interface:v1')).current)
  assert.equal(saved.components.length, 1)
  const [api] = saved.components[0].apis
  assert.deepEqual(api.resources, [history ? 'gitHistory' : 'store'])
  assert.deepEqual(api.files, [])
  assert.deepEqual(saved.rules, [])
  assert.deepEqual(saved.components[0].permissions, ['api'])
  const confirm = page.getByRole('dialog', { name: 'Allow component action?' })
  const click = async () => {
    await button(ui, name).click()
    await confirm
      .getByText(history ? 'Read Git history' : 'Read and write this API’s project data', { exact: true })
      .waitFor()
  }
  await click()
  await button(confirm, 'Deny').click()
  await ui.locator('.component-receipt').filter({ hasText: 'Permission denied' }).waitFor()
  assert.equal(calls, 0)
  const run = async (n) => {
    await click()
    const response = page.waitForResponse((r) => r.url().endsWith('/api/component-api'))
    await button(confirm, 'Allow once').click()
    const res = await response
    if (!res.ok()) throw new Error((await res.json()).error)
    await ui.getByText((history ? 'Fixes ' : 'Reviews ') + n, { exact: true }).waitFor()
  }
  await run(history ? fixes : 1)
  assert.equal(calls, 1)
  if (!history) {
    await relay.restart(page)
    await run(2)
    assert.equal(calls, 2)
  }
  console.log(
    'Passed preview isolation, denial, approved server execution and',
    history ? 'real Git count ' + fixes : 'durable project data across host restart.',
  )
} finally {
  await relay.cleanup(browser)
}
