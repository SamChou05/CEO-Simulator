import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { chromium } from 'playwright'
import { assignmentVersion } from '../server/assignment-version.mjs'
import { newTask } from '../server/assignments.mjs'
import { makeProject, Store } from '../server/store.mjs'
import { until } from './helpers/codex-loopback.mjs'
import { relayServer } from './helpers/relay-server.mjs'

const title = 'Check the session lifetime'
const goal = 'Update the client expiry hint'
const expected = 'Show the time left in minutes'
const prefix = 'PRIVATE preface 🔒\r\n'
const excerpt = 'Sessions last 15 minutes ⏱️'
const decision = 'Use UTC for expiry checks'
const result = prefix + excerpt + '\r\nPRIVATE appendix'

// Repeat names and all local IDs. The intended recipient is the second agent
// in the second project, with a worktree separate from the project root.
function seed(app, ready) {
  const store = new Store(app.db)
  try {
    for (const id of ['other', 'client', 'api']) {
      const p = makeProject('Atlas', join(app.home, id), 'main')
      p.id = id
      p.paused = true
      mkdirSync(p.cwd)
      const ari = { id: 'ari', name: 'Ari', role: 'Engineer', skin: 0, chat: [] }
      if (id === 'client') {
        ari.cwd = join(app.home, 'client-worktree')
        mkdirSync(ari.cwd)
        p.notes.push({ id: 'expiry', decision: true, revision: 2, text: decision, at: 1 })
        if (ready)
          p.messages.push({
            id: 'later',
            from: 'cal',
            to: 'ari',
            kind: 'message',
            state: 'sent',
            text: 'Deferred design note',
            defer: true,
            at: 2,
          })
      }
      p.workers.push({ id: 'cal', name: 'Cal', role: 'Designer', skin: 1, chat: [] }, ari)
      const task = newTask(p, ari, { key: 'job', title: id === 'api' ? title : 'Previous work' })
      p.tasks.push({
        ...task,
        status: 'completed',
        result: id === 'api' ? result : 'Unrelated result',
        attempts: [
          {
            id: 'attempt',
            worker: ari.id,
            turn: 'turn-' + id,
            cwd: ari.cwd || p.cwd,
            status: 'completed',
            startedAt: task.at,
            endedAt: task.at,
          },
        ],
      })
      store.save(p)
    }
  } finally {
    store.close()
  }
}

function stored(app) {
  const db = new DatabaseSync(app.db, { readOnly: true })
  try {
    const projects = db.prepare('SELECT id, data FROM projects').all()
    const history = db.prepare('SELECT project, event FROM history').all()
    return {
      ...Object.fromEntries(projects.map((row) => [row.id, JSON.parse(row.data)])),
      history: history.map((row) => ({ project: row.project, ...JSON.parse(row.event) })),
    }
  } finally {
    db.close()
  }
}

const dialog = (page) => page.getByRole('dialog')
const button = (page, name) => dialog(page).getByRole('button', { name, exact: typeof name === 'string' })
const heading = (page, name) => dialog(page).getByRole('heading', { name, exact: true }).waitFor()
const send = (req) => req.url().endsWith('/api/action') && req.postDataJSON().type === 'sendResult'

async function openTask(page, name) {
  // The header can render before the workspace shortcut effect is installed.
  await page.getByRole('button', { name: /^Quick search/ }).click()
  await page.getByRole('combobox', { name: 'Search workspace' }).fill(name)
  await page.getByRole('option', { name: new RegExp('^' + name) }).click()
  await heading(page, name)
}

async function review(page, url, { api, client }) {
  await page.goto(url)
  await openTask(page, title)
  await button(page, 'Send to another project').click()
  const field = (name) =>
    dialog(page).getByRole(name.startsWith('Destination') ? 'combobox' : 'textbox', { name, exact: true })
  await field('Source result').evaluate((el, text) => {
    const start = el.value.indexOf(text)
    el.setSelectionRange(start, start + text.length)
  }, excerpt)
  await button(page, 'Use selection').click()
  await field('Destination project').selectOption({ label: 'Atlas · ' + client.cwd })
  await field('Destination agent').selectOption({ label: 'Ari · ' + client.workers[1].cwd })
  await field('Goal').fill(goal)
  await field('Expected result').fill(expected)
  await button(page, 'Review assignment').click()
  await button(page, 'Assign task').waitFor()
  const preview = await dialog(page).innerText()
  for (const text of [api.cwd, client.cwd, 'Worktree · ' + client.workers[1].cwd, excerpt])
    assert.ok(preview.split('\n').includes(text), 'Missing from review ' + text)
  assert.doesNotMatch(preview, /PRIVATE/)
}

