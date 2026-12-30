import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { id, makeProject, Store } from '../server/store.mjs'
import { button } from './helpers/loopback-host.mjs'
import { relayServer } from './helpers/relay-server.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

// Seed two disposable checkouts. Relay's project snapshots, queue actions,
// reconnect, SQLite storage and desktop navigation all run against the host.
function seed(t, db) {
  const first = makeProject('Release', temporaryRepository(t), 'main')
  const second = makeProject('Release', temporaryRepository(t), 'main')
  const worker = { id: id(), name: 'Kit', role: 'Engineer', skin: 1, chat: [] }
  second.workers.push(worker, { ...worker, id: id(), role: 'Reviewer' })
  second.tasks = Array.from({ length: 21 }, (_, n) => ({
    id: id(),
    title: 'Check release ' + n,
    worker: worker.id,
    status: 'completed',
    at: Date.now() - n * 1000,
    deps: [],
    context: 'Review the release checklist.',
    expected: 'Verify the migration.',
    result: 'Migration ' + n + ' verified.',
  }))
  const store = new Store(db)
  try {
    store.save(first)
    store.save(second)
  } finally {
    store.close()
  }
  return { first, second, worker }
}

test('Coding panes inspect and follow one project through live updates, reload and host restart', async (t) => {
  const relay = relayServer('pane-coding', { built: true })
  const { first, second, worker } = seed(t, relay.db)
  const browser = await chromium.launch()
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  const page = await browser.newPage({ viewport: { width: 1024, height: 660 } })
  page.setDefaultTimeout(7000)
  const errors = []
  const requests = []
  page.on('pageerror', (err) => errors.push(err.message))
  page.on('request', (req) => {
    if (req.url().includes('-assist') || req.url().endsWith('/api/action')) requests.push(req.url())
  })
  await page.goto(url + '/#personal')
  await button(page, 'Open panes').click()
  await button(page, 'Split right').click()
  const side = page.getByRole('region', { name: 'Pane 2', exact: true })
  const chat = side.getByRole('textbox', { name: 'Message', exact: true })
  await chat.fill('Unsent client update')
  await page.locator('.pane-saving').waitFor({ state: 'hidden' })
  await button(side, 'Open tab').click()
  await button(side, 'Coding').click()
  const coding = side.getByRole('region', { name: 'Coding', exact: true })
  const project = coding.getByRole('combobox', { name: 'Coding project' })
  const search = coding.getByRole('searchbox', { name: 'Find tasks' })
  const open = button(coding, 'Open Coding')
  await project.selectOption(first.id)
  await coding.getByText(/No tasks yet/).waitFor()
  const labels = await project.locator('option').allTextContents()
  assert.equal(labels.length, 2)
  assert.notEqual(labels[0], labels[1])
  await project.selectOption(second.id)
  await coding.getByText('Tasks · 21').waitFor()
  assert.equal(await coding.getByRole('article').count(), 15)
  await coding.getByRole('button', { name: /Show more tasks/ }).click()
  assert.equal(await coding.getByRole('article').count(), 21)
  await search.fill('unknown')
  await coding.getByText('No matching tasks.').waitFor()
  await search.fill('release 17')
  const task = coding.getByRole('button', { name: /Check release 17/ })
  await task.press('Enter')
  await coding.getByText('Migration 17 verified.').waitFor()
  const left = page.getByRole('region', { name: 'Pane 1', exact: true })
  await button(left, 'Open tab').click()
  await button(left, 'Dashboard').click()
  await left.locator('.pane-tool-summary').first().waitFor()
  await button(page, 'Ask across panes').click()
  const review = page.getByRole('dialog', { name: 'Ask across panes' })
  await review.getByLabel('All panes', { exact: true }).check()
  await review.getByText('Preview data for Codex').click()
  const preview = async () => JSON.parse(await review.locator('details pre').innerText())
  assert.deepEqual(
    (await preview()).panes.map((row) => row.text),
    [undefined, undefined],
  )
  await review.getByLabel('Include dashboard counts from Pane 1').check()
  await review.getByLabel('Include visible tasks from Pane 2').check()
  const body = await preview()
  assert.match(body.panes[0].text, /In review · 0/)
  assert.match(body.panes[1].text, /^Check release 17 · [^\n]+$/)
  assert.doesNotMatch(JSON.stringify(body), /Migration|checklist|Kit|Unsent|Engineer|Check release 16/)
  await review.getByLabel('Share layout only').check()
  assert.deepEqual(
    (await preview()).panes.map((row) => row.text),
    [undefined, undefined],
  )
  await button(review, 'Close pane review').click()
  await review.waitFor({ state: 'detached' })
  assert.equal(await coding.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true)
  await project.selectOption(first.id)
  assert.equal(await coding.getByText('Migration 17 verified.').count(), 0)
  await project.selectOption(second.id)
  await page.reload()
  await coding.getByText('Tasks · 21').waitFor()
  assert.equal(await project.inputValue(), second.id)

  async function action(data) {
    const response = await fetch(url + '/api/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({ project: second.id, key: id(), ...data }),
    })
    assert.ok(response.ok, await response.text())
  }
  // No provider is connected. Queue the assignment only after pausing delivery.
  await action({ type: 'pause', paused: true })
  await coding.getByText('Queue paused').waitFor()
  await action({ type: 'task', worker: worker.id, title: 'Recheck migration' })
  await coding.getByText('Recheck migration').waitFor()
  await coding.getByText('Agents · 2').click()
  await coding.getByRole('listitem').filter({ hasText: 'Engineer' }).getByText('Queued').waitFor()
  await relay.stop()
  await coding.getByText(/Reconnecting to Relay/).waitFor()
  assert.ok(await open.isDisabled())
  assert.equal(await relay.start(), url)
  await coding.getByText(/Reconnecting to Relay/).waitFor({ state: 'hidden', timeout: 12000 })
  assert.equal(await project.inputValue(), second.id)
  await coding.getByText('Recheck migration').waitFor()
  await side.getByRole('tab', { name: 'Chat' }).click()
  assert.equal(await chat.inputValue(), 'Unsent client update')
  await side.getByRole('tab', { name: 'Coding' }).click()
  await open.click()
  await coding.waitFor({ state: 'hidden' })
  assert.equal(await page.evaluate(() => localStorage.getItem('relay:project')), second.id)
  assert.deepEqual(requests, [])
  assert.deepEqual(errors, [])
})

