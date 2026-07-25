// Run with node test/checks-flow.mjs for Vite, or --built for the existing dist.
// Only the synthetic actions committed below may run. The provider stays offline.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const relay = relayServer('checks-flow')
const repo = join(relay.home, 'Wildflower')
const goal = 'Review the spring planting plan'
// Keep the launch log outside the clean Git checkout. Split the output strings
// so they can be distinguished from the command text in the review.
const actions = {
  test: "printf p >> ../starts; printf 'fixture-%s' passed",
  fail: "printf f >> ../starts; printf 'fixture-%s' failed >&2; exit 7",
  hold: 'printf h >> ../starts; exec sleep 20',
}
const trace = join(relay.home, 'starts')
const starts = () => (existsSync(trace) ? readFileSync(trace, 'utf8') : '')
const errors = []
const runRequests = []
let browser, page, modal, checks, history, project, worker, revision

async function start() {
  const git = (...args) =>
    execFileSync(
      'git',
      ['-C', repo, '-c', 'user.name=Fixture', '-c', 'user.email=tests@example.org', ...args],
      { env: relay.env, encoding: 'utf8' },
    )
  execFileSync('git', ['init', '-q', '--template=', '-b', 'main', repo], { env: relay.env })
  writeFileSync(
    join(repo, 'relay.json'),
    JSON.stringify({
      version: 1,
      actions: {
        ...actions,
        service: { purpose: 'dev', command: 'echo development' },
        test: { purpose: 'check', command: actions.test, description: 'Check the planting plan' },
      },
    }),
  )
  git('add', 'relay.json')
  git('commit', '-qm', 'Synthetic checks')
  revision = git('rev-parse', 'HEAD').trim()
  const url = await relay.start()
  browser = await chromium.launch()
  page = await browser.newPage({ viewport: { width: 1366, height: 850 } })
  page.setDefaultTimeout(8000)
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('request', (request) => {
    if (request.url() !== url + '/api/action') return
    const payload = request.postDataJSON()
    if (payload.type === 'runCheck') runRequests.push(payload.task)
  })
  await page.route(
    (address) => address.protocol.startsWith('http') && address.origin !== url,
    (route) => {
      errors.push('Unexpected request to ' + new URL(route.request().url()).origin)
      return route.abort()
    },
  )
  // Seed the project and agent only. All task and check actions use the UI.
  async function seed(type, data) {
    const response = await page.request.post(url + '/api/action', {
      data: { type, project, key: crypto.randomUUID(), ...data },
    })
    const body = await response.json()
    assert.ok(response.ok(), body.error)
    return body.result
  }
  project = await seed('open', { cwd: repo })
  worker = await seed('worker', { name: 'Fern', role: 'Reviewer', isolated: false })
  modal = page.getByRole('dialog')
  checks = modal.getByRole('region', { name: 'Task checks' })
  history = checks.getByRole('region', { name: 'Check run history' })
  await page.goto(url)
  await page.locator('.project-name').filter({ hasText: 'Wildflower' }).click()
}

const button = (name, scope = checks) => scope.getByRole('button', { name, exact: true })
async function assignment(status, expectedStarts) {
  const state = await relay.state()
  assert.equal(state.online, false)
  const p = state.projects.find((item) => item.id === project)
  assert.equal(p.tasks.length, 1)
  const [task] = p.tasks
  assert.equal(task.title, goal)
  assert.equal(task.worker, worker)
  assert.equal(task.requireCheck, true)
  assert.equal(task.status, status)
  const needsCheck = status === 'waiting' && task.checkRuns?.at(-1)?.status !== 'running'
  assert.equal(
    p.issues.some((i) => i.kind === 'check' && i.task === task.id),
    needsCheck,
  )
  assert.ok(!p.workers[0].run && !task.attempts?.length, 'A check must not start an offline provider turn')
  assert.equal(starts(), expectedStarts, 'Only explicit Run check clicks may execute commands')
  assert.deepEqual(runRequests, Array(expectedStarts.length).fill(task.id))
  assert.equal(task.checkRuns?.length ?? 0, expectedStarts.length)
  assert.doesNotMatch(JSON.stringify(p), /fixture-(passed|failed)/, 'Raw output leaked into project state')
  return task
}

async function openTask(from = 'Tasks') {
  await page.getByRole('heading', { name: 'Wildflower', exact: true }).waitFor()
  const show = button('Show sidebar', page)
  if (await show.isVisible()) await show.click()
  await button(from === 'Inbox' ? /^Inbox\b/ : 'Tasks', page.getByRole('navigation')).click()
  const row = page.getByRole('main').getByRole('button').filter({ hasText: goal })
  if (from === 'Inbox') await row.getByText(/Check required/).waitFor()
  await row.click()
  await modal.getByText(goal, { exact: true }).waitFor()
  await checks.waitFor()
}

