import { workspaceLink } from './helpers/workspace-nav.mjs'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { until } from './helpers/codex-loopback.mjs'
import { temporaryRepository } from './temporary-repository.mjs'
import test from 'node:test'
import { chromium } from 'playwright'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { reviewMissionSource } from '../server/github/mission-source.mjs'
import { Store, id, makeProject } from '../server/store.mjs'

// Put an older, completed issue run behind a same-goal one-stage run. Submitted
// order is the reverse of dispatch order and the original agent has gone.
async function history(t) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const project = makeProject('Orbit', '/fixture/orbit', 'main')
  project.paused = true
  project.workers = ['former', 'builder', 'tester'].map((name, skin) => ({
    id: name,
    name,
    skin,
    role: 'Engineer',
    chat: [],
  }))
  store.save(project)
  const relay = new Coordinator(store, new EventEmitter())
  const [p] = relay.projects
  const github = { repo: 'Orbit/Weather', kind: 'issue', number: 7 }
  const source = { github, stepId: 'build' }
  const stage = {
    worker: 'former',
    title: 'Private title',
    expected: 'Private criteria',
    files: 'private.ts',
    context: 'Private issue description',
    deps: [],
  }
  const launch = { type: 'launchMission', project: p.id, goal: 'Original release' }
  await relay.action({
    ...launch,
    key: id(),
    missionId: 'issue',
    source,
    turnLimit: 8,
    expectedGitHub: reviewMissionSource(p, source).scope,
    steps: [
      { ...stage, id: 'verify', deps: ['build'], codeDeps: ['build'] },
      { ...stage, id: 'build', review: true },
    ],
  })
  await relay.action({ ...launch, key: id(), missionId: 'later', steps: [{ ...stage, id: 'build' }] })
  for (const task of p.tasks)
    Object.assign(task, { status: 'completed', result: 'Private result', continuation: 'Private feedback' })
  p.workers[0].archived = true
  p.issues.push({
    id: 'approval',
    kind: 'review',
    task: 'mission:issue:build',
    worker: 'former',
    title: 'Private review',
    closed: 'Accept result',
    acceptance: { at: 1, decisions: [] },
  })
  store.save(p)
  return new Coordinator(store, new EventEmitter())
}

async function workspace(t, relay, actions) {
  const output = await workspaceBundle()
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({
    offline: true,
    serviceWorkers: 'block',
    viewport: { width: 1440, height: 900 },
  })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  t.after(() => assert.deepEqual(errors, []))
  await page.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.hostname !== 'relay.invalid') return route.abort()
    if (url.pathname === '/')
      return route.fulfill({
        contentType: 'text/html',
        body:
          '<!doctype html><style>' +
          output('.css') +
          '</style><div id="root"></div><script src="/app.js"></script>',
      })
    if (url.pathname === '/app.js')
      return route.fulfill({ contentType: 'text/javascript', body: output('.js') })
    if (url.pathname === '/relay.svg') return route.fulfill({ status: 204 })
    if (url.pathname === '/api/state') return route.fulfill({ json: relay.snapshot() })
    if (url.pathname === '/api/action') {
      const action = request.postDataJSON()
      actions.push(action)
      if (action.type === 'launchMission')
        return route.fulfill({ json: { result: await relay.action(action) } })
    }
    errors.push(url.pathname)
    return route.abort()
  })
  await page.addInitScript(() => {
    window.EventSource = class {
      set onmessage(handler) {
        fetch('/api/state')
          .then((r) => r.text())
          .then((data) => handler({ data }))
      }
      close() {}
    }
  })
  await page.goto('https://relay.invalid/')
  return page
}