test('an empty Coding tab waits for an explicit selection when a repository arrives', async (t) => {
  const relay = relayServer('pane-coding-empty', { built: true })
  const cwd = temporaryRepository(t)
  const browser = await chromium.launch()
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  const page = await browser.newPage({ viewport: { width: 880, height: 560 } })
  page.setDefaultTimeout(6000)
  await page.goto(url + '/#personal')
  await button(page, 'Open panes').click()
  await button(page, 'Open tab').click()
  await button(page.getByRole('region', { name: 'Pane 1', exact: true }), 'Coding').click()
  const coding = page.getByRole('region', { name: 'Coding', exact: true })
  await coding.getByText(/Open a repository or create a project/).waitFor()
  assert.equal(await coding.getByRole('combobox').count(), 0)
  const response = await fetch(url + '/api/action', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: url },
    body: JSON.stringify({ type: 'open', cwd, key: id() }),
  })
  const { result } = await response.json()
  assert.ok(result)
  await coding.getByText(/Choose a project above/).waitFor()
  const picker = coding.getByRole('combobox', { name: 'Coding project' })
  assert.equal(await picker.inputValue(), '')
  await page.evaluate(() => {
    const set = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('relay:pane-coding:')) throw new DOMException('Storage full', 'QuotaExceededError')
      return set.call(this, key, value)
    }
  })
  await picker.selectOption(result)
  await coding
    .getByRole('alert')
    .filter({ hasText: /selection couldn’t be saved/ })
    .waitFor()
  await coding.getByText(/No tasks yet/).waitFor()
  assert.equal(await picker.inputValue(), result)
})
