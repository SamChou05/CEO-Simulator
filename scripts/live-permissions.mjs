// Opt in to real Codex generation and a read-only public GitHub lookup.
// A separate dispatch trial runs a fixed no-tools assignment in a repository without a remote.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { button, poll } from '../test/helpers/loopback-host.mjs'
import { relayServer } from '../test/helpers/relay-server.mjs'

const dispatch = process.argv.length === 4 && process.argv[3] === '--dispatch'
if ((!dispatch && process.argv.length !== 3) || process.argv[2] !== '--live') {
  console.log(
    'Pass --live after building to spend up to six real Codex turns and read public GitHub issues using gh. Use --live --dispatch for just the agent and task trial with up to three design turns and one live assignment.',
  )
  process.exit(0)
}
const relay = relayServer('live-permissions', { built: true })
relay.env.CODEX_BIN = process.env.CODEX_BIN || 'codex'
relay.env.CODEX_HOME = process.env.CODEX_HOME || join(homedir(), '.codex')
if (!dispatch) relay.env.GH_CONFIG_DIR = process.env.GH_CONFIG_DIR || join(homedir(), '.config', 'gh')
const cwd = join(relay.home, 'Sample')
const original = 'COBALT-' + randomUUID().slice(0, 6)
const change = 'CHANGED-' + randomUUID().slice(0, 6)
const lens =
  'Build one JavaScript component under the main workspace header named Repository lens. Include three buttons named "Read status" to read status.txt, "Read diff" for Git changes to notes.txt, "List issues" for open GitHub issues and PRs. Display the returned file text or diff literally, or show "Items " followed by the actual number of GitHub items. On denial display "Denied". No made-up data. No other changes.'
const taskTitle = dispatch
  ? 'Reply with exactly RELAY_OK. Do not use tools or edit any files.'
  : 'Check sample notes'
const team =
  (dispatch ? 'Build' : 'Replace Repository lens with') +
  ' one JavaScript component under the main workspace header. Include a button named "Add reviewer" to launch a Codex agent named Iris with role Reviewer. Include a button named "Queue review" to create a task titled exactly "' +
  taskTitle +
  '" for Iris by her actual project agent ID after she exists. Disable queue until Iris exists. Show the last result. No other changes.'
