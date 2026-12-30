import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { chromium } from 'playwright'
import { routineJobs } from '../server/routine-jobs.mjs'
import { routineStore } from '../server/routine-store.mjs'
import { Store } from '../server/store.mjs'
import { button, poll } from './helpers/loopback-host.mjs'
import { relayServer } from './helpers/relay-server.mjs'

const report = { title: 'Weekly orchard report', output: 'Final figures: 13 orders.\nCheck again on Friday.' }

// Use the real scheduler and SQLite history, with no connected provider.
async function seed(t, path, space) {
  const store = new Store(path)
  const { db } = store
  const jobs = routineJobs(db, () => report)
  try {
    const routine = { name: 'Weekly review', instructions: 'Summarize status.', fields: ['Progress'] }
    routineStore(db, { action: 'create', space, routine })
    routineStore(db, {
      action: 'save',
      space,
      revision: 1,
      entry: { id: randomUUID(), title: report.title, inputs: ['Old'], output: 'Different figures.' },
    })
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
    jobs.act(space, {
      action: 'schedule',
      id: randomUUID(),
      revision: 1,
      dueAt: Date.now() + 50,
      plan: { instructions: routine.instructions, inputs: ['13'], preference: '', account: '' },
    })
    t.mock.timers.tick(100)
    await jobs.tick()
    assert.equal(jobs.list(space)[0].runs[0].status, 'complete')
  } finally {
    t.mock.timers.reset()
    jobs.stop()
    store.close()
  }
}

test('a scheduled report shows where to recover a previous draft and identifies matching saves across windows and restart', async (t) => {
  const relay = relayServer('output-review', { built: true })
  const space = 'custom-' + randomUUID()
  let context
  t.after(() => relay.cleanup(context))
  await seed(t, relay.db, space)
  const url = await relay.start()
  async function launch() {
    context = await chromium.launchPersistentContext(join(relay.home, 'profile'), {
      viewport: { width: 840, height: 560 },
    })
    context.setDefaultTimeout(6500)
    await context.route('**/*', (route) => {
      const target = new URL(route.request().url())
      return target.origin === url && !target.pathname.endsWith('-assist') ? route.continue() : route.abort()
    })
    await context.addInitScript((id) => sessionStorage.setItem('relay:desk', id), space)
  }
  async function review(working) {
    const page = await context.newPage()
    await page.goto(url)
    if (working) {
      await page.getByLabel('Entry title', { exact: true }).fill('Unfinished notes')
      await page.getByLabel('Output', { exact: true }).fill('Private draft')
    }
    await button(page, 'Automations').click()
    await page.getByRole('button', { name: /^Run history/ }).click()
    await page.locator('.automation-runs summary').click()
    assert.equal(await page.locator('.automation-runs pre').innerText(), report.output)
    return page
  }
  const match = (page) => page.getByText('Saved from this run · ' + report.title, { exact: true })
  await launch()
  const a = await review(true)
  const b = await review(false)
  assert.equal(await match(b).count(), 0)
  await button(a, 'Open as draft').click()
  const output = a.getByLabel('Output', { exact: true })
  assert.equal(await output.inputValue(), report.output)
  assert.equal(await a.getByLabel('Progress', { exact: true }).inputValue(), '')
  const notice = a.getByText('Find your previous draft in Draft recovery.')
  await poll(
    async () =>
      notice.evaluate((p) => {
        const { top, bottom, x } = p.getBoundingClientRect()
        return top >= 0 && bottom <= innerHeight && document.elementFromPoint(x + 5, (top + bottom) / 2) === p
      }),
    'visible draft recovery guidance',
  )
  assert.ok(await output.evaluate((el) => el === document.activeElement))
  await button(a, 'Save entry').click()
  await match(b).waitFor()
  assert.equal(
    await button(b, 'Open as draft').getAttribute('aria-describedby'),
    await match(b).getAttribute('id'),
  )
  await context.close()
  await relay.stop()
  assert.equal(await relay.start(), url)
  await launch()
  const c = await review(false)
  await match(c).waitFor()
  await button(c, 'Close automations').click()
  await button(c, 'Review draft: Unfinished notes').click()
  const copy = c.getByRole('dialog', { name: 'Review browser draft' })
  assert.equal(await copy.locator('textarea').last().inputValue(), 'Private draft')
})