test('reuse a prior issue layout separately, resume it and launch only the newly entered work', async (t) => {
  const relay = await history(t)
  const [p] = relay.projects
  const original = structuredClone({ runs: p.missions, tasks: p.tasks, issues: p.issues })
  const actions = []
  let page
  try {
    page = await workspace(t, relay, actions)
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for stage reuse tests')
  }
  const button = (name) => page.getByRole('button', { name, exact: true })
  const field = (name) => page.locator('[name="' + name + '"]:visible')
  const picker = page.locator('.ms-picker select:visible')
  const open = async () =>
    (await workspaceLink(page, 'Missions')).and(page.getByTitle('Missions in Orbit')).click()
  const drafts = () =>
    page.evaluate(() =>
      Object.fromEntries(Object.entries(localStorage).filter(([k]) => k.startsWith('relay:missions:'))),
    )
  await open()
  await picker.waitFor()
  assert.equal(await button('Reuse stage layout').count(), 0)
  await button('Plan').click()
  await field('goal').fill('Keep my unrelated plan')
  await field('title').fill('Unfinished work')
  const manual = 'relay:missions:draft:' + p.id
  const layout = 'relay:missions:layout:' + JSON.stringify([p.id, 'issue'])
  const before = await drafts()
  const independent = JSON.parse(before[manual])
  assert.equal(independent.goal, 'Keep my unrelated plan')
  await button('Progress (2)').click()
  await picker.selectOption('issue')
  await button('Open GitHub item').waitFor()
  await button('Reuse stage layout').click()
  await button('Create separate draft').waitFor()
  const preview = page.getByRole('region', { name: 'Layout review' })
  const rows = preview.getByRole('listitem')
  assert.match(await rows.nth(0).innerText(), /Stage 1.*After 2.*Code required from 2/is)
  assert.match(await rows.nth(1).innerText(), /Stage 2.*No prerequisites.*Review required/is)
  assert.match(await preview.innerText(), /approvals.*turn limit/i)
  await button('Back to progress').click()
  assert.deepEqual(await drafts(), before)
  await button('Reuse stage layout').click()
  await button('Create separate draft').click()
  const launch = button('Launch mission')
  assert.ok(await launch.isDisabled())
  for (const name of ['goal', 'turnLimit', 'worker', 'title', 'expected', 'files', 'context'])
    assert.equal(await field(name).inputValue(), '')
  assert.ok(await page.getByLabel('Require code from Stage 2').isChecked())
  const review = page.getByLabel('Require my review before completion')
  assert.equal(await review.isChecked(), false)
  await field('goal').fill('New release')
  await field('title').fill('Test the release')
  await field('worker').selectOption('tester')
  await page.getByTitle('Stage 2', { exact: true }).click()
  assert.ok(await review.isChecked())
  assert.equal(await field('worker').inputValue(), '')
  assert.equal(await field('title').inputValue(), '')
  await field('title').fill('Build the release')
  await field('worker').selectOption('builder')
  assert.ok(await launch.isEnabled())
  const saved = await drafts()
  const copy = JSON.parse(saved[layout])
  assert.equal(saved[manual], before[manual])
  assert.doesNotMatch(JSON.stringify(saved), /private|former|Orbit\/Weather/i)
  await page.reload()
  await open()
  await picker.selectOption('issue')
  await button('Reuse stage layout').click()
  await button('Resume draft').click()
  assert.equal(await field('goal').inputValue(), 'New release')
  assert.deepEqual(await drafts(), saved)
  assert.deepEqual(actions, [])
  const expectedOwners = relay
    .snapshot()
    .projects[0].workers.filter((w) => w.id === 'builder' || w.id === 'tester')
    .map((w) => ({ id: w.id, version: w.missionVersion }))
  await launch.click()
  await page.getByText('0 of 2 complete', { exact: true }).waitFor()
  assert.equal(actions.length, 1)
  const [request] = actions
  const [verify, build] = copy.steps
  const ids = [copy.missionId, verify.id, build.id]
  assert.equal(new Set(ids).size, 3)
  assert.ok(ids.every((id) => !['issue', 'later', 'verify', 'build', independent.missionId].includes(id)))
  const stage = (id, title, worker, review, deps = []) => ({
    id,
    title,
    worker,
    review,
    deps,
    codeDeps: deps,
    context: '',
    files: '',
    expected: '',
  })
  assert.deepEqual(request, {
    type: 'launchMission',
    key: request.key,
    project: p.id,
    missionId: copy.missionId,
    goal: 'New release',
    expectedOwners,
    steps: [
      stage(verify.id, 'Test the release', 'tester', false, [build.id]),
      stage(build.id, 'Build the release', 'builder', true),
    ],
  })
  const [run, ...runs] = p.missions
  assert.deepEqual({ runs, tasks: p.tasks.slice(0, -2), issues: p.issues }, original)
  assert.equal(await picker.inputValue(), run.id)
  assert.equal(run.id, request.missionId)
  assert.equal(run.source, undefined)
  assert.equal(run.turnLimit, undefined)
  const [testTask, buildTask] = run.steps.map((s) => p.tasks.find((task) => task.id === s.task))
  assert.deepEqual(testTask.codeDeps, [buildTask.id])
  assert.equal(testTask.worker, 'tester')
  assert.equal(buildTask.worker, 'builder')
  assert.ok([testTask, buildTask].every((task) => !task.github && !task.evidence && !task.result))
  const after = await drafts()
  assert.equal(after[manual], before[manual])
  assert.equal(after[layout], undefined)
})

