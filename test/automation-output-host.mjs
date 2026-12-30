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
