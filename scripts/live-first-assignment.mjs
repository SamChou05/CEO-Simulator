// An opt-in production browser trial. The provider sees the disposable
// checkout and the visible suite only. Keep the independent suite outside it.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { chromium } from 'playwright'
import { button, poll } from '../test/helpers/loopback-host.mjs'
import { relayServer } from '../test/helpers/relay-server.mjs'
import { codingCases, grade } from './coding-cases.mjs'

if (process.argv.length !== 3 || process.argv[2] !== '--live') {
  console.log('Build Relay and pass --live for one Default Codex task in a disposable Git repository.')
  process.exit(0)
}

const { file, source, title, test, check } = codingCases.find((entry) => entry.name === 'solo')
const expected =
  'Edit only ' +
  file +
  '. Run node --test visible.test.mjs. Summarize the changes and tests. Leave the fix uncommitted.'
const relay = relayServer('first-assignment-live', { built: true })
const cwd = join(relay.home, 'fixture')
const git = (...args) => execFileSync('git', args, { cwd, env: relay.env, encoding: 'utf8' }).trim()
const errors = []
const actions = []
let browser
try {
  mkdirSync(cwd)
  git('init', '-q', '-b', 'main', '--template=')
  writeFileSync(join(cwd, file), source)
  writeFileSync(join(cwd, 'visible.test.mjs'), test)
  git('add', '--', file, 'visible.test.mjs')
  git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.org', 'commit', '-qm', 'Initial report')
  const original = git('rev-parse', 'HEAD')
  const suites = [test, check]
  const before = suites.map((s) => grade(file, source, s))
  assert.ok(before.every((result) => !result.ok))

  relay.env.CODEX_BIN = process.env.CODEX_BIN || 'codex'
  relay.env.CODEX_HOME = process.env.CODEX_HOME || join(homedir(), '.codex')
  const url = await relay.start()
  await poll(async () => {
    const state = await relay.state()
    return state.online && state.signedIn && !state.accountChanged
  }, 'Default Codex sign-in')
  const current = async () => (await relay.state()).projects.find((project) => project.cwd === cwd)
  browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 840, height: 560 } })
  page.setDefaultTimeout(10000)
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('request', (request) => {
    if (request.url() === url + '/api/action') actions.push(request.postDataJSON().type)
  })
  await page.goto(url)
  await button(page, 'Show sidebar').click()
  await button(page.locator('.side-bottom'), 'Open repository').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Repository path').fill(cwd)
  await button(dialog, 'Open repository').click()
  await page.getByRole('textbox', { name: 'First assignment' }).fill(title)
  const review = page.getByRole('checkbox', { name: 'Review result' })
  assert.equal(await review.isChecked(), false)
  await review.press('Space')
  const field = page.getByRole('textbox', { name: 'Expected result' })
  await field.waitFor()
  assert.ok(await field.evaluate((el) => el === document.activeElement))
  await page.keyboard.type(expected)
  assert.equal(await field.inputValue(), expected)
  await page.keyboard.press('Control+Enter')
  await poll(async () => (await current())?.tasks.length, 'assignment')
  console.log('Submitted a keyboard assignment with expected result.')
  const deadline = Date.now() + 240000
  let pending
  while (!pending && Date.now() < deadline) {
    const project = await current()
    assert.equal(project.tasks.length, 1)
    const [task] = project.tasks
    assert.equal(task.expected, expected)
    assert.ok(task.review)
    for (const issue of project.issues.filter((i) => !i.closed)) {
      if (issue.kind !== 'review') throw Error('Trial needs attention: ' + issue.kind)
      assert.equal(issue.task, task.id)
      pending = issue
    }
    if (!pending) await wait(400)
  }
  assert.ok(pending, 'No review reached the inbox')
  assert.equal(git('rev-parse', 'HEAD'), original)
  assert.deepEqual(readdirSync(cwd).sort(), ['.git', file, 'visible.test.mjs'].sort())
  assert.equal(git('status', '--porcelain'), 'M ' + file)
  const path = join(cwd, file)
  const stat = lstatSync(path)
  assert.ok(stat.isFile() && stat.nlink === 1 && stat.size < 65536)
  const code = readFileSync(path, 'utf8')
  const after = suites.map((s) => grade(file, code, s))
  console.log(JSON.stringify({ before, after }))
  assert.ok(after.every((result, i) => result.ok && result.tests === before[i].tests))

  await relay.restart(page)
  const saved = await current()
  const [task] = saved.tasks
  assert.equal(saved.tasks.length, 1)
  assert.equal(task.attempts.length, 1)
  assert.equal(task.attempts[0].after.dirty, true)
  assert.ok(saved.issues.some((i) => i.id === pending.id && !i.closed && !i.acceptance))
  assert.equal(readFileSync(path, 'utf8'), code)
  await button(page, 'Show sidebar').click()
  await page
    .locator('nav')
    .getByRole('button', { name: /^(Repository inbox|Inbox)/ })
    .click()
  await page.locator('.decision-row').filter({ hasText: pending.title }).click()
  await dialog.getByRole('textbox', { name: 'Request changes' }).waitFor()
  assert.equal(await button(dialog, 'Verify final revision').count(), 0)
  await dialog.getByText(/A final check needs a clean commit/).waitFor()
  assert.deepEqual(
    actions.filter((type) => ['startFirstTask', 'runCheck', 'resolve'].includes(type)),
    ['startFirstTask'],
  )
  assert.deepEqual(errors, [])
  console.log('One live change survived restart with the review still open. No acceptance or publication.')
} finally {
  await relay.cleanup(browser)
}
