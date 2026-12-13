// Offline scripted snapshots. Count UI activations, excluding scroll, incoming events and transition between traces.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'
test('a completed assignment remains identifiable on map receipts through reply, review and diff', async (ctx) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return ctx.skip('Install Playwright Chromium')
  }
  ctx.after(() => browser.close())
  const p = makeProject('Launch', '/fixture', 'main')
  const now = Date.now() - 3000
  p.workers = ['Ada', 'Bea', 'Cy'].map((name, skin) => ({
    id: name,
    name,
    skin,
    role: skin ? 'Engineer' : 'Lead',
    lead: !skin,
    chat: [],
    cwd: skin ? '/fixture-' + name : p.cwd,
    branch: skin ? 'feature-' + name : 'main',
  }))
  const parent = {
    id: 'root',
    title: 'Ship the release',
    status: 'waiting',
    worker: 'Ada',
    deps: ['gate', 'docs'],
    at: now - 50000,
  }
  const t = {
    id: 'gate',
    title: 'Add launch gate',
    parent: 'root',
    status: 'working',
    worker: 'Bea',
    files: 'src/gate.ts',
    deps: [],
    review: true,
    at: now - 40000,
  }
  const sibling = {
    id: 'docs',
    title: 'Document launch',
    parent: 'root',
    status: 'queued',
    worker: 'Cy',
    deps: [],
    at: now - 39000,
  }
  p.tasks = [parent, t, sibling]
  const before = { revision: 'a'.repeat(40), dirty: false, branch: 'feature-Bea' },
    after = { ...before, revision: 'b'.repeat(40) }
  const run = {
    id: 'try',
    worker: 'Bea',
    cwd: '/fixture-Bea',
    startedAt: now - 500,
    turn: 'turn',
    status: 'working',
    before,
    shared: false,
  }
  t.attempts = [run]
  p.workers[1].run = { task: t.id, key: run.id, turn: run.turn }
  const q = {
    id: 'q',
    kind: 'question',
    from: 'Bea',
    to: 'Ada',
    task: t.id,
    at: now - 20000,
    text: 'Which launch switch?',
    result: 'Use enableLaunch.',
    state: 'acted',
    receivedAt: now - 17000,
    actedAt: now - 12000,
  }
  const reply = {
    id: 'answer',
    kind: 'message',
    from: 'Ada',
    to: 'Bea',
    replyTo: 'q',
    resume: t.id,
    text: q.result,
    at: q.actedAt,
    state: 'received',
    receivedAt: run.startedAt,
  }
  run.deliveries = [reply.id]
  p.messages = [
    {
      ...q,
      id: 'old',
      text: 'Which rollout day?',
      result: 'Tuesday',
      at: now - 38000,
      receivedAt: now - 37000,
      actedAt: now - 36000,
    },
    {
      ...reply,
      id: 'old-a',
      replyTo: 'old',
      text: 'Tuesday',
      at: now - 36000,
      receivedAt: now - 35000,
      state: 'acted',
      actedAt: now - 34000,
    },
    q,
    reply,
    {
      id: 'news',
      kind: 'message',
      from: 'Bea',
      to: 'Ada',
      text: 'Gate implementation ready.',
      task: t.id,
      state: 'sent',
      at: now - 100,
    },
  ]
  const snapshot = () => ({ projects: [p], online: true, signedIn: true, models: [] })
  const output = await workspaceBundle({ production: true, fonts: true })

  const page = await browser.newPage({ offline: true, viewport: { width: 1366, height: 840 } })
  page.setDefaultTimeout(6000)
  const calls = [],
    errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (r) => {
    const req = r.request(),
      path = new URL(req.url()).pathname
    if (path === '/')
      return r.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    if (path === '/api/state') return r.fulfill({ json: snapshot() })
    if (path === '/api/action') {
      const body = req.postDataJSON()
      calls.push(body)
      const result =
        body.type === 'changes'
          ? {
              branch: after.branch,
              cwd: run.cwd,
              revision: after.revision,
              comparison: {
                kind: 'commit',
                name: 'Start',
                revision: before.revision,
                target: after.revision,
              },
              files: [{ path: 'src/gate.ts', status: 'modified', additions: 1, deletions: 1 }],
            }
          : { diff: '@@ -1 +1 @@\n-return false\n+return enableLaunch\n' }
      return r.fulfill({ json: { result } })
    }
    return r.fulfill({ status: 204 })
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate((initial) => {
    localStorage.setItem('relay:project', initial.projects[0].id)
    localStorage.setItem('relay:view', 'map')
    localStorage.setItem('relay:prefs', JSON.stringify({ start: 'last' }))
    window.EventSource = class {
      set onmessage(fn) {
        window.publish = (s) => fn({ data: JSON.stringify(s) })
        window.publish(initial)
      }
      close() {}
    }
  }, snapshot())
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const publish = () => page.evaluate((s) => window.publish(s), snapshot())
  const map = page.getByRole('region', { name: 'Team map' }),
    dialog = page.getByRole('dialog')

  let count = 0
  const click = async (l) => {
    await l.click()
    count++
  }
  const button = (name) => page.getByRole('button', { name })
  const row = (text) => map.locator('.mi-row').filter({ hasText: text })
  await map.waitFor()
  await click(map.locator('.team-map-link').and(button(/(?=.*Ada)(?=.*Bea)/)))
  await click(map.locator('.mi-row[data-kind=delegation]').filter({ hasText: t.title }))
  await dialog.waitFor()
  await dialog.getByText(t.title, { exact: true }).first().waitFor()
  await click(dialog.locator('summary').filter({ hasText: 'Correspondence' }))
  const receipt = (text) => dialog.locator('.rd-correspondent').filter({ hasText: text })
  await receipt(q.text).waitFor()
  assert.equal(await receipt('Tuesday').count(), 1)
  await click(receipt('Gate implementation ready.'))
  await button('Add launch gate Bea working').waitFor()
  await click(button(/^Back$/))
  await click(receipt(q.text))
  await dialog.getByText(q.text, { exact: true }).first().waitFor()
  await click(button('View reply'))
  await dialog.getByText(reply.text, { exact: true }).first().waitFor()
  delete p.workers[1].run
  Object.assign(reply, { state: 'acted', actedAt: now })
  Object.assign(run, { status: 'completed', endedAt: now, after })
  Object.assign(t, { status: 'blocked', assignmentVersion: 'gate2', result: 'Added launch switch.' })
  const issue = {
    id: 'review',
    task: t.id,
    worker: t.worker,
    kind: 'review',
    title: 'Review launch gate',
    at: now + 1,
    result: t.result,
  }
  p.issues = [issue]
  await publish()
  await click(button(/Add launch gate Bea blocked/i))
  await dialog.getByText(t.title, { exact: true }).first().waitFor()
  await click(button(/^Review result Review launch/))
  await button('Accept result').first().waitFor()
  await click(button('Compare commits'))
  await page
    .getByText(/return enableLaunch/)
    .first()
    .waitFor()

  await click(button(/^Back$/))
  await button('Accept result').waitFor()
  Object.assign(issue, {
    closed: 'Accept result',
    acceptance: { at: now + 2, attempt: run.id, revision: after.revision, decisions: [] },
  })
  Object.assign(t, { status: 'completed', assignmentVersion: 'gate3' })
  await publish()
  await button('Accept result').waitFor({ state: 'hidden' })
  await dialog.getByText('Result accepted').waitFor()
  assert.equal(count, 11)
  ctx.diagnostic('From Team Map to review on scripted snapshots, ' + count + ' interactions')
  await click(dialog.getByRole('button', { name: 'Close', exact: true }))
  await map.waitFor()
  count = 0
  assert.equal(await map.locator('.mi-row[data-kind=delegation]').count(), 0)
  assert.equal(await row(t.title).count(), 5)
  assert.match(
    await row(reply.text).innerText(),
    /Ada → Bea.*Reply · Acted on.*Related task · Add launch gate/s,
  )
  await click(row('Gate implementation ready.'))
  await dialog.getByText('Gate implementation ready.', { exact: true }).waitFor()
  await click(button('Add launch gate Bea completed'))
  await click(button('View review receipt'))
  await dialog.getByText('Result accepted').waitFor()
  await click(dialog.locator('summary').filter({ hasText: 'Run history' }))
  await dialog
    .getByText(/feature-Bea/)
    .first()
    .waitFor()
  await click(button('Compare run commits'))
  await page
    .getByText(/return enableLaunch/)
    .first()
    .waitFor()
  await button(/^Back$/).click()
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await map.waitFor()
  const cue = map.locator('.mi-related')
  const news = p.messages.at(-1)
  let n = 0
  async function update(tasks, messages, extra) {
    const token = 'Map snapshot ' + ++n
    const data = { ...p, ...extra, tasks, messages: [...messages, { ...news, text: token }] }
    await page.evaluate((s) => window.publish(s), { ...snapshot(), projects: [data] })
    await row(token).waitFor()
  }
  const answered = { ...reply, task: parent.id }
  await update(p.tasks, [q, answered])
  assert.equal(await cue.count(), 3)
  assert.equal(await row(parent.title).count(), 0)
  const asking = { ...q, senderAttempt: 'ask' }
  const prior = {
    ...run,
    id: 'ask',
    turn: 'first',
    startedAt: now - 22000,
    endedAt: now - 19500,
    deliveries: [],
  }
  await update([parent, { ...t, attempts: [prior, run] }], [asking, answered])
  assert.equal(await cue.count(), 3)
  await update(p.tasks, [q, answered], { workers: [...p.workers, { ...p.workers[1], archived: true }] })
  assert.equal(await cue.count(), 0)
  for (const tasks of [
    [...p.tasks, { ...t }],
    [parent, { ...t, worker: 'Cy' }],
    [parent, { ...t, at: now + 1 }],
  ]) {
    await update(tasks, [q, answered])
    assert.equal(await cue.count(), 0)
  }
  for (const messages of [
    [answered],
    [asking, answered],
    [q, { ...answered, resume: parent.id }],
    [q, { ...answered, text: 'Wrong answer' }],
    [q, answered, { ...answered, id: 'another' }],
    [q, answered, { ...q }],
  ]) {
    await update(p.tasks, messages)
    assert.equal(await cue.count(), 1) // Only the unrelated status update is unambiguous.
  }
  await update(p.tasks, [q, answered], { activityStale: true })
  assert.equal(await cue.count(), 0)
  const other = { ...t, id: 'external', title: 'Outside assignment', parent: undefined }
  const handoff = { ...news, id: 'handoff', kind: 'handoff', text: 'Review launch status' }
  const outside = { ...news, id: 'outside', task: other.id, usageRoot: 'task:root', text: 'Related traffic' }
  const mission = { id: 'launch', goal: 'Prepare rollout', at: now, steps: [{ id: 'ship', task: parent.id }] }
  const long = { ...t, title: t.title + ' 📦'.repeat(60) }
  await update([...p.tasks.filter((x) => x !== t), long, other], [q, answered, handoff, outside], {
    missions: [mission],
  })
  await page.getByRole('combobox', { name: 'Mission filter' }).selectOption(mission.id)
  await button('Clear mission filter').waitFor()
  const edge = map.locator('.team-map-link').and(button(/(?=.*Ada)(?=.*Bea)/))
  await edge.press('Enter')
  await row(outside.text).waitFor()
  assert.equal(await row(other.title).count(), 0)
  assert.equal(await row(parent.title).count(), 0)
  assert.equal(await cue.count(), 4)
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 600 })
    const hint = row(handoff.text).locator('.mi-related')
    await hint.waitFor()
    assert.equal(await hint.innerText(), 'Related task · ' + long.title)
    assert.ok(await hint.evaluate((el) => el.scrollWidth > el.clientWidth && el.clientHeight <= 20))
    assert.ok(await map.locator('.mi-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth))
  }
  await row(reply.text).press('Enter')
  await dialog.getByText(reply.text, { exact: true }).first().waitFor()
  await button('View original question').waitFor()
  assert.deepEqual(errors, [])
  assert.deepEqual(
    calls.map((c) => c.type),
    ['changes', 'diff', 'changes', 'diff'],
  )
  for (const c of calls) {
    assert.equal(c.project, p.id)
    assert.equal(c.worker, t.worker)
    assert.equal(c.base, before.revision)
    assert.equal(c.target, after.revision)
    if (c.type === 'diff') assert.equal(c.path, 'src/gate.ts')
  }
  assert.equal(count, 5)
  ctx.diagnostic('From the retained inspector to the historical diff, ' + count + ' interactions')
})