test('two editors of one scheduled run require a deliberate second save even after the first report is edited', async (t) => {
  const relay = relayServer('output-duplicate', { built: true })
  const space = 'custom-' + randomUUID()
  let context
  t.after(() => relay.cleanup(context))
  await seed(t, relay.db, space)
  const url = await relay.start()
  const edited = { title: 'Reconciled orchard report', output: 'Confirmed 14 orders.\nInclude late pickup.' }
  async function launch() {
    context = await chromium.launchPersistentContext(join(relay.home, 'profile'), {
      viewport: { width: 1024, height: 640 },
    })
    context.setDefaultTimeout(6500)
    await context.route('**/*', (route) => {
      const target = new URL(route.request().url())
      return target.origin === url && !target.pathname.endsWith('-assist') ? route.continue() : route.abort()
    })
    await context.addInitScript((id) => sessionStorage.setItem('relay:desk', id), space)
  }
  async function history(existing) {
    const page = existing ?? (await context.newPage())
    if (!existing) await page.goto(url)
    await button(page, 'Automations').click()
    await page.getByRole('button', { name: /^Run history/ }).click()
    await page.locator('.automation-runs summary').click()
    assert.equal(await page.locator('.automation-runs pre').innerText(), report.output)
    return page
  }
  const title = (page) => page.getByLabel('Entry title', { exact: true })
  const output = (page) => page.getByLabel('Output', { exact: true })
  function entries() {
    const db = new DatabaseSync(relay.db, { readOnly: true })
    try {
      const { id: runId } = db.prepare('SELECT id FROM desk_routine_runs').get()
      const rows = db
        .prepare('SELECT data FROM desk_routine_entries WHERE space=? ORDER BY sequence')
        .all(space)
        .map(({ data }) => JSON.parse(data))
      return { runId, rows }
    } finally {
      db.close()
    }
  }
  await launch()
  const a = await history()
  const b = await history()
  for (const page of [a, b]) {
    await button(page, 'Open as draft').click()
    assert.equal(await title(page).inputValue(), report.title)
    assert.equal(await output(page).inputValue(), report.output)
    assert.ok(await button(page, 'Save entry').isEnabled())
  }
  await title(a).fill(edited.title)
  await output(a).fill(edited.output)
  await button(a, 'Save entry').click()
  await button(b, 'Open ' + edited.title).waitFor()
  const save = button(b, 'Save entry')
  assert.ok(await save.isVisible())
  assert.ok(await save.isDisabled(), 'Save entry should be disabled after the edit appears in History')
  await b.getByText('This report was already saved. Your draft is still here.', { exact: true }).waitFor()
  const separate = button(b, 'Save as another entry')
  const visible = (el) => {
    const { left, top, bottom, width } = el.getBoundingClientRect()
    return [top + 1, bottom - 1].every((y) => el.contains(document.elementFromPoint(left + width / 2, y)))
  }
  assert.ok(await separate.evaluate(visible))
  await b.reload()
  await separate.waitFor()
  assert.ok(await save.isDisabled())
  assert.equal(await title(b).inputValue(), report.title)
  assert.equal(await output(b).inputValue(), report.output)
  const { rows, runId } = entries()
  assert.equal(rows.length, 2)
  assert.equal(rows[0].output, 'Different figures.')
  assert.equal(rows[0].runId, undefined)
  assert.equal(rows[1].runId, runId)
  assert.equal(rows[1].title, edited.title)
  assert.equal(rows[1].output, edited.output)

  // Check before the second save too, while no title/output pair matches the run.
  const savedRun = (page) => page.locator('.automation-runs details[open]').getByText(/Saved from this run/)
  await savedRun(await history(a)).waitFor()
  await a.setViewportSize({ width: 840, height: 560 })
  await button(a, 'Open as draft').click()
  const copy = button(a, 'Save as another entry')
  await poll(() => copy.evaluate(visible), 'separate save visible after reopening a reviewed run')
  await separate.press('Enter')
  await button(b, 'Open ' + report.title)
    .nth(1)
    .waitFor()
  const after = entries().rows
  assert.equal(after.length, 3)
  assert.deepEqual(after.slice(0, 2), rows)
  assert.notEqual(after[2].id, rows[1].id)
  assert.equal(after[2].title, report.title)
  assert.equal(after[2].output, report.output)
  assert.equal(after[2].runId, undefined)

  await context.close()
  await relay.stop()
  assert.equal(await relay.start(), url)
  await launch()
  await savedRun(await history()).waitFor()
  assert.deepEqual(entries().rows, after)
})

