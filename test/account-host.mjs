// Restart the shipping server with real CLI processes and a loopback model.
// Keep this after the UI build so the browser exercises the release assets.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import test from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { chromium } from 'playwright'
import { withMoveNote } from '../server/move-note.mjs'
import { projectDefaults } from '../server/project-defaults.mjs'
import { isolated, tool } from './helpers/codex-loopback.mjs'
import { activeMarker, providerGroup } from './helpers/context-groups.mjs'
import { relayServer } from './helpers/relay-server.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

async function poll(read) {
  const end = Date.now() + 8000
  do {
    const result = await read()
    if (result) return result
    await wait(50)
  } while (Date.now() < end)
  assert.fail('Timed out waiting for the account host')
}

async function fixture(t, respond) {
  const relay = relayServer('account-host', { built: true })
  t.after(() => relay.cleanup())
  const { root, c, requests } = await isolated(t, respond)
  const stopped = once(c.proc, 'exit')
  c.close()
  await stopped
  const home = join(relay.home, 'studio')
  mkdirSync(home)
  copyFileSync(join(root, 'config.toml'), join(home, 'config.toml'))
  Object.assign(relay.env, { CODEX_BIN: 'codex', CODEX_HOME: root })
  const cwd = temporaryRepository(t)
  async function boot(name) {
    relay.env.RELAY_CODEX_ACCOUNTS = JSON.stringify([{ name, home }])
    const url = await relay.start()
    const ready = await poll(async () => {
      const s = await relay.state()
      if (s.accounts?.length === 2 && s.accounts.every((a) => a.online && a.signedIn)) return s.accounts
    })
    assert.equal(ready[1].name, name)
    assert.ok(!JSON.stringify(ready).includes(root))
    assert.ok(!JSON.stringify(ready).includes(home))
    return { url, accountId: ready[1].id }
  }
  const { url, accountId } = await boot('Studio')
  async function call(type, fields) {
    const result = await fetch(url + '/api/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({ key: randomUUID(), type, ...fields }),
    })
    const body = await result.json()
    assert.equal(result.status, 200, body.error)
    return body.result
  }
  const project = await call('open', { cwd })
  const act = (type, data) => call(type, { project, ...data })
  const current = async () => (await relay.state()).projects.find((p) => p.id === project)
  return { relay, url, cwd, accountId, boot, act, current, requests }
}

test(
  'Inbox recovers a held assignment on the original profile once after restart',
  { timeout: 35000 },
  async (t) => {
    // The loopback provider advertises no reasoning levels.
    const { relay, url, accountId, boot, act, current, requests } = await fixture(t, () => 'Checked')
    const worker = await act('worker', { name: 'Runner', role: 'Tester', accountId })
    await act('limits', {
      expectedDefaults: projectDefaults(await current()),
      workerLimit: 0,
      effortPolicy: 'medium',
    })
    const task = await act('task', { worker, title: 'Check documentation' })
    const [hold] = (await current()).issues
    assert.equal(hold.kind, 'effort')
    assert.equal(hold.task, task)
    await relay.stop()
    await boot('Studio')
    const restored = await current()
    assert.equal(restored.issues.length, 1)
    assert.equal(restored.issues[0].id, hold.id)
    assert.equal(restored.tasks[0].status, 'queued')

    const browser = await chromium.launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 1300, height: 812 } })
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(6000)
    await page.goto(url)
    await page
      .locator('nav')
      .getByRole('button', { name: /^(Repository inbox|Inbox)/ })
      .click()
    await page.locator('.decision-row').filter({ hasText: hold.title }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByText(hold.reason, { exact: true }).waitFor()
    await dialog.getByText('Check documentation', { exact: true }).waitFor()
    await dialog.getByRole('button', { name: 'Project settings', exact: true }).click()
    const policy = page.getByLabel('Role effort policy')
    assert.equal(await policy.inputValue(), 'medium')
    assert.equal(requests.length, 0)
    await policy.selectOption('off')
    await page.getByRole('button', { name: 'Save settings', exact: true }).click()
    const completed = await poll(async () => {
      const p = await current()
      if (p.tasks[0].status === 'completed') return p
    })
    assert.equal(completed.tasks[0].id, task)
    assert.equal(completed.tasks[0].attempts.length, 1)
    assert.equal(completed.tasks[0].attempts[0].accountId, accountId)
    assert.deepEqual(completed.issues, [])
    assert.equal(requests.length, 1)
    assert.deepEqual(errors, [])
  },
)

