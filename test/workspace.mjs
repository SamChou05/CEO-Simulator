// Run with node test/workspace.mjs for Vite or --built for the existing dist.
// Use a private server, browser, HOME and Git repository. No live Codex or GitHub calls.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const relay = relayServer('workspace')
const repo = join(relay.home, 'Orchard')
const countFile = join(repo, 'run-count')
const errors = []
const app = createServer((_, response) => {
  response.writeHead(200, { 'Content-Type': 'text/html' })
  response.end('<h1>Orchard preview</h1>')
})
let browser, page, modal, url, appUrl

async function start() {
  execFileSync('git', ['init', '--quiet', repo], { env: relay.env })
  writeFileSync(
    join(repo, 'season.ts'),
    'const label = "spring"\nexport const season = label\n// unrelated\n',
  )
  writeFileSync(
    join(repo, 'relay.json'),
    JSON.stringify({
      version: 1,
      actions: {
        sample: {
          purpose: 'dev',
          description: 'Start the fixture preview',
          command: "printf 'action-%s\\n' complete; printf x >> run-count",
        },
      },
    }),
  )
  app.listen(0, '127.0.0.1')
  await once(app, 'listening')
  appUrl = 'http://127.0.0.1:' + app.address().port
  url = await relay.start()
  browser = await chromium.launch()
  page = await browser.newPage({ viewport: { width: 1366, height: 860 } })
  page.setDefaultTimeout(6000)
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route(
    (address) => address.protocol.startsWith('http') && ![url, appUrl].includes(address.origin),
    (route) => {
      errors.push('Unexpected request to ' + new URL(route.request().url()).origin)
      return route.abort()
    },
  )
  modal = page.getByRole('dialog')
  await page.goto(url)
}

const button = (name, scope = modal) => scope.getByRole('button', { name, exact: true })
const press = (name) => button(name).click()
const project = async () => (await relay.state()).projects.find((p) => p.cwd === repo)
async function tool(name) {
  await button('Project tools', page).click()
  await press(name)
}

async function attention() {
  await tool('Attention center')
  await press(/^Threads/)
  await modal.getByLabel('Snooze for').selectOption('15')
  await press('Snooze Nova')
  await button('Wake Nova').waitFor()
  await modal.getByText('Bolt', { exact: true }).waitFor()
  assert.equal(await button('Snooze Bolt').count(), 0, 'A blocked thread must stay visible')
  await press('Close')
  await tool('Attention center')
  await press(/^Threads/)
  await press('Wake Nova')
  await button('Snooze Nova').waitFor()
  await press('Close')
}

async function team() {
  await page.locator('.side-bottom').getByText('Open repository').click()
  await modal.getByPlaceholder('~/Projects/my-app').fill(repo)
  await press('Open repository')
  await page.getByRole('heading', { name: 'Orchard' }).waitFor()
  await tool('Team templates')
  await press(/^Bug fix pair/)
  await press('Preview')
  await button('Edit Finn').waitFor()
  assert.equal((await project()).workers.length, 0)
  await press('Create 2 agents')
  await press('Done')
  const created = await project()
  assert.deepEqual(created.workers.map((w) => w.name).sort(), ['Echo', 'Finn'])
  assert.equal(created.tasks.length, 0)
}

async function teamMap() {
  const map = page.getByRole('region', { name: 'Team map', exact: true })
  const office = button('Office', page)
  assert.equal(await office.getAttribute('aria-pressed'), 'true')
  await button('Map', page).click()
  await map.waitFor()
  await page.reload()
  await map.waitFor()
  assert.equal(await button('Map', page).getAttribute('aria-pressed'), 'true')
  await button('Open Finn conversation', map).press('Enter')
  await page.getByRole('dialog', { name: 'Thread with Finn', exact: true }).waitFor()
  await press('Close')
  await map.waitFor()
  await button('List', page).click()
  await page.locator('.thread-item').filter({ hasText: 'Finn' }).waitFor()
  assert.equal(await map.count(), 0)
  await office.click()
  await button('Agent activity', page).waitFor()
  assert.equal(await office.getAttribute('aria-pressed'), 'true')
}