let browser
try {
  // macOS gh uses HOME to find its keychain credentials even with GH_CONFIG_DIR.
  // Give only the real gh CLI its usual home. Relay and Git stay isolated.
  if (!dispatch && process.platform === 'darwin') {
    const bin = join(relay.home, 'bin')
    mkdirSync(bin)
    writeFileSync(
      join(bin, 'gh'),
      '#!/bin/sh\nexport HOME="$TRIAL_GH_HOME" PATH="$TRIAL_GH_PATH"\nexec gh "$@"\n',
      { mode: 0o700 },
    )
    relay.env.TRIAL_GH_HOME = homedir()
    relay.env.TRIAL_GH_PATH = relay.env.PATH
    relay.env.PATH = bin + ':' + relay.env.PATH
  }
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
  writeFileSync(join(cwd, 'status.txt'), original)
  writeFileSync(join(cwd, 'notes.txt'), 'before\n')
  git('add', '.')
  git('commit', '-qm', 'before')
  if (!dispatch) git('remote', 'add', 'origin', 'https://github.com/openai/codex.git')
  writeFileSync(join(cwd, 'notes.txt'), change + '\n')
  const origin = await relay.start()
  await poll(async () => {
    const s = await relay.state()
    return s.signedIn && s.online
  }, 'a signed-in Codex account')
  browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(12000)
  const current = async () => (await relay.state()).projects.find((p) => p.cwd === cwd)
  let turns = 0
  const calls = []
  let leaked = false
  await page.route('**/api/workspace-design', (route) => {
    const body = route.request().postData() || ''
    if ([cwd, original, change].some((s) => body.includes(s))) {
      leaked = true
      return route.abort()
    }
    if (++turns > 3) return route.abort()
    const { review, candidate, layout } = route.request().postDataJSON()
    console.log('Turn', turns, review ? 'review' : 'generate', 'layout', !!layout, 'render', !!candidate)
    return route.continue()
  })
  page.on('request', (req) => {
    if (req.url().endsWith('/api/component-action')) calls.push(req.postDataJSON().operation.kind)
  })
  page.on('response', async (res) => {
    if (res.url().endsWith('/api/workspace-design')) {
      const data = await res.json().catch(() => ({}))
      console.log(
        res.status(),
        data.error || data.review || data.design?.components?.map((c) => [c.permissions, c.checks?.length]),
      )
    }
  })
  await page.goto(origin)
  await page.locator('.side-bottom').getByText('Open repository').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByPlaceholder('~/Projects/my-app').fill(cwd)
  await button(dialog, 'Open repository').click()
  await button(page, 'More actions').waitFor()
  const project = (await current()).id
  const pause = await page.request.post(origin + '/api/action', {
    data: { type: 'pause', project, key: randomUUID(), paused: true, expectedRevision: 0 },
  })
  assert.ok(pause.ok(), await pause.text())
  await poll(async () => (await current()).paused, 'paused sample project')
  const ui = page.locator('.design-slot[data-location=workspace] .live-component')
  const keep = async () => {
    await button(page, 'Keep design').click()
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('relay:interface:v1')).current)
    assert.deepEqual(saved.rules, [], 'The requested component should leave host styling alone.')
    assert.deepEqual(saved.panels, [])
    assert.equal(saved.components.length, 1)
  }
  const generate = async (prompt) => {
    turns = 0
    await page.keyboard.press('ControlOrMeta+k')
    const search = page.getByRole('combobox', { name: 'Search workspace' })
    await search.fill('/ui ' + prompt)
    await search.press('Enter')
    await button(page, !dispatch && prompt === team ? 'Refine with Codex' : 'Generate with Codex').click()
    const open = button(page, 'View workspace')
    const error = page.locator('.workspace-prompt [role=alert]').first()
    await open.or(error).first().waitFor({ timeout: 940000 })
    assert.equal(leaked, false)
    if (!(await open.isVisible())) throw new Error(await error.innerText())
    await open.click()
  }
  const act = async (name, kind, allow) => {
    const count = calls.length
    await button(ui, name).click()
    const confirm = page.getByRole('dialog', { name: 'Allow component action?' })
    await confirm.waitFor()
    assert.equal(calls.length, count)
    const expected = {
      readFile: 'status.txt',
      gitDiff: 'notes.txt',
      githubIssues: 'github.com/openai/codex',
      launchAgent: 'Iris',
      createTask: taskTitle,
    }
    await confirm.getByText(expected[kind], { exact: true }).waitFor()
    if (!allow) {
      await button(confirm, 'Deny').click()
      await confirm.waitFor({ state: 'hidden' })
      assert.equal(calls.length, count)
      return
    }
    const response = page.waitForResponse((r) => r.url().endsWith('/api/component-action'))
    await button(confirm, 'Allow once').click()
    const res = await response
    assert.deepEqual(calls.slice(count), [kind])
    const body = await res.json()
    assert.ok(res.ok(), body.error)
    console.log('Allowed once:', kind)
    return body.result
  }
  if (!dispatch) {
    await generate(lens)
    await button(ui, 'Read status').click()
    await ui.locator('.component-receipt').filter({ hasText: 'Keep this design to request access' }).waitFor()
    assert.equal(calls.length, 0)
    await keep()
    await act('Read status', 'readFile', false)
    await ui
      .getByText(/Denied/)
      .first()
      .waitFor()
    assert.equal((await act('Read status', 'readFile', true)).text, original)
    await ui.getByText(original).waitFor()
    await page.reload()
    await button(ui, 'Read status').waitFor()
    assert.ok(!(await page.evaluate(() => JSON.stringify(localStorage))).includes(original))
    assert.ok(!(await ui.innerText()).includes(original))
    assert.ok((await act('Read diff', 'gitDiff', true)).diff.includes(change))
    await ui.getByText(change).waitFor()
    await act('List issues', 'githubIssues', false)
    const issues = await act('List issues', 'githubIssues', true)
    assert.equal(issues.repo.toLowerCase(), 'openai/codex')
    await ui.getByText('Items ' + issues.items.length).waitFor()
    console.log('Verified live reads, preview, denial and private state.')
  }
  await generate(team)
  await keep()
  await button(ui, 'Add reviewer').waitFor()
  assert.ok(await button(ui, 'Queue review').isDisabled())
  await act('Add reviewer', 'launchAgent', false)
  assert.equal((await current()).workers.length, 0)
  const { worker } = await act('Add reviewer', 'launchAgent', true)
  await poll(async () => (await current()).workers.some((w) => w.name === 'Iris' && w.id === worker), 'Iris')
  await act('Queue review', 'createTask', false)
  assert.equal((await current()).tasks.length, 0)
  assert.ok((await current()).paused)
  const { task } = await act('Queue review', 'createTask', true)
  const p = await current()
  assert.ok(p.paused)
  assert.equal(p.workers.length, 1)
  assert.equal(p.tasks.length, 1)
  assert.equal(p.tasks[0].id, task)
  assert.equal(p.tasks[0].worker, worker)
  assert.equal(p.tasks[0].title, taskTitle)
  assert.equal(p.tasks[0].status, 'queued')
  if (dispatch) {
    assert.deepEqual(calls, ['launchAgent', 'createTask'])
    assert.equal(p.workers[0].role, 'Reviewer')
    const resume = await page.request.post(origin + '/api/action', {
      data: { type: 'pause', project, key: randomUUID(), paused: false, expectedRevision: p.queueRevision },
    })
    assert.ok(resume.ok(), await resume.text())
    console.log('Resumed the sample queue for the verified assignment.')
    const deadline = Date.now() + 180000
    for (;;) {
      const snapshot = await current()
      const job = snapshot.tasks[0]
      if (job.status === 'completed') {
        assert.match(job.result || '', /RELAY_OK/)
        assert.equal(snapshot.tasks.length, 1)
        console.log('Verified a completed live Codex assignment and reply.')
        break
      }
      if (Date.now() > deadline || ['failed', 'interrupted', 'blocked', 'cancelled'].includes(job.status)) {
        throw new Error(
          'Live assignment ' +
            job.status +
            ' (' +
            snapshot.issues
              .filter((i) => !i.closed)
              .map((i) => i.kind)
              .join(', ') +
            ')',
        )
      }
      await delay(300)
    }
  } else {
    assert.deepEqual(calls, ['readFile', 'gitDiff', 'githubIssues', 'launchAgent', 'createTask'])
    console.log('Passed all five live operations. One agent and one queued task. No task dispatched.')
  }
} finally {
  await relay.cleanup(browser)
}