test(
  'a renamed profile retains its conversation after a full server restart',
  { timeout: 35_000 },
  async (t) => {
    const browser = await chromium.launch()
    t.after(() => browser.close())
    const { relay, url, cwd, accountId, boot, act, current, requests } = await fixture(t, ({ input }) => {
      const prompt = input.findLast((x) => x.role === 'user').content[0].text
      assert.ok(['Check interface', 'Update docs'].includes(prompt))
      return 'Done · ' + prompt
    })
    const reader = await act('worker', { name: 'Reviewer', role: 'QA' })
    const writer = await act('worker', { name: 'Writer', role: 'Docs', accountId })
    await Promise.all([
      act('task', { title: 'Check interface', worker: reader }),
      act('task', { title: 'Update docs', worker: writer }),
    ])
    const saved = await poll(async () => {
      const p = await current()
      if (p.tasks.length === 2 && p.tasks.every((t) => t.status === 'completed')) return p
    })
    assert.equal(requests.length, 2)
    await relay.stop()
    assert.deepEqual(await boot('Team'), { url, accountId })
    const after = await current()
    assert.deepEqual(
      after.workers.map((w) => w.codex),
      saved.workers.map((w) => w.codex),
    )
    assert.deepEqual(
      after.tasks.map((t) => t.status),
      ['completed', 'completed'],
    )
    const page = await browser.newPage({ viewport: { width: 1300, height: 812 } })
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(5000)
    await page.goto(url)
    const button = (name) => page.getByRole('button', { name, exact: true })
    await button('Office').waitFor()
    if (!(await page.getByRole('heading', { name: basename(cwd) }).count())) {
      await page.locator('aside').getByText(basename(cwd), { exact: true }).first().click()
    }
    await button('Map').click()
    await button('Focus Writer').click()
    const panel = page.getByRole('complementary', { name: 'Map inspector' })
    await panel.getByText('Codex account · Team', { exact: true }).waitFor()
    await panel.getByRole('button', { name: 'Open thread', exact: true }).click()
    await page.getByText('Done · Update docs', { exact: true }).first().waitFor()
    assert.equal(requests.length, 2)
    assert.deepEqual(errors, [])
  },
)

test(
  'an interrupted assignment changes accounts once, keeping history private and queued work for later',
  { timeout: 35000 },
  (t) => continueOnStudio(t, false),
)
test(
  'a reviewed revision and a missing commit survive a restart before an isolated account starts',
  { timeout: 35000 },
  (t) => continueOnStudio(t, true),
)