async function followLinks(page, { api, client }) {
  await heading(page, goal)
  const incoming = dialog(page).getByRole('region', { name: 'Result from another project' })
  await incoming.getByText('Result excerpt', { exact: true }).click()
  assert.equal(await incoming.locator('code').textContent(), excerpt)
  const original = button(page, /^Open original task/)
  assert.ok((await original.innerText()).includes(api.cwd))
  await original.click()
  await heading(page, title)
  const outgoing = button(page, /^Open destination task/)
  assert.ok((await outgoing.innerText()).includes(client.cwd))
  await outgoing.click()
  await heading(page, goal)
  await page.keyboard.press('Escape')
  await dialog(page).waitFor({ state: 'hidden' })
}

test('result stays bound to one recipient across tabs and restart', { timeout: 60000 }, (t) =>
  exercise(t, { limit: false, ready: true }),
)
test('result limits messages to reviewed IDs across tabs and restart', { timeout: 60000 }, (t) =>
  exercise(t, { limit: true, ready: true }),
)
test('result skips deferred messages when the reviewed queue is empty', { timeout: 60000 }, (t) =>
  exercise(t, { limit: true, ready: false }),
)

async function exercise(t, { limit, ready }) {
  const app = relayServer('result-http')
  let browser
  t.after(() => app.cleanup(browser))
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium to run the HTTP result test')
  }
  seed(app, ready)
  const url = await app.start()
  const before = stored(app)
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 } })
  context.setDefaultTimeout(12000)
  const page = await context.newPage()
  const stale = await context.newPage()
  // Delay the sender's real SSE frames without fabricating any state. The
  // other tab continues to receive the Coordinator's stream normally.
  await delayUpdates(page)
  const errors = []
  for (const tab of [page, stale]) tab.on('pageerror', (e) => errors.push(e.message))
  await Promise.all([page, stale].map((tab) => review(tab, url, before)))

  // Inspect only in the sending tab. Closing the preview keeps that review binding.
  const summary = dialog(page).getByText('Destination context', { exact: true })
  await summary.click()
  const preview = dialog(page).getByRole('region', { name: 'Destination context' })
  const count = ready ? '1 deferred message ready' : '0 deferred messages ready'
  for (const text of ['Brief v1', 'Decision · v2', decision, count])
    await preview.getByText(text, { exact: true }).waitFor()
  assert.doesNotMatch(await preview.innerText(), /Deferred design note/)
  const checkbox = preview.getByRole('checkbox', { name: 'Limit to current messages', exact: true })
  assert.equal(await checkbox.isChecked(), false)
  if (limit) await checkbox.check()
  await summary.click()
  await preview.waitFor({ state: 'hidden' })

  // Hold only the second tab's POST. Both confirmations were reviewed against
  // the same empty history and both go through Relay's actual HTTP handler.
  const release = Promise.withResolvers()
  await stale.route('**/api/action', async (route) => {
    if (send(route.request())) await release.promise
    await route.continue()
  })
  const [held] = await Promise.all([stale.waitForRequest(send), button(stale, 'Assign task').click()])
  await page.evaluate(() => {
    window.holdUpdates = true
  })
  await page.route('**/api/state', (route) => route.abort(), { times: 1 })
  const [response] = await Promise.all([
    page.waitForResponse((r) => send(r.request())),
    button(page, 'Assign task').click(),
  ])
  const payload = response.request().postDataJSON()
  assert.equal(Object.hasOwn(held.postDataJSON(), 'expectedContext'), false)
  assert.equal(Object.hasOwn(held.postDataJSON(), 'limitDeferred'), false)
  if (limit) assert.equal(payload.limitDeferred, true)
  else assert.equal(Object.hasOwn(payload, 'limitDeferred'), false)
  const reviewed = {
    receipt: { revision: 1, decisions: [{ id: 'expiry', revision: 2 }] },
    brief: { ...before.client.brief, decisions: [decision] },
    messages: ready ? ['later'] : [],
  }
  assert.equal(payload.expectedContext, createHash('sha256').update(JSON.stringify(reviewed)).digest('hex'))
  assert.doesNotMatch(JSON.stringify(payload), /Use UTC|Deferred design note|later/)
  assert.notEqual(held.postDataJSON().intent, payload.intent)
  assert.deepEqual(held.postDataJSON().prior, [])
  assert.equal(response.status(), 200)
  const { result: receipt } = await response.json()
  assert.equal(receipt.project, 'client')
  const saved = button(page, 'Open assigned task')
  const waiting = dialog(page).getByText(/Waiting for task details/)
  await waiting.waitFor()
  assert.ok(await saved.isDisabled())
  assert.ok((await dialog(page).innerText()).includes(receipt.task))
  await page.waitForFunction(() => !!window.resumeUpdates)
  await page.evaluate(() => window.resumeUpdates())
  await waiting.waitFor({ state: 'hidden' })
  assert.ok(await saved.isEnabled())
  const rejected = stale.waitForResponse((r) => send(r.request()))
  release.resolve()
  const failure = await rejected
  assert.equal(failure.status(), 400)
  assert.match((await failure.json()).error, /Prior assignments changed/)
  await button(stale, 'Review assignment').click({ timeout: 3500 })
  await button(stale, 'Assign again').waitFor()
  await dialog(stale).getByRole('alert').getByText(receipt.task, { exact: true }).waitFor()
  await stale.close()

  await saved.click()
  await followLinks(page, before)
  // The same intent must recover its receipt with a fresh HTTP key, even
  // after the Coordinator loses its in-memory state.
  await app.restart(page)
  const retry = await context.request.post(url + '/api/action', { data: { ...payload, key: randomUUID() } })
  assert.equal(retry.status(), 200)
  assert.deepEqual(await retry.json(), { result: receipt })
  await page.reload()
  await openTask(page, goal)
  await followLinks(page, before)

  const after = stored(app)
  assert.deepEqual(after.api, before.api)
  assert.deepEqual(after.other, before.other)
  assert.deepEqual(after.client.tasks.slice(0, -1), before.client.tasks)
  const task = after.client.tasks.at(-1)
  assert.equal(task.id, receipt.task)
  assert.equal(task.worker, 'ari')
  assert.equal(task.handoff.to, 'ari')
  assert.equal(task.handoff.intent, payload.intent)
  assert.deepEqual(task.handoff.source, {
    project: 'api',
    task: 'job',
    worker: 'ari',
    attempt: 'attempt',
    version: assignmentVersion(before.api.tasks[0]),
    digest: createHash('sha256').update(JSON.stringify(result)).digest('hex'),
    start: prefix.length,
    end: prefix.length + excerpt.length,
  })
  const fields = [
    task.handoff.source,
    'client',
    'ari',
    goal,
    expected,
    true,
    [],
    payload.expectedOwner,
    payload.expectedContext,
  ]
  if (limit) fields.push(true)
  assert.equal(task.handoff.hash, createHash('sha256').update(JSON.stringify(fields)).digest('hex'))
  if (limit) {
    assert.deepEqual(task.resultFilter, {
      worker: 'ari',
      intent: payload.intent,
      ...(ready ? { onlyDeferred: ['later'] } : { skipDeferred: true }),
    })
  } else assert.equal(Object.hasOwn(task, 'resultFilter'), false)
  assert.deepEqual(task.evidence, { kind: 'result', edited: false, text: excerpt })
  assert.equal(task.status, 'queued')
  assert.equal(task.review, true)
  assert.equal(task.title, goal)
  assert.equal(task.expected, expected)
  assert.deepEqual(
    after.history.map(({ project, worker, kind, ref }) => ({ project, worker, kind, ref })),
    [{ project: 'client', worker: 'ari', kind: 'task', ref: receipt.task }],
  )
  assert.doesNotMatch(JSON.stringify([after.client, after.history, payload]), /PRIVATE/)
  // A stale repeat and an exact receipt lookup must remain distinct after
  // a profile change, even when the tab hasn't received the latest SSE.
  const post = (data) => context.request.post(url + '/api/action', { data: { ...data, key: randomUUID() } })
  const owner = async () => {
    const client = (await app.state()).projects.find((p) => p.id === 'client')
    return client.workers.find((w) => w.id === 'ari').missionVersion
  }
  assert.equal(payload.expectedOwner, await owner())
  // Reusing the intent without its review cannot recover the receipt.
  const toggled = await post({ ...payload, limitDeferred: limit ? undefined : true })
  assert.equal(toggled.status(), 400)
  assert.match((await toggled.json()).error, /no longer matches the original assignment/)
  const stripped = await post({ ...payload, expectedContext: undefined, limitDeferred: undefined })
  assert.equal(stripped.status(), 400)
  assert.match((await stripped.json()).error, /no longer matches the original assignment/)
  const updated = await post({
    type: 'brief',
    project: 'client',
    expectedRevision: 1,
    ...before.client.brief,
    constraints: 'Keep expiry hints accessible',
  })
  assert.equal(updated.status(), 200)
  const repeat = { ...payload, intent: randomUUID(), prior: [receipt.task] }
  const outdated = await post(repeat)
  assert.equal(outdated.status(), 400)
  assert.match((await outdated.json()).error, /Destination context changed/)
  const changed = await post({
    type: 'workerGoal',
    project: 'client',
    worker: 'ari',
    expectedRevision: 0,
    text: 'Audit session expiry',
  })
  assert.equal(changed.status(), 200)
  assert.notEqual(payload.expectedOwner, await owner())
  const exact = await post(payload)
  assert.deepEqual(await exact.json(), { result: receipt })
  const missingOwner = await post({ ...repeat, expectedOwner: undefined })
  assert.equal(missingOwner.status(), 400)
  assert.match((await missingOwner.json()).error, /Invalid result handoff/)
  for (const stale of [
    repeat,
    { ...repeat, expectedOwner: undefined, expectedContext: undefined, limitDeferred: undefined },
  ]) {
    const rejected = await post(stale)
    assert.equal(rejected.status(), 400)
    assert.match((await rejected.json()).error, /Destination agent settings changed/)
  }
  assert.deepEqual(stored(app).client.tasks, after.client.tasks)
  assert.deepEqual(errors, [])
}