async function review(name, expectedStarts) {
  await button('Review checks').click()
  const select = checks.getByRole('combobox', { name: 'Check to run' })
  assert.equal(await select.inputValue(), '')
  assert.equal(await button('Run check').count(), 0)
  assert.equal(await select.locator('option').filter({ hasText: 'service' }).count(), 0)
  assert.equal(await select.locator('optgroup[label="Checks · relay.json"] option').count(), 1)
  await select.selectOption({ label: name + ' · relay.json' })
  if (name === 'test') await checks.getByText('Check the planting plan', { exact: true }).waitFor()
  await checks.getByText(actions[name], { exact: true }).waitFor()
  const scope = checks.locator('dl').first()
  for (const value of [repo, 'main', revision, 'Fern'])
    await scope.getByText(value, { exact: true }).waitFor()
  await checks.getByText(/runs on your host/i).waitFor()
  await assignment('waiting', expectedStarts)
  await checkWidth()
}

async function checkWidth() {
  for (const region of [modal, checks])
    assert.ok(
      await region.evaluate((el) => {
        const { left, right } = el.getBoundingClientRect()
        return left >= -1 && right <= window.innerWidth + 1 && el.scrollWidth <= el.clientWidth + 1
      }),
      'Task checks overflow the viewport',
    )
}

async function evidence(name, status, expectedStarts, receipt) {
  const latest = history.locator('details').first()
  await latest.getByText(status, { exact: true }).click()
  const passed = status === 'Passed'
  await modal.getByText(passed ? /^queued$/i : /^waiting$/i).waitFor()
  const task = await assignment(passed ? 'queued' : 'waiting', expectedStarts)
  const run = task.checkRuns.at(-1)
  assert.equal(run.status, status.toLowerCase())
  assert.equal(run.source, 'relay.json')
  assert.equal(run.name, name)
  assert.equal(run.worker, worker)
  assert.equal(run.cwd, repo)
  assert.equal(run.branch, 'main')
  assert.equal(run.revision, revision)
  assert.ok(run.id && run.endedAt >= run.startedAt)
  for (const value of [run.id, revision, repo]) await latest.getByText(value, { exact: true }).waitFor()
  if (receipt) {
    const { stream, output, code } = receipt
    const digest = createHash('sha256').update(output).digest('hex')
    assert.equal(run.code, code)
    assert.deepEqual(run[stream], { bytes: Buffer.byteLength(output), digest })
    await latest.getByText(String(code), { exact: true }).waitFor()
    await latest.getByText(digest, { exact: true }).waitFor()
  }
  assert.doesNotMatch(await history.innerText(), /fixture-(passed|failed)/)
  assert.equal(await button('Run check').count(), 0)
  await checkWidth()
  return task
}

try {
  await start()
  await button('New task', page.locator('header')).click()
  await modal.locator('[name=title]').fill(goal)
  const gate = modal.getByRole('checkbox', { name: 'Require a passing check before starting' })
  assert.equal(await gate.isChecked(), false)
  await gate.check()
  await button('Assign task', modal).click()
  await modal.waitFor({ state: 'hidden' })
  const created = await assignment('waiting', '')
  await openTask()
  await modal.getByText(/^waiting$/i).waitFor()
  await review('test', '')
  await button('Close review').click()
  await review('test', '')

  // Reloading an open review must leave the task waiting for explicit approval.
  await page.setViewportSize({ width: 375, height: 760 })
  await page.reload()
  await openTask('Inbox')
  assert.equal(await button('Run check').count(), 0)
  await review('fail', '')
  await button('Run check').click()
  await evidence('fail', 'Failed', 'f', { code: 7, stream: 'stderr', output: 'fixture-failed' })

  await review('hold', 'f')
  await button('Run check').click()
  await button('Stop check').waitFor()
  await history.getByText('Running', { exact: true }).waitFor()
  // Wait for the shell itself, not just the persisted running record.
  for (let i = 0; i < 200 && starts() === 'f'; i++) await delay(25)
  const running = await assignment('waiting', 'fh')
  assert.equal(running.checkRuns.at(-1).status, 'running')
  await button('Stop check').click()
  const stopped = await evidence('hold', 'Cancelled', 'fh')
  assert.equal(stopped.checkRuns.at(-1).id, running.checkRuns.at(-1).id)

  await review('test', 'fh')
  await button('Run check').click()
  const receipt = { code: 0, stream: 'stdout', output: 'fixture-passed' }
  const passed = await evidence('test', 'Passed', 'fhp', receipt)
  assert.equal(passed.id, created.id)
  await relay.restart(page)
  await openTask()
  const restored = await evidence('test', 'Passed', 'fhp', receipt)
  assert.equal(restored.id, created.id)
  assert.deepEqual(restored.checkRuns, passed.checkRuns)
  await history.getByText('Earlier runs (2)').click()
  await history.getByText('Failed', { exact: true }).waitFor()
  await history.getByText('Cancelled', { exact: true }).waitFor()
  assert.deepEqual(errors, [])
  console.log(
    'Passed task and Inbox check review, failure, cancellation, offline queue, evidence and restart.',
  )
} catch (error) {
  const text = await page
    ?.locator('body')
    .innerText({ timeout: 500 })
    .catch(() => '')
  console.error(errors, text?.slice(-1000), relay.log.slice(-1000))
  throw error
} finally {
  await relay.cleanup(browser)
}
