import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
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
  const match = (page) => page.getByText(/A saved entry has this title and output/)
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