test(
  'a limited result waits for fresh destination guidance and submits once',
  { timeout: 60000 },
  async (t) => {
    const app = relayServer('guard-http', { provider: 'fixture.cjs' })
    let browser
    t.after(() => app.cleanup(browser))
    try {
      browser = await chromium.launch()
    } catch (error) {
      if (!error.message.includes("Executable doesn't exist")) throw error
      return t.skip('Install Playwright Chromium to run the HTTP result test')
    }
    // Keep the first turn open and count starts independently of Relay's receipts.
    const log = join(app.home, 'starts')
    writeFileSync(log, '')
    writeFileSync(
      app.env.CODEX_BIN,
      `#!/usr/bin/env node
require('node:readline').createInterface({input:process.stdin}).on('line', line=>{
  const {id,method}=JSON.parse(line)
  if(id===undefined)return
  const result={
    'account/read':{requiresOpenaiAuth:false},
    'thread/start':{thread:{id:'client-thread',status:{type:'idle'}}},
    'turn/start':{turn:{id:'client-turn'}},
  }[method] || {}
  if(method==='turn/start')require('node:fs').appendFileSync(${JSON.stringify(log)},'1')
  console.log(JSON.stringify({id,result}))
})
`,
      { mode: 0o700 },
    )
    seed(app, true)
    const git = (...args) => execFileSync('git', args, { cwd: join(app.home, 'client'), env: app.env })
    git('init', '-q', '--template=', '-b', 'main')
    git(
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'fixture',
    )
    git('worktree', 'add', '-q', '-b', 'client-fix', join(app.home, 'client-worktree'))
    const url = await app.start()
    const page = await browser.newPage()
    page.setDefaultTimeout(8000)
    const post = (data) =>
      page.request.post(url + '/api/action', { data: { project: 'client', ...data, key: randomUUID() } })
    const current = async () => (await app.state()).projects.find((p) => p.id === 'client')
    const change = async (revision) => {
      const r = await post({
        type: 'brief',
        expectedRevision: revision,
        ...stored(app).client.brief,
        constraints: 'Rule ' + (revision + 1),
      })
      assert.equal(r.status(), 200)
    }
    await review(page, url, stored(app))
    await dialog(page).getByText('Destination context', { exact: true }).click()
    for (const name of ['Pause if guidance changes', 'Limit to current messages'])
      await dialog(page).getByRole('checkbox', { name, exact: true }).check()
    const [sent] = await Promise.all([
      page.waitForResponse((r) => send(r.request())),
      button(page, 'Assign task').click(),
    ])
    const payload = sent.request().postDataJSON()
    const { result: receipt } = await sent.json()
    await button(page, 'Open assigned task').click()
    await heading(page, goal)
    await change(1)
    assert.deepEqual(await (await post(payload)).json(), { result: receipt })
    assert.equal((await post({ type: 'pause', paused: false, expectedRevision: 0 })).status(), 200)
    await page.reload()
    // Follow the actual alert back from the source while project names and
    // agent IDs collide. The source link should never quote destination guidance.
    await openTask(page, title)
    const held = button(page, /^Open destination task.*Shared guidance changed/)
    await held.waitFor()
    assert.doesNotMatch(await held.innerText(), /Rule 2|Use UTC/)
    await held.click()
    await heading(page, goal)
    const inspect = () => dialog(page).getByText('Review shared guidance', { exact: true }).click()
    await inspect()
    await dialog(page).getByText('Rule 2', { exact: true }).waitFor()
    const snapshot = await current()
    const task = snapshot.tasks.find((t) => t.id === receipt.task)
    const atReview = { revision: 1, decisions: [{ id: 'expiry', revision: 2 }] }
    const guard = { worker: 'ari', intent: payload.intent, atReview }
    assert.deepEqual(task.resultBrief, guard)
    assert.deepEqual(task.resultFilter.onlyDeferred, ['later'])
    assert.ok(snapshot.issues.some((i) => i.id === 'move-brief:' + task.id))
    const stale = {
      type: 'confirmMoveBrief',
      task: task.id,
      worker: 'ari',
      expectedOwner: snapshot.workers.find((w) => w.id === 'ari').missionVersion,
      expectedAssignmentVersion: task.assignmentVersion,
      brief: { ...atReview, revision: 2 },
    }
    await change(2)
    assert.equal((await post(stale)).status(), 400)
    assert.equal(readFileSync(log, 'utf8'), '')
    await button(page, 'Confirm current guidance').waitFor({ state: 'hidden' })
    await inspect()
    await dialog(page).getByText('Rule 3', { exact: true }).waitFor()
    const [confirmed] = await Promise.all([
      page.waitForResponse(
        (r) => r.url().endsWith('/api/action') && r.request().postDataJSON().type === 'confirmMoveBrief',
      ),
      button(page, 'Confirm current guidance').click(),
    ])
    assert.equal(confirmed.status(), 200)
    const request = confirmed.request().postDataJSON()
    assert.equal(request.expectedAssignmentVersion, task.assignmentVersion)
    assert.deepEqual(request.brief, { ...atReview, revision: 3 })
    const replay = await page.request.post(url + '/api/action', { data: request })
    assert.equal(replay.status(), 200)
    await until(
      () => stored(app).client.tasks.at(-1).attempts?.[0]?.turn === 'client-turn',
      'submitted result',
    )
    const submitted = stored(app).client.tasks.filter((t) => t.handoff)
    assert.equal(submitted.length, 1)
    const [row] = submitted
    assert.equal(row.resultBrief, undefined)
    assert.equal(row.resultFilter, undefined)
    assert.equal(row.attempts.length, 1)
    const [attempt] = row.attempts
    assert.deepEqual(attempt.resultBrief, { ...guard, confirmedBrief: request.brief })
    assert.deepEqual(attempt.brief, request.brief)
    assert.deepEqual(attempt.resultFilter, task.resultFilter)
    assert.deepEqual(attempt.deferred, ['later'])
    await button(page, /^Open original task/).click()
    await heading(page, title)
    const running = button(page, /^Open destination task.*working/)
    await running.waitFor()
    assert.doesNotMatch(await running.innerText(), /Shared guidance changed/)
    assert.equal(readFileSync(log, 'utf8'), '1')
  },
)