async function continueOnStudio(t, isolated) {
  // Hold the first response until its client has shut down. The next
  // connection receives a new attempt of the same assignment after restart.
  const pending = Promise.withResolvers()
  const release = () => pending.resolve('Late answer')
  t.after(release)
  let delivered
  const { relay, cwd, accountId, boot, act, current, requests } = await fixture(t, ({ input }, index) => {
    if (index === 1) return pending.promise
    if (!isolated && index === 3) {
      // Acknowledge only the message actually delivered on the next assignment.
      const parts = input.filter((x) => x.role === 'user').flatMap((x) => x.content.map((part) => part.text))
      const wire = providerGroup(parts, 'relayDeferred', activeMarker(input).groups.relayDeferred)
      delivered = JSON.parse(wire)
      return tool('relay_ack', { id: delivered[0].id, result: 'Processed' })
    }
    return 'Accepted on second profile'
  })
  const git = (dir, ...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=relay@example.invalid',
        ...args,
      ],
      {
        cwd: dir,
        encoding: 'utf8',
        env: { PATH: process.env.PATH, HOME: relay.home, GIT_CONFIG_NOSYSTEM: '1' },
      },
    ).trim()
  const commit = (text) => {
    writeFileSync(join(cwd, 'feature.txt'), text)
    git(cwd, 'add', 'feature.txt')
    git(cwd, 'commit', '-qm', text)
    return git(cwd, 'rev-parse', 'HEAD')
  }
  const base = isolated && commit('initial state')
  const reader = await act('worker', {
    name: 'Reviewer',
    role: 'QA',
    instructions: 'Private source instruction',
  })
  const writer = await act('worker', { name: 'Writer', role: 'Docs', isolated, accountId })
  const assignment = await act('task', {
    worker: reader,
    title: 'Check interface',
    context: 'Shared acceptance criterion',
  })
  const live = await poll(async () => {
    const p = await current()
    if (requests.length && p.workers[0].run?.turn) return p
  })
  assert.match(JSON.stringify(requests[0].input), /Private source instruction/)
  const revision = isolated && commit('feature')
  await relay.stop()
  release()
  const { url } = await boot('Studio')
  const queued =
    !isolated && (await act('message', { to: writer, kind: 'message', text: 'LATER_ONLY', defer: true }))
  const after = await current()
  const [task] = after.tasks
  assert.equal(task.status, 'interrupted')
  const dest = after.workers.find((w) => w.id === writer)
  assert.ok(dest.missionVersion)
  if (isolated) {
    assert.ok(dest.cwd && dest.cwd.startsWith(relay.home))
    assert.equal(git(dest.cwd, 'rev-parse', 'HEAD'), base)
  }
  const moveNote = {
    ...(!isolated && { skipDeferred: true }),
    attempt: task.attempts.at(-1).id,
    completed: 'Reviewed the public API.',
    remaining: 'Check keyboard navigation.',
    caution: 'Inspect the existing diff before editing.',
  }
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const errors = []
  async function openAssignment() {
    const page = await browser.newPage({ viewport: { width: 1300, height: 812 } })
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(5000)
    await page.goto(url)
    const button = (name) => page.getByRole('button', { name, exact: true })
    await button('Office').waitFor()
    if (!(await page.getByRole('heading', { name: basename(cwd) }).count())) {
      await page.locator('aside').getByText(basename(cwd), { exact: true }).first().click()
    }
    await button('Tasks').click()
    await page.locator('.task-item').getByText(task.title, { exact: true }).click()
    return { page, button }
  }
  const { page, button } = await openAssignment()
  await button('Reassign').click()
  await page.getByRole('combobox', { name: 'Reassign to' }).selectOption(writer)
  if (!isolated) {
    const later = page.getByRole('checkbox', { name: 'Leave queued messages for later', exact: true })
    assert.equal(await later.isChecked(), false)
    await later.check()
  }
  await page.getByText('Add continuation note', { exact: true }).click()
  await page.getByRole('textbox', { name: 'Completed work' }).fill(moveNote.completed)
  await page.getByRole('textbox', { name: 'Remaining work' }).fill(moveNote.remaining)
  await page.getByRole('textbox', { name: 'Cautions' }).fill(moveNote.caution)
  if (isolated) {
    await page.getByText('Preview shared brief and decisions', { exact: true }).click()
    const preview = page.getByRole('region', { name: 'Shared project context' })
    await preview.getByText(/Brief v1/).waitFor()
    // Another client edits the project while the operator is writing the handoff.
    const goals = 'Include keyboard navigation in the guide.'
    await act('brief', { goals, constraints: '', conventions: '', expectedRevision: 1 })
    await preview.getByText(goals, { exact: true }).waitFor()
    assert.ok(await button('Reassign task').isDisabled())
    assert.equal(await page.getByRole('textbox', { name: 'Remaining work' }).inputValue(), moveNote.remaining)
    await button('Use latest context').click()
    await button('Compare checkouts').click()
    await page.getByRole('checkbox', { name: /Require current source commit/ }).check()
    await page.getByText('Attach prior checks or revisions', { exact: true }).click()
    await page.getByRole('checkbox', { name: /Attempt 1 start/ }).check()
  }
  const [request] = await Promise.all([
    page.waitForRequest(
      (req) =>
        req.url().endsWith('/api/action') &&
        req.method() === 'POST' &&
        req.postDataJSON().type === 'reassign',
    ),
    button('Reassign task').click(),
  ])
  const move = request.postDataJSON()
  const { key, ...fields } = move
  assert.ok(typeof key === 'string' && key.trim())
  if (isolated) {
    const { moveCommit } = fields
    assert.equal(moveCommit.revision, revision)
    assert.equal(moveCommit.attempt, moveNote.attempt)
    const [ev] = fields.moveNote.evidence
    assert.equal(ev.kind, 'before')
    assert.equal(ev.id, moveNote.attempt)
    assert.ok(ev.summary.includes(base))
    moveNote.evidence = [ev]
  }
  assert.deepEqual(fields, {
    ...(isolated && { moveCommit: fields.moveCommit, expectedMoveBrief: { revision: 2, decisions: [] } }),
    type: 'reassign',
    project: after.id,
    moveNote,
    id: assignment,
    worker: writer,
    expectedWorker: reader,
    expectedStatus: 'interrupted',
    expectedTurnId: null,
    expectedAssignmentVersion: task.assignmentVersion,
    expectedOwner: dest.missionVersion,
  })
  assert.equal((await request.response())?.status(), 200)
  // Replay the browser request unchanged, including its idempotency key.
  await act('reassign', move)
  if (isolated) {
    await page.locator('.task-item').getByText(task.title, { exact: true }).click()
    await button('Recheck code').click()
    const held = await poll(async () => {
      const p = await current()
      if (p.tasks[0].waitReason?.includes('needs commit') && !p.workers[1].run) return p.tasks[0]
    })
    assert.equal(held.moveCommit.revision, revision)
    assert.equal(requests.length, 1)
    assert.equal(git(dest.cwd, 'rev-parse', 'HEAD'), base)
    await page.close()
    await relay.stop()
    await boot('Studio')
    await act('reassign', move)
    assert.equal(requests.length, 1)
    const resumed = await current()
    assert.equal(resumed.tasks[0].status, 'waiting')
    git(dest.cwd, 'merge', '--ff-only', revision)
    const rq = {
      key: randomUUID(),
      task: assignment,
      expectedAssignmentVersion: resumed.tasks[0].assignmentVersion,
      expectedOwner: resumed.workers.find((w) => w.id === writer).missionVersion,
    }
    await Promise.all([act('recheck', rq), act('recheck', rq)])
    // Only the public summary is retained. The validation record is never sent to Codex.
    const [{ kind, id, summary }] = moveNote.evidence
    moveNote.evidence = [{ kind, id, summary }]
  } else await page.close()
  await poll(async () => (await current()).tasks[0].status === 'completed')
  assert.deepEqual(errors, [])
  const notes = JSON.stringify(requests[1].input)
  const prompt = requests[1].input.filter((item) => item.role === 'user').at(-1)
  assert.equal(prompt.content[0].text, withMoveNote(task.title, moveNote))
  assert.equal(notes.split(moveNote.completed).length, 2)
  assert.match(notes, /Another worker’s previous attempt was interrupted\./)
  assert.match(notes, /Shared acceptance criterion/)
  assert.doesNotMatch(notes, /expectedMoveBrief|previewMatched/)
  if (isolated) assert.match(notes, /Include keyboard navigation in the guide/)
  assert.doesNotMatch(notes, /Private source instruction|Late answer/)
  if (!isolated) {
    assert.doesNotMatch(
      JSON.stringify(requests[1]),
      /LATER_ONLY|skipDeferred|skippedDeferred|external_relayDeferred/,
    )
    assert.equal((await current()).tasks[0].attempts[1].skippedDeferred, 1)
  }
  await relay.stop()
  await boot('Studio')
  const saved = await current()
  assert.equal(requests.length, 2)
  assert.equal(saved.tasks.length, 1)
  const [end] = saved.tasks
  assert.equal(end.id, assignment)
  assert.equal(end.worker, writer)
  assert.equal(end.moveNote, undefined)
  if (isolated) {
    assert.equal(end.attempts[1].moveCommit.revision, revision)
    assert.equal(end.attempts[1].before.revision, revision)
  }
  assert.equal(end.attempts[0].accountId ?? 'default', 'default')
  assert.equal(end.attempts[1].accountId, accountId)
  assert.deepEqual(end.attempts[1].moveNote, {
    ...moveNote,
    worker: writer,
    ...(isolated && { previewMatched: true }),
    atMove: { revision: isolated ? 2 : 1, decisions: [] },
  })
  assert.deepEqual(
    end.attempts.map((a) => [a.worker, a.status]),
    [
      [reader, 'interrupted'],
      [writer, 'completed'],
    ],
  )
  assert.equal(saved.workers[0].codex, live.workers[0].codex)
  assert.ok(saved.workers[1].codex)
  assert.notEqual(saved.workers[1].codex, live.workers[0].codex)
  if (isolated) return

  const recovery = end.attempts[1]
  const marker = activeMarker(requests[1].input)
  assert.equal(marker.attempt, recovery.id)
  assert.equal(marker.groups.relayDeferred, null)
  assert.equal(recovery.skippedDeferred, 1)
  assert.equal(recovery.deferred, undefined)
  assert.deepEqual(
    saved.messages.map((m) => [m.id, m.to, m.state, m.attempt]),
    [[queued, writer, 'sent', undefined]],
  )

  async function assign(title) {
    const id = await act('task', { worker: writer, title })
    const done = await poll(async () => {
      const row = (await current()).tasks.find((task) => task.id === id)
      if (row?.status === 'completed') return row
    })
    assert.equal(done.attempts.length, 1)
    assert.equal(done.attempts[0].accountId, accountId)
    return done.attempts[0]
  }
  const delivery = await assign('Handle the queued message')
  assert.deepEqual(delivery.deferred, [queued])
  assert.equal(activeMarker(requests[2].input).attempt, delivery.id)
  assert.deepEqual(
    delivered.map(({ id, text }) => [id, text]),
    [[queued, 'LATER_ONLY']],
  )
  const followUp = await assign('Follow up')
  assert.equal(followUp.deferred, undefined)
  // The acknowledgement took two requests within one turn. Old context may
  // remain in history, so check the active marker for the follow-up.
  assert.equal(requests.length, 5)
  const last = activeMarker(requests[4].input)
  assert.equal(last.attempt, followUp.id)
  assert.equal(last.groups.relayDeferred, null)
  const final = await current()
  assert.deepEqual(
    final.messages.map((m) => [m.id, m.state, m.attempt]),
    [[queued, 'acted', delivery.id]],
  )
  assert.equal(final.tasks.find((row) => row.id === assignment).attempts.length, 2)

  // Reopen from scratch after the queue drains. History must show the dispatch count.
  const { page: check } = await openAssignment()
  await check.locator('summary').filter({ hasText: 'Run history (2)' }).press('Enter')
  await check.getByText('1 message left for later at dispatch', { exact: true }).waitFor()
  assert.deepEqual(errors, [])
}