test('a scheduled report decision survives a competing window and restart without changing its copies or other drafts', async (t) => {
  const relay = relayServer('report-decision', { built: true })
  const space = 'custom-' + randomUUID()
  const release = Promise.withResolvers()
  let context
  t.after(async () => {
    release.resolve()
    await relay.cleanup(context)
  })
  await seed(t, relay.db, space)
  const url = await relay.start()
  const endpoint = url + '/api/desks/automations'
  const writes = []
  const unrelated = {
    'Entry title': 'Nursery restock',
    Progress: 'Order fruit crates from the nursery.',
    Output: 'Private notes for next month.\nConfirm delivery before Monday.',
  }
  const edited = { 'Entry title': 'Reconciled order count', Output: 'Include the pickup. Fourteen orders.' }

  async function launch() {
    context = await chromium.launchPersistentContext(join(relay.home, 'profile'), {
      viewport: { width: 1024, height: 640 },
    })
    context.setDefaultTimeout(8500)
    await context.addInitScript((id) => sessionStorage.setItem('relay:desk', id), space)
    await context.route('**/*', (route) => {
      const request = route.request()
      const target = new URL(request.url())
      if (target.origin !== url || target.pathname.endsWith('-assist')) {
        writes.push(target.pathname)
        return route.abort()
      }
      if (request.url() === endpoint && request.postDataJSON().action !== 'inspect')
        writes.push(request.postDataJSON())
      return route.continue()
    })
  }
  async function inspect(resource = 'automations') {
    const response = await fetch(url + '/api/desks/' + resource, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({ action: 'inspect', space }),
    })
    assert.equal(response.status, 200)
    return (await response.json()).result
  }
  const run = (page) => page.locator('.automation-runs details[open]')
  const field = (page, name) => page.getByLabel(name, { exact: true })
  async function history(page, draft = {}) {
    if (!page) {
      page = await context.newPage()
      await page.goto(url)
    }
    for (const [name, value] of Object.entries(draft)) await field(page, name).fill(value)
    await button(page, 'Automations').click()
    await page.getByRole('button', { name: /^Run history/ }).click()
    await page.locator('.automation-runs summary').click()
    assert.equal(await run(page).locator('pre').innerText(), report.output)
    return page
  }
  const status = (page, label) => run(page).locator('summary').filter({ hasText: label }).waitFor()
  const decision = (page) =>
    page.waitForResponse(
      (response) =>
        response.url() === endpoint && response.request().postDataJSON().action === 'review-report',
    )
  async function decide(page, name, label) {
    const [response] = await Promise.all([decision(page), button(run(page), name).click()])
    assert.equal(response.status(), 200)
    await status(page, label)
    assert.equal(await run(page).locator('pre').innerText(), report.output)
    assert.ok(await button(run(page), 'Open as draft').isEnabled())
  }

  await launch()
  const a = await history()
  const b = await history(undefined, unrelated)
  await button(run(a), 'Open as draft').click()
  for (const [name, value] of Object.entries(edited)) await field(a, name).fill(value)
  await button(a, 'Save entry').click()
  await run(b)
    .getByText('Saved from this run · ' + edited['Entry title'])
    .waitFor()
  await history(a)
  const copies = await inspect('routines')
  assert.equal(copies.entries[0].title, edited['Entry title'])
  assert.equal(copies.entries[0].output, edited.Output)
  const original = await inspect()
  const job = original.jobs[0]
  const runId = job.runs[0].id
  assert.equal(copies.entries[0].runId, runId)
  const request = (expected, decision) => ({
    space,
    action: 'review-report',
    id: job.id,
    runId,
    expected,
    decision,
  })
  async function check(base, version, decision) {
    const expected = structuredClone(base)
    expected.jobs[0].runs[0].review = { version, decision }
    assert.deepEqual(await inspect(), expected)
    assert.deepEqual(await inspect('routines'), copies)
  }
  assert.ok(await button(run(a), 'Accept report').isVisible(), 'Completed runs need an Accept report button')
  assert.ok(await button(run(b), 'Decline report').isVisible(), 'Completed runs need a Decline report button')
  await status(a, 'Needs review')
  await status(b, 'Needs review')
  assert.deepEqual(writes, [])

  // Both windows read version 0. Delay only the second window's POST so the
  // real server receives it after the first window has accepted the report.
  await b.route(endpoint, async (route) => {
    if (route.request().postDataJSON().action === 'review-report') await release.promise
    await route.fallback()
  })
  const [stale] = await Promise.all([
    b.waitForRequest((r) => r.url() === endpoint && r.postDataJSON().action === 'review-report'),
    button(run(b), 'Decline report').click(),
  ])
  await decide(a, 'Accept report', 'Accepted')
  // A second click in place now lands on Undo. It must not reverse the decision.
  await a.mouse.down()
  await a.mouse.up()
  await a.getByRole('alert').filter({ hasText: 'Report updated.' }).waitFor()
  await status(a, 'Accepted')
  release.resolve()
  assert.equal((await stale.response())?.status(), 409)
  await status(b, 'Accepted')
  await b.getByRole('alert').filter({ hasText: 'This report was already accepted.' }).waitFor()
  await check(original, 1, 'accepted')
  assert.deepEqual(writes, [request(0, 'accepted'), request(0, 'declined')])
  await button(b, 'Close automations').click()
  for (const [name, value] of Object.entries(unrelated))
    assert.equal(await field(b, name).inputValue(), value)

  await context.close()
  await relay.stop()
  assert.equal(await relay.start(), url)
  await launch()
  const c = await history()
  await status(c, 'Accepted')
  const restarted = await inspect()
  assert.equal(restarted.jobs[0].runs.length, 1)
  assert.deepEqual(await inspect('routines'), copies)
  assert.deepEqual(restarted.jobs[0].runs[0], {
    ...job.runs[0],
    review: { version: 1, decision: 'accepted' },
  })
  assert.equal(writes.length, 2)
  await decide(c, 'Undo decision', 'Needs review')
  await check(restarted, 2, 'pending')
  await decide(c, 'Decline report', 'Declined')
  await check(restarted, 3, 'declined')
  await decide(c, 'Undo decision', 'Needs review')
  await check(restarted, 4, 'pending')
  assert.deepEqual(writes.slice(2), [request(1, 'pending'), request(2, 'declined'), request(3, 'pending')])
  await button(c, 'Close automations').click()
  await button(c, 'Review draft: ' + unrelated['Entry title']).click()
  await button(c.getByRole('dialog', { name: 'Review browser draft' }), 'Reopen draft').click()
  for (const [name, value] of Object.entries(unrelated))
    assert.equal(await field(c, name).inputValue(), value)
})
