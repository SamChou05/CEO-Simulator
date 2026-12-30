// Use the installed subscription as a named profile, leaving Default disconnected.
// Each browser runs against a new production server, home and SQLite database.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { button, poll } from '../test/helpers/loopback-host.mjs'
import { relayServer } from '../test/helpers/relay-server.mjs'

const cases = ['Content', 'Operations', 'Custom', 'Today']
const selected = process.argv.slice(3)
if (process.argv[2] !== '--live' || selected.some((k) => !cases.includes(k))) {
  console.log(
    'Pass --live [Content Operations Custom Today] to use the installed Codex account for up to three turns per workspace.',
  )
  process.exit(0)
}
for (const kind of selected.length ? selected : cases) await trial(kind)

async function trial(kind) {
  const relay = relayServer('live-builder', { built: true })
  relay.env.CODEX_BIN = process.env.CODEX_BIN || 'codex'
  relay.env.RELAY_CODEX_ACCOUNTS = JSON.stringify([
    { name: 'Studio', home: process.env.CODEX_HOME || join(homedir(), '.codex') },
  ])
  const browser = await chromium.launch()
  try {
    const url = await relay.start()
    const profile = await poll(
      async () => (await relay.state()).accounts?.find((a) => a.name === 'Studio' && a.online && a.signedIn),
      'signed-in Codex profile',
    )
    const page = await browser.newPage({ viewport: { width: 1400, height: 940 } })
    const errors = [],
      turns = [],
      calls = []
    page.setDefaultTimeout(12000)
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('request', (r) => {
      const path = new URL(r.url()).pathname
      if (path === '/api/workspace-design') {
        const body = r.postDataJSON()
        turns.push(body)
        console.log(kind, 'turn', turns.length, body.review ? 'review' : 'generate')
      }
      if (path === '/api/component-api') calls.push(r.postDataJSON())
    })
    await page.goto(url)
    const click = (name, scope = page) => button(scope, name).click()
    await click('Switch workspace')
    const custom = kind === 'Custom',
      content = kind === 'Content',
      records = content || kind === 'Operations'
    if (custom) {
      await click('New workspace')
      await page.getByRole('textbox', { name: 'Workspace name' }).fill('Studio log')
      await click('Create')
    } else await click(kind)
    const root = page.locator('.desk-home:not([hidden])')
    await root.waitFor()
    const space = await root.getAttribute('data-design-space')
    const privateTitle = 'Private ' + randomUUID()
    if (records) {
      await click(content ? 'New post' : 'New task')
      await page.getByRole('textbox', { name: 'Title', exact: true }).fill(privateTitle)
      await page
        .getByRole('combobox', { name: 'Stage', exact: true })
        .selectOption(content ? 'review' : 'blocked')
      await click(content ? 'Save post' : 'Save task')
      await root.getByText(privateTitle, { exact: true }).waitFor()
    }
    const name = records ? 'Count items' : custom ? 'Log session' : 'Add break'
    const label = records ? 'Count' : custom ? 'Sessions' : 'Breaks'
    const request =
      'Build one workspace component with a button named "' +
      name +
      '". ' +
      (records
        ? 'Write a backend API to count real ' +
          (content ? 'posts in review' : 'blocked tasks') +
          ' using read-only records from this workspace. Indicate partial totals if truncated.'
        : custom
          ? 'Write a backend API incrementing a persistent server-side session count by one on each approved click.'
          : 'Increment a counter by one per click, using local component state, no API.') +
      ' Show the actual total in a separate text node as "' +
      label +
      ' N" replacing N with the number. No other changes.'
    if (records) {
      const input = page.getByRole('textbox', { name: 'Ask Codex in ' + kind })
      await input.fill('/ui ' + request)
      await input.press('Enter')
    } else if (!custom || !(await root.locator('.workspace-prompt').isVisible()))
      await click('Build with Codex')
    const panel = root.locator('.workspace-prompt')
    const input = panel.getByRole('textbox', { name: 'Describe your workspace' })
    if (!records) await input.fill(request)
    assert.equal(await input.inputValue(), request)
    await panel.getByRole('combobox', { name: 'Codex account' }).selectOption({ label: 'Studio' })
    await click('Generate with Codex', panel)
    const failure = panel.getByRole('alert').first()
    const open = button(panel, 'View workspace')
    await open.or(failure).first().waitFor({ timeout: 940000 })
    if (!(await open.isVisible())) throw new Error(await failure.innerText())
    assert.ok(turns.length >= 1 && turns.length <= 3)
    for (const turn of turns) {
      assert.equal(turn.space, space)
      assert.equal(turn.account, profile.id)
      assert.ok(!JSON.stringify(turn).includes(privateTitle))
    }
    await open.click()
    const ui = root.locator('.design-slot[data-location=workspace] .live-component')
    await click(name, ui)
    if (kind !== 'Today')
      await ui.locator('.component-receipt').filter({ hasText: 'Keep this design' }).waitFor()
    assert.equal(calls.length, 0)
    await click('Keep design', root)
    await root.getByRole('group', { name: 'Design preview' }).waitFor({ state: 'hidden' })
    if (kind === 'Today') {
      await click(name, ui)
      await ui.getByText('Breaks 2', { exact: true }).waitFor()
      await relay.restart(page)
      await ui.getByText('Breaks 2', { exact: true }).waitFor()
    } else {
      const dialog = page.getByRole('dialog', { name: 'Allow component action?' })
      await click(name, ui)
      await click('Deny', dialog)
      await ui.locator('.component-receipt').filter({ hasText: 'Permission denied' }).waitFor()
      assert.equal(calls.length, 0)
      const run = async (n) => {
        await click(name, ui)
        await click('Allow once', dialog)
        await ui.getByText(label + ' ' + n, { exact: true }).waitFor()
        const latest = calls.at(-1)
        assert.equal(latest.space, space)
        assert.deepEqual(latest.api.resources, [records ? 'records' : 'store'])
        assert.ok(!Object.hasOwn(latest, 'project'))
      }
      await run(1)
      await relay.restart(page)
      if (records) {
        await root.getByText(privateTitle, { exact: true }).click()
        await page
          .getByRole('combobox', { name: 'Stage', exact: true })
          .selectOption(content ? 'published' : 'done')
        await click(content ? 'Save post' : 'Save task')
        await root.getByText(privateTitle, { exact: true }).waitFor()
      }
      await run(records ? 0 : 2)
      assert.equal(calls.length, 2)
    }
    assert.deepEqual(errors, [])
    console.log(kind, 'passed. Verified named subscription, preview, action and restart.')
  } finally {
    await relay.cleanup(browser)
  }
}