async function usage() {
  const limits = { concurrent: 1, turns: 7, peer: 2 }
  await tool('Usage')
  for (const [key, n] of Object.entries(limits)) await modal.locator('[name=' + key + ']').fill(String(n))
  await press('Save limits')
  await modal.getByText('Limits saved').waitFor()
  await press('Close')
  await tool('Usage')
  for (const [key, n] of Object.entries(limits))
    assert.equal(await modal.locator('[name=' + key + ']').inputValue(), String(n))
  await press('Close')
}

async function mission() {
  const { workers } = await project()
  const stage = async (name, title) => {
    await modal.getByLabel('Stage goal').fill(title)
    await modal.locator('select[name=worker]').selectOption(workers.find((w) => w.name === name).id)
  }
  await tool('Missions')
  await modal.getByLabel('Mission goal').fill('Check seasonal pricing')
  await stage('Finn', 'Implement pricing')
  await press('Add stage')
  await stage('Echo', 'Verify prices')
  await modal.getByLabel('Require code from Stage 1').check()
  await press('Launch mission')
  await modal.getByRole('heading', { name: 'Stage updates' }).waitFor()
  const { tasks, missions } = await project()
  assert.equal(missions.length, 1)
  assert.equal(tasks.length, 2)
  assert.equal(tasks[0].status, 'queued')
  assert.equal(tasks[1].status, 'waiting')
  assert.deepEqual(tasks[1].deps, [tasks[0].id])
  assert.deepEqual(tasks[1].codeDeps, tasks[1].deps)
  await press('Close')
}

async function files() {
  await tool('Files')
  await press('season.ts')
  await press('Line 1')
  await button('Line 2').click({ modifiers: ['Shift'] })
  await press('New task')
  const goal = modal.locator('[name=title]')
  const instructions = modal.locator('[name=context]')
  const context = modal.locator('[name=evidence]')
  const review = modal.locator('[name=review]')
  const scope = modal.locator('[name=files]')
  const draft = await context.inputValue()
  assert.equal(await goal.inputValue(), '')
  assert.equal(await scope.inputValue(), 'season.ts')
  assert.ok(draft.includes('season.ts#L1-L2'))
  assert.ok(draft.includes('export const season = label'))
  assert.ok(!draft.includes('unrelated'))
  const updated = draft + '\nExample addition'
  assert.equal(await instructions.inputValue(), '')
  await instructions.fill('Keep the current export name.')
  await goal.fill('Make the season configurable')
  await context.fill(updated)
  const revisedReview = !(await review.isChecked())
  await review.setChecked(revisedReview)
  await press('Back')
  await press('New task')
  assert.equal(await goal.inputValue(), 'Make the season configurable')
  assert.equal(await context.inputValue(), updated)
  assert.equal(await instructions.inputValue(), 'Keep the current export name.')
  assert.equal(await review.isChecked(), revisedReview)
  assert.equal(await scope.inputValue(), 'season.ts')
  const confirmScope = modal.locator('[name=confirmScope]')
  assert.equal(await confirmScope.isChecked(), false)
  assert.equal(await button('Assign task').isDisabled(), true)
  await confirmScope.check()
  assert.equal(await button('Assign task').isEnabled(), true)
  await archiveAssigneeInDraft()
  assert.equal(await context.inputValue(), updated)
  assert.equal(await instructions.inputValue(), 'Keep the current export name.')
  await press('Close')
  assert.equal((await project()).tasks.length, 2)
}

async function archiveAssigneeInDraft() {
  // Simulate another tab changing the roster while the form is open.
  const { id, workers } = await project()
  async function act(type, data) {
    const response = await page.request.post(url + '/api/action', {
      data: { type, project: id, key: crypto.randomUUID(), ...data },
    })
    const body = await response.json()
    assert.ok(response.ok(), body.error)
    return body.result
  }
  const temporary = await act('worker', { name: 'Leaf', role: 'Reviewer' })
  const assignee = modal.getByRole('combobox', { name: /^Assign to/ })
  await assignee.selectOption(temporary)
  await act('archive', { id: temporary })
  await assignee
    .locator('option:checked')
    .filter({ hasText: 'Agent unavailable' })
    .waitFor({ state: 'attached' })
  assert.equal(await assignee.isVisible(), true)
  assert.equal(await assignee.inputValue(), '')
  assert.equal(await button('Assign task').isDisabled(), true)
  await assignee.selectOption(workers[0].id)
  assert.equal(await button('Assign task').isEnabled(), true)
}

