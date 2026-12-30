// A real named Codex profile generates the application. No synthetic model
// answers, browser route handlers, initial records or injected user code.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { relayServer } from '../test/helpers/relay-server.mjs'

if (process.argv[2] !== '--live') {
  console.log(
    'Pass --live to spend up to three turns building and testing a task intake frontend in a disposable workspace.',
  )
  process.exit(0)
}

const relay = relayServer('live-intake', { built: true })
relay.env.CODEX_BIN = process.env.CODEX_BIN || 'codex'
relay.env.RELAY_CODEX_ACCOUNTS = JSON.stringify([
  { name: 'Studio', home: process.env.CODEX_HOME || join(homedir(), '.codex') },
])
const browser = await chromium.launch()
try {
  const url = await relay.start()
  const page = await browser.newPage({ viewport: { width: 1340, height: 850 } })
  const peer = await browser.newPage({ viewport: { width: 1070, height: 720 } })
  const errors = [],
    posts = [],
    turns = []
  page.setDefaultTimeout(12000)
  peer.setDefaultTimeout(12000)
  page.on('pageerror', (err) => errors.push(err.message))
  page.on('request', (req) => {
    if (req.url() === url + '/api/component-api') posts.push(req.postDataJSON())
    if (req.url() === url + '/api/workspace-design') {
      const { frontend, account } = req.postDataJSON()
      turns.push({ frontend, account })
      console.log('Codex frontend turn', turns.length)
    }
  })
  const click = (name, root = page) => root.getByRole('button', { name, exact: true }).click()
  const read = async () => await fetch(url + '/api/desks').then((r) => r.json())
  await page.goto(url)
  await click('Switch workspace')
  await click('Operations')
  await click('Build with Codex')
  await click('Full workspace')
  const editor = page.getByRole('region', { name: 'Build a full workspace' })
  const picker = editor.getByRole('combobox', { name: 'Codex account' })
  await picker.locator('option:enabled').filter({ hasText: 'Studio' }).waitFor({ state: 'attached' })
  await picker.selectOption({ label: 'Studio' })
  const account = await picker.inputValue()
  assert.notEqual(account, 'default')
  await editor
    .getByRole('textbox', { name: 'Describe your workspace' })
    .fill(
      'Build a simple full workspace task intake form. One input labelled Task name, one button labelled Queue task. Use one createRecord API to create a real Operations task with the exact typed title, stage todo, empty body, label and date. Keep the input after denial. Do not simulate writes. Show a success or error from result. No sample tasks or other features.',
    )
  await click('Build frontend', editor)
  const surface = page.getByRole('region', { name: 'Workspace frontend' })
  const failure = editor.getByRole('alert').first()
  await surface.or(failure).first().waitFor({ timeout: 935000 })
  if (await failure.isVisible()) throw Error(await failure.innerText())
  assert.ok(turns.length && turns.length <= 3)
  for (const turn of turns) assert.deepEqual(turn, { frontend: true, account })
  const title = 'Verify release ' + randomUUID().slice(0, 8)
  const task = surface.getByRole('textbox', { name: 'Task name', exact: true })
  await page.bringToFront()
  await task.fill(title)
  await click('Queue task', surface)
  await surface.getByText('Keep the frontend to use its APIs.', { exact: true }).first().waitFor()
  await click('Keep frontend', surface)
  assert.equal(posts.length, 0)
  assert.equal((await read()).revision, 0)
  await peer.goto(url)
  await click('Switch workspace', peer)
  await click('Operations', peer)
  await peer.getByText('No tasks yet', { exact: true }).waitFor()
  await page.bringToFront()
  await task.fill(title)
  await click('Queue task', surface)
  const confirm = page.getByRole('dialog', { name: 'Allow component action?' })
  await confirm.getByText(JSON.stringify(title), { exact: true }).waitFor()
  await click('Deny', confirm)
  assert.equal(posts.length, 0)
  assert.equal((await read()).revision, 0)
  await click('Queue task', surface)
  await confirm.getByText(JSON.stringify(title), { exact: true }).waitFor()
  const ack = page.waitForResponse(url + '/api/component-api')
  await click('Allow once', confirm)
  const res = await ack
  if (!res.ok()) throw Error((await res.json()).error)
  assert.equal(posts.length, 1)
  assert.deepEqual(posts[0].api.resources, ['createRecord'])
  assert.equal(posts[0].space, 'operations')
  await peer.getByText(title, { exact: true }).waitFor()
  await peer.close()
  await relay.restart(page)
  await click('Use built-in view', surface)
  await page.getByText(title, { exact: true }).waitFor()
  const state = await read()
  assert.equal(state.revision, 1)
  assert.equal(state.content.length, 0)
  assert.equal(state.operations.length, 1)
  const item = state.operations[0]
  for (const [k, v] of Object.entries({
    title,
    stage: 'todo',
    label: '',
    body: '',
    date: '',
    archived: false,
  }))
    assert.equal(item[k], v)
  assert.deepEqual(errors, [])
  console.log(
    'Passed real TSX generation, preview, denial, one approved exact record, second-window refresh and restart.',
  )
} catch (error) {
  for (const context of browser.contexts())
    for (const p of context.pages()) console.error(await p.getByRole('alert').allInnerTexts())
  throw error
} finally {
  await relay.cleanup(browser)
}
