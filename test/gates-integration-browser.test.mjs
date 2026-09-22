import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { groupText } from './helpers/context-groups.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const open = async (page, query) => {
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByRole('combobox', { name: 'Search workspace' }).fill(query)
  await page.getByRole('option').filter({ hasText: query }).first().click()
}
const dialog = (page) => page.getByRole('dialog')
const button = (page, name) => dialog(page).getByRole('button', { name, exact: true })
const click = (page, name) => button(page, name).click()

async function workspace(browser, c, errors) {
  // Use the real panels and action serialization. Supply both tabs with the
  // same Coordinator snapshots instead of starting a server or provider.
  const { outputFiles } = await build({
    absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
    entryPoints: ['src/main.tsx'],
    loader: { '.woff2': 'empty' },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const context = await browser.newContext({ offline: true })
  const posts = []
  const failures = []
  const [editor, reviewer] = await Promise.all([context.newPage(), context.newPage()])
  await reviewer.setViewportSize({ width: 320, height: 600 })
  const publish = (snapshot = c.snapshot()) =>
    Promise.all([editor, reviewer].map((tab) => tab.evaluate((s) => window.publish(s), snapshot)))
  await context.route('**/*', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
    if (path === '/relay.svg') return route.fulfill({ status: 204 })
    if (path === '/api/state') return route.fulfill({ json: c.snapshot() })
    if (path !== '/api/action') {
      errors.push(path)
      return route.abort()
    }
    const action = request.postDataJSON()
    posts.push(action)
    let response
    try {
      response = { json: { result: await c.action(action) } }
    } catch (error) {
      failures.push(error.message)
      response = { status: 400, json: { error: error.message } }
    }
    return route.fulfill(response)
  })
  for (const page of [editor, reviewer]) {
    page.on('pageerror', (err) => errors.push(err.message))
    page.setDefaultTimeout(5000)
    await page.goto('https://relay.invalid/')
    await page.evaluate((snapshot) => {
      window.EventSource = class {
        set onmessage(handler) {
          window.publish = (s) => handler({ data: JSON.stringify(s) })
          window.publish(snapshot)
        }
        close() {}
      }
    }, c.snapshot())
    await page.addStyleTag({ content: outputFiles.find((f) => f.path.endsWith('.css')).text })
    await page.addScriptTag({ content: outputFiles.find((f) => f.path.endsWith('.js')).text })
    await page.locator('header h1').waitFor()
  }
  return { editor, reviewer, publish, posts, failures }
}

async function launchBrowser(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  return browser
}

function connect(db, starts) {
  const client = Object.assign(new EventEmitter(), { signedIn: true, online: true })
  client.rpc = async (method, params) => {
    assert.equal(method, 'turn/start')
    starts.push(params)
    return { turn: { id: id() } }
  }
  const c = new Coordinator(db, client, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  c.bind = async () => {}
  return c
}

test('an offline reviewer must see every cancellation and reopen a changed assignment before dispatch', async (t) => {
  const browser = await launchBrowser(t)
  if (!browser) return
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Garden', '/fixture', 'main')
  p.workers = ['Ada', 'Bea', 'Cal', 'Dan'].map((name, skin) => ({
    id: name,
    name,
    skin,
    role: 'Developer',
    chat: [],
    codex: name,
    queuePaused: name === 'Bea',
  }))
  p.paused = true
  db.save(p)
  const starts = []
  const c = connect(db, starts)
  const act = async (type, data) => {
    const result = await c.action({ type, project: p.id, key: id(), ...data })
    await flush()
    return result
  }
  const view = () => c.snapshot().projects[0]
  const title = 'Apply the approval window'
  const decision = await act('note', {
    decision: true,
    text: 'Use a 24 hour window. ' + 'pending policy review '.repeat(15),
  })
  const assignment = await act('task', {
    worker: 'Cal',
    title,
    context: 'Use staging.',
    expected: 'Keep the old policy for all other users.',
    decisionRefs: [{ id: decision, revision: 1 }],
  })
  await act('note', {
    id: decision,
    text: 'Use a 48 hour window. ' + 'documents of record '.repeat(15),
    expectedRevision: 1,
  })
  const deps = []
  for (let i = 1; i <= 5; i++)
    deps.push(
      await act('task', {
        key: 'same-prefix-00000000000' + i,
        worker: 'Bea',
        title: 'Publish API contract' + (i === 5 ? ' for partners' : ''),
        files: 'stage-' + i + '.ts',
      }),
    )
  const ship = await act('task', { worker: 'Ada', title: 'Prepare release', deps, codeDeps: deps.slice(3) })
  for (const key of deps.slice(0, 4)) await act('cancel', { id: key })
  await act('pause', { paused: false })
  const issue = () => view().issues.find((i) => i.task === ship)
  assert.deepEqual(issue().cancelledPrerequisites, deps.slice(0, 4))
  const errors = []
  const { editor, reviewer, publish, posts, failures } = await workspace(browser, c, errors)
  const task = (key) => view().tasks.find((t) => t.id === key)
  // Hold the live feed until the server has rejected the stale POST. The
  // fifth cancellation leaves the consumer's own version unchanged.
  const check = dialog(reviewer).getByRole('checkbox')
  const skip = 'Skip cancelled prerequisites'
  await open(reviewer, 'A prerequisite was cancelled')
  await dialog(reviewer).locator('h3.rd-title').waitFor()
  const rows = dialog(reviewer).locator('.rd-cancellations .rd-row')
  assert.equal(await rows.count(), 4)
  for (let i = 0; i < 4; i++) {
    assert.match(await rows.nth(i).innerText(), new RegExp(deps[i].slice(-8)))
    assert.match(await rows.nth(i).innerText(), new RegExp('stage-' + (i + 1)))
  }
  await rows.nth(3).press('Enter')
  await dialog(reviewer).getByText('stage-4.ts', { exact: true }).waitFor()
  await click(reviewer, 'Back')
  await check.check()
  await open(editor, 'Publish API contract for partners')
  await click(editor, 'Cancel task')
  await click(editor, 'Confirm cancellation')
  await dialog(editor).waitFor({ state: 'hidden' })
  assert.deepEqual(issue().cancelledPrerequisites, deps)
  await click(reviewer, skip)
  await reviewer.getByText(/cancelled prerequisites changed/i).waitFor()
  await reviewer.getByText(/change wasn’t confirmed/).waitFor()
  assert.ok(await button(reviewer, skip).isDisabled())
  assert.ok(!(await check.isChecked()))
  assert.deepEqual(task(ship).deps, deps)
  assert.equal(starts.length, 0)
  await publish()
  await reviewer.getByText('Cancelled prerequisites (5)').waitFor()
  assert.equal(await check.isChecked(), false)
  assert.equal(await rows.count(), 5)
  assert.equal(
    await dialog(reviewer)
      .getByRole('button', { name: /Require code/ })
      .count(),
    2,
  )
  await dialog(reviewer).evaluate((el) => (el.scrollTop = el.scrollHeight))
  assert.ok(
    await button(reviewer, skip).evaluate((el) => {
      const rect = el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
    }),
  )
  assert.ok(await dialog(reviewer).evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await reviewer.locator('.toast').click()
  await check.check()
  await click(reviewer, skip)
  await dialog(reviewer).waitFor({ state: 'hidden' })
  await flush()
  assert.equal(starts.length, 1)
  assert.deepEqual(task(ship).deps, [])
  assert.deepEqual(task(ship).codeDeps, [])
  await publish()
  assert.deepEqual(issue().cancelledPrerequisites, deps)
  assert.deepEqual(
    posts.filter((a) => a.type === 'resolve').map((a) => a.cancelledPrerequisites),
    [deps.slice(0, 4), deps],
  )
  // First try an old version before the assignment update arrives.
  await open(reviewer, title)
  await open(editor, title)
  await click(editor, 'Edit')
  await dialog(editor).locator('[name=context]').fill('Use production.')
  await click(editor, 'Save changes')
  await dialog(editor).waitFor({ state: 'hidden' })
  assert.equal(task(assignment).context, 'Use production.')
  await click(reviewer, 'Use v2')
  await reviewer
    .getByText(/assignment changed/i)
    .first()
    .waitFor()
  assert.equal(starts.length, 1)
  await publish()
  await reviewer.getByText('Use production.').waitFor()
  await reviewer.locator('.toast').click()
  assert.ok(await button(reviewer, 'Use v2').isHidden())
  await click(reviewer, 'Review updated task')
  await button(reviewer, 'Use v2').waitFor()
  await open(editor, title)
  await click(editor, 'Edit')
  await dialog(editor).locator('[name=context]').fill('Use other tenants.')
  await dialog(editor).getByLabel('Assign to').selectOption('Dan')
  await click(editor, 'Save changes')
  await dialog(editor).waitFor({ state: 'hidden' })
  // Now let a second update arrive with the reviewer scrolled past the
  // assignee and still holding Space. A fresh task panel must reveal Dan.
  await button(reviewer, 'Use v2').evaluate((el) => el.scrollIntoView({ block: 'end' }))
  await button(reviewer, 'Use v2').focus()
  await reviewer.keyboard.down('Space')
  await publish()
  await dialog(reviewer).getByText('Use other tenants.').waitFor()
  await reviewer.keyboard.up('Space')
  assert.ok(await button(reviewer, 'Use v2').isHidden())
  await button(reviewer, 'Review updated task').scrollIntoViewIfNeeded()
  assert.equal(posts.filter((a) => a.type === 'confirmDecision').length, 1)
  await click(reviewer, 'Review updated task')
  await dialog(reviewer).getByText('Dan', { exact: true }).waitFor()
  await dialog(reviewer).getByText('Use other tenants.', { exact: true }).waitFor()
  await click(reviewer, 'Use v2')
  await dialog(reviewer).getByText('Pinned v2').waitFor()
  assert.deepEqual(
    starts.map((start) => start.threadId),
    ['Ada', 'Dan'],
  )
  assert.equal(posts.filter((a) => a.type === 'confirmDecision').length, 2)
  assert.equal(failures.length, 2)
  assert.deepEqual(errors, [])
})

test('Inbox opens a held handoff and its confirmed guidance survives restart before dispatch', async (t) => {
  const browser = await launchBrowser(t)
  if (!browser) return
  const cwd = mkdtempSync(join(tmpdir(), 'relay-guidance-'))
  const file = join(cwd, 'project.sqlite')
  let db = new Store(file)
  t.after(() => {
    db.close()
    rmSync(cwd, { recursive: true, force: true })
  })
  const p = makeProject('Guide', cwd, 'main')
  p.paused = true
  p.workers = ['Ada', 'Ben'].map((name, skin) => ({
    id: name,
    name,
    skin,
    role: 'Editor',
    chat: [],
    codex: name,
  }))
  const atMove = { revision: 1, decisions: [{ id: 'format', revision: 1 }] }
  const reviewed = { revision: 2, decisions: [{ id: 'format', revision: 2 }] }
  p.brief.goals = 'Original plan'
  p.notes = [{ id: 'format', decision: true, text: 'Original rule', at: 1 }]
  p.tasks = [
    {
      id: 'guide',
      title: 'Publish guide',
      worker: 'Ben',
      status: 'queued',
      deps: [],
      at: 1,
      attempts: [{ id: 'source', worker: 'Ada', status: 'failed', startedAt: 2, endedAt: 3, cwd }],
      moveNote: { worker: 'Ben', attempt: 'source', holdForBrief: true, previewMatched: true, atMove },
    },
  ]
  db.save(p)
  const starts = [],
    errors = []
  const c = connect(db, starts)
  const { editor, reviewer: page, publish, posts, failures } = await workspace(browser, c, errors)
  await open(editor, 'Publish guide')
  await click(editor, 'Cancel task')
  await button(editor, 'Confirm cancellation').waitFor()
  const action = (type, data) => ({ type, project: p.id, key: id(), ...data })
  await c.action(
    action('brief', {
      expectedRevision: 1,
      goals: 'Updated plan',
      constraints: 'Offline only. '.repeat(32),
      conventions: '',
    }),
  )
  await c.action(action('note', { id: 'format', text: 'Use ISO dates', expectedRevision: 1 }))
  await publish()
  // An invalidated cancellation review in the other tab must not hide
  // the new guidance action or keep a stale cancel command enabled.
  await dialog(editor).getByText('The assignment changed. Review it again.').waitFor()
  await dialog(editor).getByText('Review shared guidance', { exact: true }).waitFor()
  assert.equal(await button(editor, 'Confirm cancellation').count(), 0)
  await page.getByRole('button', { name: /^Open inbox/ }).click()
  await page
    .locator('.decision-row')
    .filter({ hasText: 'Review shared guidance for “Publish guide”' })
    .click()
  const modal = dialog(page)
  await modal.getByText('Review shared guidance', { exact: true }).click()
  const preview = modal.getByRole('region', { name: 'Current shared guidance' })
  await preview.getByText('Use ISO dates', { exact: true }).scrollIntoViewIfNeeded()
  assert.match(await preview.innerText(), /Updated plan/)
  assert.ok(await preview.evaluate((el) => el.scrollTop > 0 && el.scrollWidth <= el.clientWidth + 1))
  assert.deepEqual(posts, [])
  await click(page, 'Confirm current guidance')
  await modal.getByText(/Guidance confirmed · Brief v2/).waitFor()
  assert.deepEqual(
    posts.map((a) => [a.type, a.task, a.worker, a.brief]),
    [['confirmMoveBrief', 'guide', 'Ben', reviewed]],
  )
  assert.deepEqual(failures, [])
  assert.equal(starts.length, 0)

  // Release the queue only after reloading the confirmed versions from SQLite.
  db.close()
  db = new Store(file)
  const restarted = connect(db, starts)
  await restarted.action(action('pause', { paused: false }))
  await flush()
  assert.deepEqual(
    starts.map((s) => s.threadId),
    ['Ben'],
  )
  const [turn] = starts
  assert.equal(turn.input[0].text, 'Publish guide')
  assert.match(groupText(turn.additionalContext), /Updated plan.*Use ISO dates/s)
  assert.doesNotMatch(JSON.stringify(turn), /Original rule|Original plan|holdForBrief|confirmedBrief/)
  const [source, attempt] = db.load()[0].tasks[0].attempts
  assert.equal(turn.clientUserMessageId, attempt.id)
  assert.equal(attempt.moveNote.attempt, source.id)
  assert.deepEqual(attempt.moveNote.atMove, atMove)
  assert.deepEqual(attempt.moveNote.confirmedBrief, reviewed)
  assert.deepEqual(attempt.brief, reviewed)

  await publish(restarted.snapshot())
  await modal.getByText('Run history (2)').click()
  const receipt = modal.locator('[data-attempt="' + attempt.id + '"] .rd-continuation-preview')
  await receipt.locator(':scope > summary').click()
  assert.match(await receipt.innerText(), /Updated guidance confirmed · Brief v2/)
  assert.doesNotMatch(await receipt.innerText(), /Note text unavailable/)
  await receipt.getByText('Compare shared context').click()
  assert.match(
    await receipt.innerText(),
    /At reassignment · Brief v1.*Original plan.*At dispatch · Brief v2.*Updated plan/s,
  )
  assert.equal(posts.length, 1)
  assert.deepEqual(errors, [])
})