test(
  'a mission question reaches only the selected profile and reopens from Map after reload',
  { timeout: 35000 },
  async (t) => {
    const browser = await chromium.launch()
    t.after(() => browser.close())
    const question = 'Is the release checklist ready?'
    const answer = 'QA confirmed the checklist.'
    const stageResult = 'Private-stage-output'
    const { url, cwd, accountId, act, current, requests } = await fixture(t, (_, n) =>
      n === 1 ? stageResult : answer,
    )
    const owner = await act('worker', {
      name: 'Builder',
      role: 'Developer',
      instructions: 'Private-builder-instruction',
    })
    const recipient = await act('worker', {
      name: 'Reviewer',
      role: 'QA',
      instructions: 'Studio-only-instruction',
      accountId,
    })
    const page = await browser.newPage({ viewport: { width: 1366, height: 860 } })
    const errors = [],
      sends = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('request', (r) => {
      if (r.url() === url + '/api/action' && r.method() === 'POST') {
        const a = r.postDataJSON()
        if (a.type === 'message') sends.push(a)
      }
    })
    await page.route(
      (u) => u.protocol.startsWith('http') && u.origin !== url,
      (r) => r.abort(),
    )
    page.setDefaultTimeout(5500)
    const dialog = page.getByRole('dialog')
    const button = (name, scope = page) => scope.getByRole('button', { name, exact: true })
    await page.goto(url)
    await button('Office').waitFor()
    if (!(await page.getByRole('heading', { name: basename(cwd) }).count()))
      await page.locator('aside').getByText(basename(cwd), { exact: true }).first().click()
    await button('Project tools').click()
    await button('Missions', dialog).click()
    await dialog.getByLabel('Mission goal').fill('Private-mission-goal')
    await dialog.getByLabel('Stage goal').fill('Private-builder-task')
    await dialog.locator('select[name=worker]').selectOption(owner)
    await dialog.locator('textarea[name=context]').fill('Private-stage-context')
    await button('Launch mission', dialog).click()
    await dialog.getByRole('heading', { name: 'Stage updates' }).waitFor()
    const completed = await poll(async () => {
      const p = await current()
      if (p.tasks[0]?.status === 'completed') return p
    })
    assert.equal(completed.tasks[0].result, stageResult)
    const [stage] = completed.tasks
    assert.equal(stage.worker, owner)
    assert.equal(stage.attempts.length, 1)
    assert.equal(stage.attempts[0].worker, owner)
    assert.equal(stage.attempts[0].accountId ?? 'default', 'default')
    assert.equal(requests.length, 1)
    const first = JSON.stringify(requests[0])
    for (const marker of [
      'Private-builder-task',
      'Private-builder-instruction',
      'Private-stage-context',
      'Private-mission-goal',
    ])
      assert.ok(first.includes(marker), marker)
    assert.ok(!first.includes('Studio-only-instruction'))
    await button('Mission conversation', dialog).click()
    await dialog.getByText('Ask an agent', { exact: true }).click()
    const to = dialog.getByRole('combobox', { name: 'Recipient', exact: true })
    assert.equal(await to.inputValue(), '')
    await to.selectOption(recipient)
    await dialog.getByRole('textbox', { name: 'Question', exact: true }).fill(question)
    assert.equal(requests.length, 1)
    assert.equal(sends.length, 0)
    await button('Send question', dialog).click()
    await button('Open last question receipt', dialog).waitFor()
    const saved = await poll(async () => {
      const p = await current()
      if (p.messages[0]?.state === 'acted') return p
    })
    const [m] = saved.messages
    assert.equal(saved.messages.length, 1)
    assert.equal(sends.length, 1)
    assert.equal(m.id, sends[0].key)
    assert.equal(m.to, recipient)
    assert.equal(m.missionQuestion, saved.missions[0].id)
    assert.equal(m.usageRoot, 'task:' + saved.tasks[0].id)
    assert.equal(m.result, answer)
    assert.equal(m.attempts.length, 1)
    assert.equal(m.attempts[0].worker, recipient)
    assert.equal(m.attempts[0].accountId, accountId)
    assert.notEqual(m.attempts[0].turn, stage.attempts[0].turn)
    assert.equal(m.attempts[0].status, 'completed')
    assert.equal(requests.length, 2)
    const second = JSON.stringify(requests[1])
    assert.ok(second.includes('Studio-only-instruction'))
    assert.ok(!second.includes('Private-'), 'private stage context reached second profile')
    const prompt = requests[1].input.findLast((item) => item.role === 'user').content[0].text
    assert.ok(prompt.includes(question) && prompt.includes(m.id))
    await dialog.getByRole('button', { name: /QA confirmed the checklist/ }).waitFor()
    await page.reload()
    await button('Map').click()
    await button('Focus Reviewer').click()
    const inspector = page.getByRole('complementary', { name: 'Map inspector' })
    await inspector.getByText('Codex account · Studio', { exact: true }).waitFor()
    await inspector.getByText('Mission questions (1)').click()
    await inspector.getByRole('button', { name: /QA confirmed the checklist/ }).click()
    await dialog.getByText(question, { exact: true }).first().waitFor()
    await dialog.getByText(answer, { exact: true }).first().waitFor()
    await button('Reviewer', dialog).waitFor()
    const reopened = await current()
    assert.equal(reopened.messages[0].id, m.id)
    assert.equal(reopened.messages[0].attempts.length, 1)
    assert.equal(reopened.tasks[0].attempts.length, 1)
    assert.equal(requests.length, 2)
    assert.equal(sends.length, 1)
    assert.deepEqual(errors, [])
  },
)