async function delayUpdates(page) {
  await page.addInitScript(() => {
    window.EventSource = class extends EventSource {
      constructor(...args) {
        super(...args)
        this.addEventListener('message', (event) => {
          if (!window.holdUpdates) return
          event.stopImmediatePropagation()
          window.resumeUpdates = () => {
            window.holdUpdates = false
            this.onmessage(event)
          }
        })
      }
    }
  })
}

test(
  'a lost group confirmation is retried against its exact receipt after a stale review',
  { timeout: 60000 },
  async (t) => {
    const app = relayServer('group-http')
    let browser
    t.after(() => app.cleanup(browser))
    try {
      browser = await chromium.launch()
    } catch (error) {
      if (!error.message.includes("Executable doesn't exist")) throw error
      return t.skip('Install Playwright Chromium for grouped review')
    }
    seed(app, false)
    const url = await app.start()
    const page = await browser.newPage({ viewport: { width: 1280, height: 820 } })
    page.setDefaultTimeout(12000)
    await delayUpdates(page)
    const post = (data) => page.request.post(url + '/api/action', { data: { key: randomUUID(), ...data } })
    const rule = async (revision) => {
      const response = await post({
        type: 'brief',
        project: 'client',
        ...stored(app).client.brief,
        expectedRevision: revision,
        constraints: 'Rule ' + (revision + 1),
      })
      assert.equal(response.status(), 200)
    }
    await review(page, url, stored(app))
    await dialog(page).getByText('Destination context', { exact: true }).click()
    await dialog(page).getByRole('checkbox', { name: 'Pause if guidance changes' }).check()
    const [sent] = await Promise.all([
      page.waitForResponse((r) => send(r.request())),
      button(page, 'Assign task').click(),
    ])
    const payload = sent.request().postDataJSON()
    const { result: first } = await sent.json()
    const second = await post({
      ...payload,
      key: randomUUID(),
      intent: randomUUID(),
      prior: [first.task],
      title: 'Verify expiry labels',
    })
    assert.equal(second.status(), 200)
    const { result: other } = await second.json()
    await button(page, 'Open assigned task').click()
    await heading(page, goal)
    await rule(1)
    const inspect = async (revision) => {
      await dialog(page).getByText('Review shared guidance', { exact: true }).click()
      await dialog(page)
        .getByText('Rule ' + revision, { exact: true })
        .waitFor()
      await dialog(page).getByText('Review together', { exact: true }).click()
      await dialog(page)
        .getByRole('checkbox', { name: /Verify expiry labels/ })
        .check()
    }
    const confirm = button(page, 'Confirm guidance for 2 tasks')
    const grouped = (req) =>
      req.url().endsWith('/api/action') && req.postDataJSON()?.type === 'confirmMoveBriefs'
    await inspect(2)
    await page.evaluate(() => {
      window.holdUpdates = true
    })
    await rule(2)
    const [stale] = await Promise.all([page.waitForResponse((r) => grouped(r.request())), confirm.click()])
    assert.equal(stale.status(), 400)
    assert.equal(
      stored(app).client.tasks.some((row) => row.resultBrief?.confirmedBrief),
      false,
    )
    await confirm.waitFor({ state: 'hidden' })
    // The stale POST must trigger a fresh snapshot even while SSE is delayed.
    await inspect(3)

    // Lose both the committed response and the first attempted status refresh.
    // Only a deliberate retry may use the same key to retrieve the receipt.
    const sentOnce = Promise.withResolvers()
    await page.route('**/api/state', (route) => route.abort(), { times: 1 })
    await page.route(
      '**/api/action',
      async (route) => {
        if (!grouped(route.request())) return route.continue()
        const response = await route.fetch()
        sentOnce.resolve({ request: route.request().postDataJSON(), response })
        await route.abort()
      },
      { times: 1 },
    )
    await confirm.click()
    const { request, response } = await sentOnce.promise
    assert.equal(response.status(), 200)
    assert.deepEqual((await response.json()).result, [first.task, other.task])
    assert.notEqual(request.key, stale.request().postDataJSON().key)
    assert.doesNotMatch(JSON.stringify(request), /Rule 3|Use UTC|Verify expiry labels|PRIVATE/)
    await page.getByText(/Confirmation status unknown/).waitFor()
    const [retried] = await Promise.all([page.waitForResponse((r) => grouped(r.request())), confirm.click()])
    assert.deepEqual(retried.request().postDataJSON(), request)
    assert.equal(retried.status(), 200)
    await confirm.waitFor({ state: 'hidden' })
    await app.restart(page)
    const saved = stored(app)
    const rows = saved.client.tasks.filter((row) => row.resultBrief)
    assert.deepEqual(
      rows.map((row) => row.resultBrief.confirmedBrief.revision),
      [3, 3],
    )
    assert.ok(saved.client.paused)
    assert.ok(rows.every((row) => !row.attempts?.length))
    const events = saved.history.filter((e) => e.text.startsWith('Confirmed shared guidance'))
    assert.deepEqual(events.map((e) => e.ref).sort(), [first.task, other.task].sort())
    assert.equal((await post(request)).status(), 200)
    assert.equal((await post({ ...request, items: request.items.slice(1) })).status(), 400)
    assert.deepEqual(stored(app).history, saved.history)
  },
)