test('save an accepted process without launching, then prepare another issue with new owners, decision and cap', async (t) => {
  const relay = await history(t)
  const [p] = relay.projects
  // The browser submits to a paused SQLite coordinator. Once its new
  // assignments are inspected, use scripted turns and real local Git.
  const cwd = (p.cwd = temporaryRepository(t))
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        ...args,
      ],
      {
        cwd,
        encoding: 'utf8',
        env: { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
      },
    ).trim()
  writeFileSync(join(cwd, 'relay.json'), JSON.stringify({ actions: { refunds: 'node refunds.cjs' } }))
  writeFileSync(
    join(cwd, 'refunds.cjs'),
    "require('node:assert/strict').equal(require('./count.cjs')(['one','one']),1)",
  )
  writeFileSync(join(cwd, 'count.cjs'), 'module.exports = ids => ids.length')
  git('add', '.')
  git('commit', '-qm', 'Original issue')
  const first = p.tasks.find((task) => task.id === 'mission:issue:build')
  const at = Date.now() - 1000
  first.attempts = [
    {
      id: 'private-attempt',
      turn: 'private-turn',
      worker: first.worker,
      accountId: 'old-account',
      status: 'completed',
      startedAt: at - 200,
      endedAt: at - 100,
    },
  ]
  first.decisionRefs = [{ id: 'private-decision', revision: 4 }]
  first.requireCheck = true
  Object.assign(p.issues[0], {
    at,
    turn: 'private-turn',
    acceptance: { at: at + 1, attempt: 'private-attempt', decisions: [] },
  })
  p.notes = [{ id: 'fresh', at, decision: true, revision: 7, text: 'Require receipts for refunds.' }]
  const actions = []
  let page
  try {
    page = await workspace(t, relay, actions)
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for process tests')
  }
  const button = (name) => page.getByRole('button', { name, exact: true })
  const field = (name) => page.locator('[name="' + name + '"]:visible')
  const picker = page.locator('.ms-picker select:visible')
  const open = async () =>
    (await workspaceLink(page, 'Missions')).and(page.getByTitle('Missions in Orbit')).click()
  const library = 'relay:missions:processes:' + p.id
  const saved = () => page.evaluate((key) => localStorage.getItem(key), library)
  await open()
  await picker.waitFor()
  assert.equal(await button('Save this process').count(), 0)
  await picker.selectOption('issue')
  await button('Save this process').click()
  await page.setViewportSize({ width: 320, height: 680 })
  const fits = () =>
    page
      .getByRole('region', { name: 'Mission processes' })
      .evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
  await page.getByLabel('Process name').fill('Repair and test')
  assert.ok(await fits())
  await page.getByLabel('Stage 1 goal').fill('Verify the fix')
  await page.getByLabel('Stage 2 goal').fill('Repair the bug')
  assert.equal(await page.getByLabel('Require review of stage 2').isDisabled(), true)
  await page.getByText(/Reconfigure checks for stage 2/).waitFor()
  await button('Save process').click()
  await button('Prepare new run').waitFor()
  assert.ok(await fits())
  await page.setViewportSize({ width: 1440, height: 900 })
  assert.deepEqual(actions, [])
  const savedText = await saved()
  assert.doesNotMatch(
    savedText,
    /private|former|Orbit|Weather|old-account|decisionRefs|turnLimit|approval|mission:issue/i,
  )
  await page.reload()
  await open()
  await button('Saved processes').click()
  await button('Prepare new run').click()
  const launch = button('Launch mission')
  assert.ok(await launch.isDisabled())
  for (const name of ['goal', 'worker', 'files', 'turnLimit', 'expected', 'context'])
    assert.equal(await field(name).inputValue(), '')
  assert.equal(await field('title').inputValue(), 'Verify the fix')
  assert.ok(await page.getByLabel('Require code from Stage 2').isChecked())
  await field('goal').fill('Issue #34 · Fix duplicate refunds')
  await field('worker').selectOption('tester')
  await page.getByTitle('Repair the bug', { exact: true }).click()
  await field('worker').selectOption('builder')
  assert.ok(await page.getByLabel('Require my review before completion').isDisabled())
  await field('title').fill('Prevent duplicate refunds')
  assert.ok(await launch.isDisabled())
  await field('turnLimit').fill('4')
  assert.ok(await launch.isDisabled())
  await button('Required decisions').click()
  await button('Review v7').click()
  await button('Require v7').click()
  await button('Done').click()
  assert.ok(await launch.isDisabled())
  await field('expected').fill('Run the refund test before accepting.')
  assert.ok(await launch.isEnabled())
  await button('Back to processes').click()
  await button('Resume process draft').click()
  assert.equal(await field('goal').inputValue(), 'Issue #34 · Fix duplicate refunds')
  assert.deepEqual(actions, [])
  await launch.click()
  await page.getByText('0 of 2 complete', { exact: true }).waitFor()
  assert.equal(actions.length, 1)
  const [request] = actions
  assert.equal(request.turnLimit, 4)
  assert.deepEqual(request.decisionRefs, [{ id: 'fresh', revision: 7 }])
  assert.deepEqual(
    request.steps.map((s) => s.worker),
    ['tester', 'builder'],
  )
  assert.deepEqual(request.steps[0].codeDeps, [request.steps[1].id])
  assert.equal(request.steps[1].review, true)
  assert.equal(request.steps[1].title, 'Prevent duplicate refunds')
  assert.doesNotMatch(
    JSON.stringify(request),
    /private|former|Orbit|Weather|old-account|approval|mission:issue/i,
  )
  assert.equal(request.source, undefined)
  assert.equal(await saved(), savedText)
  assert.equal(p.missions[0].turnLimit, 4)
  const next = p.missions[0].steps.map((s) => p.tasks.find((t) => t.id === s.task))
  assert.ok(next.every((t) => t.decisionRefs[0].id === 'fresh' && !t.attempts?.length))

  const starts = []
  Object.assign(relay.client, {
    signedIn: true,
    online: true,
    async rpc(method, args) {
      if (method === 'thread/start') return { thread: { id: id() } }
      if (method === 'turn/start') {
        starts.push(args)
        return { turn: { id: id() } }
      }
      return {}
    },
  })
  const worker = (name) => p.workers.find((w) => w.id === name)
  async function finish(name) {
    const w = worker(name)
    w.run.output = 'Refund test verified.'
    await relay.finish(p, w, { id: w.run.turn, status: 'completed' })
  }
  p.paused = false
  relay.pumpAll()
  await until(() => worker('builder').run?.turn, 'fresh builder turn')
  writeFileSync(join(cwd, 'count.cjs'), 'module.exports = ids => new Set(ids).size')
  git('commit', '-qam', 'Count each refund once')
  const revision = git('rev-parse', 'HEAD')
  await finish('builder')
  assert.equal(starts.length, 1)
  const review = p.issues.find((i) => i.task === next[1].id && i.kind === 'review')
  const ref = { task: next[1].id, finalReview: review.id, finalAttempt: next[1].attempts[0].id }
  const act = (type, data) => relay.action({ type, project: p.id, key: id(), ...data })
  const preview = await act('checkPreview', ref)
  const check = await act('runCheck', {
    ...ref,
    review: preview.review,
    fingerprint: preview.actions[0].fingerprint,
  })
  await until(() => review.checkRuns[0].status !== 'running', 'fresh local check')
  assert.equal(review.checkRuns[0].status, 'passed')
  assert.equal(review.checkRuns[0].revision, revision)
  await act('resolve', { id: review.id, answer: 'Accept result', finalCheck: check })
  await until(() => worker('tester').run?.turn, 'fresh tester turn')
  await finish('tester')
  assert.equal(starts.length, 2)
  assert.ok(next.every((t) => t.status === 'completed'))
  assert.deepEqual(next[0].attempts[0].verified, [{ task: next[1].id, revision }])
  assert.equal(review.acceptance.finalCheck, check)
  assert.deepEqual(
    review.acceptance.decisions.map((row) => row.id),
    ['fresh'],
  )
  assert.equal(await saved(), savedText)
})