async function preview() {
  await tool('Preview')
  const input = modal.getByLabel('Dev server URL')
  await input.fill(url)
  await press('Load')
  await modal.getByText(/This one belongs to Relay/).waitFor()
  await input.fill(appUrl)
  await press('Mobile')
  await press('Load')
  const fixture = modal.frameLocator('iframe').frameLocator('iframe')
  await fixture.getByRole('heading', { name: 'Orchard preview' }).waitFor()
  await press('Close preview')
  // The fixture has no origin, so the provider should stop before invoking gh.
  await tool('GitHub')
  await modal.getByText(/Use a GitHub\.com origin/).waitFor()
  await press('Close GitHub')
}

async function terminal() {
  const output = (marker) => modal.locator('.xterm-rows').filter({ hasText: marker }).waitFor()
  const type = async (command) => {
    await modal.locator('.xterm-helper-textarea').focus()
    await page.keyboard.type(command)
    await page.keyboard.press('Enter')
  }
  await tool('Terminal')
  await press('New shell')
  await modal.getByText('Interactive shell').waitFor()
  // The expected output differs from the command echoed by the PTY.
  await type("printf 'shell-%s\\n' ready")
  await output('shell-ready')
  await press('Close terminal')
  await tool('Terminal')
  await output('shell-ready')
  await type('exit')
  await modal.getByText('Exited · 0').waitFor()
  await press('Remove')
  await modal.getByText('Start a terminal in this checkout').waitFor()

  const choose = () => modal.getByLabel('Project action').selectOption({ label: 'sample · relay.json' })
  await choose()
  await modal.getByText('Development · relay.json', { exact: true }).waitFor()
  await modal.getByText('Start the fixture preview', { exact: true }).waitFor()
  await modal.getByText(/printf x >> run-count/).waitFor()
  await press('Cancel')
  assert.ok(!existsSync(countFile), 'Previewing a command must not execute it')
  await choose()
  await press('Run sample')
  await output('action-complete')
  await modal.getByText('Exited · 0').waitFor()
  await press('Close terminal')
  // The thread and project launchers should attach to the same shared checkout.
  await page.locator('.agent-main').filter({ hasText: 'Finn' }).click()
  await modal.getByTitle('Thread options').click()
  await press('Open terminal')
  await output('action-complete')
  assert.match(await modal.getByLabel('Terminal checkout').locator('option:checked').innerText(), /Finn/)
  assert.equal(readFileSync(countFile, 'utf8'), 'x', 'Reopening terminal output must not rerun the action')
  await press('Remove')
  await press('Close terminal')
  await press('Close')
}

async function workspaceLimit() {
  await button('Overview', page).click()
  const card = page.getByRole('region', { name: 'Workspace turns' })
  await button('Edit limit', card).click()
  await card.getByLabel('Concurrent turns').fill('3')
  await button('Save limit', card).click()
  await card.getByText(/0 \/ 3 slots in use/).waitFor()
  await relay.restart(page)
  const { workspaceCapacity } = await relay.state()
  assert.deepEqual(workspaceCapacity, { limit: 3, revision: 1, occupied: 0, connecting: 0 })
  assert.equal((await project()).usage.limits.concurrent, 1)
  await tool('Usage')
  await modal.getByText(/0 \/ 3 slots in use across all projects/).waitFor()
  await press('Close')
}

try {
  await start()
  await attention()
  await team()
  await teamMap()
  await usage()
  await mission()
  await files()
  await preview()
  await terminal()
  await workspaceLimit()
  assert.deepEqual(errors, [])
  console.log(
    'Passed attention, team preview, map navigation and reload, limits, mission dependencies, source drafts, unavailable assignees, local preview, offline GitHub, shell replay and reviewed actions.',
  )
} catch (error) {
  if (relay.log) console.error(relay.log)
  if (page) console.error(errors, (await page.locator('body').innerText()).slice(-900))
  throw error
} finally {
  await relay.cleanup(browser, app)
}