test(
  'reopening Send after a lost response and reload finds the saved task without another POST',
  { timeout: 30000 },
  async (t) => {
    const app = relayServer('result-reload')
    let browser
    t.after(() => app.cleanup(browser))
    try {
      browser = await chromium.launch()
    } catch (error) {
      if (!error.message.includes("Executable doesn't exist")) throw error
      return t.skip('Install Playwright Chromium to run the HTTP result test')
    }
    seed(app, false)
    const url = await app.start()
    const before = stored(app)
    const page = await browser.newPage()
    page.setDefaultTimeout(6000)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await delayUpdates(page)
    await review(page, url, before)

    // The server commits, but this tab loses both the reply and live updates.
    await page.evaluate(() => {
      window.holdUpdates = true
    })
    const block = (route) => route.abort()
    await page.route('**/api/state', block)
    const committed = Promise.withResolvers()
    let sends = 0
    await page.route('**/api/action', async (route) => {
      if (!send(route.request())) return route.continue()
      if (++sends === 1) committed.resolve(await route.fetch())
      await route.abort()
    })
    await button(page, 'Assign task').click()
    const response = await committed.promise
    assert.equal(response.status(), 200)
    const { result: receipt } = await response.json()
    assert.equal(receipt.project, 'client')
    await button(page, 'Retry assignment').waitFor()
    const storage = () => page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))
    const pending = await page.evaluate(() => JSON.parse(sessionStorage.getItem('relay:sendResult')))
    const after = stored(app)
    const target = after.client.tasks.find((task) => task.id === receipt.task)
    assert.equal(target.handoff.intent, pending.intent)
    const { project, task, worker, attempt, version, digest, start, end } = target.handoff.source
    const proof = [
      'relay-result-v1',
      target.handoff.hash,
      receipt.project,
      target.handoff.to,
      project,
      task,
      worker,
      attempt,
      version,
      digest,
      start,
      end,
    ]
    assert.equal(createHash('sha256').update(JSON.stringify(proof)).digest('hex'), pending.hash)
    assert.deepEqual(Object.keys(pending).sort(), ['hash', 'intent'])
    const checkStorage = async () => {
      const raw = await storage()
      for (const text of [excerpt, goal, expected, 'PRIVATE']) assert.ok(!raw.includes(text))
    }
    await checkStorage()
    await page.unroute('**/api/state', block)
    await page.reload()
    await openTask(page, title)
    await button(page, 'Send to another project').click()
    const open = button(page, 'Open assigned task')
    await open.waitFor()
    const text = await dialog(page).innerText()
    assert.ok(text.includes(receipt.task))
    assert.ok(text.includes(before.client.workers[1].cwd))
    await open.click()
    await followLinks(page, before)
    await checkStorage()
    assert.equal(sends, 1)
    assert.deepEqual(stored(app).client.tasks, after.client.tasks)
    assert.deepEqual(errors, [])
  },
)
