import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { workspace } from './helpers/overview-baseline.mjs'

test('offline workspace summary ranks the largest dependency, distinguishes usage and opens owners or receipts', async (t) => {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1366, height: 840 }, offline: true })
  const { api, errors } = await workspace(t, page, 180)
  api.usage.workers['worker:tester'].meter = { tokens: 1234, reportedTurns: 1 }
  const task = api.tasks.find((t) => t.id === 'contract')
  const copy = structuredClone(task)
  const final = copy.attempts[0]
  const revision = 'b'.repeat(40)
  const stream = { bytes: 0, digest: 'e'.repeat(64) }
  Object.assign(final, {
    id: 'new-final',
    turn: 'new-turn',
    after: { dirty: false, revision, branch: 'fix' },
    meter: { tokens: 1234 },
  })
  Object.assign(copy, { id: 'fixed', title: 'Fixed totals', status: 'completed' })
  api.tasks.push(copy)
  const at = final.endedAt
  api.issues.push({
    ...api.issues[0],
    id: 'accepted',
    task: copy.id,
    turn: final.turn,
    at,
    closed: 'Accept result',
    checkRuns: [
      {
        id: 'passed',
        source: 'relay.json',
        name: 'test',
        status: 'passed',
        code: 0,
        revision,
        branch: 'fix',
        worker: final.worker,
        cwd: final.cwd,
        startedAt: at,
        endedAt: at + 1,
        stdout: stream,
        stderr: stream,
        finalAttempt: final.id,
        finalReview: 'accepted',
      },
    ],
    acceptance: { at: at + 2, attempt: final.id, finalCheck: 'passed', revision, decisions: [] },
  })
  await page.getByRole('button', { name: 'Overview', exact: true }).click()
  const card = page.getByRole('region', { name: 'Workspace at a glance' })
  await card.getByText(/1,234 · Partial/).waitFor()
  const button = (name) => card.getByRole('button', { name })
  await button(/Active agents 6/).click()
  assert.equal(await card.locator('.ov-skim-detail button').count(), 6)
  await button(/Reported tokens/).click()
  assert.ok((await card.innerText()).includes('Unknown'))
  await button(/Tested results 1/).click()
  await button(/Fixed totals/).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('region', { name: 'Accepted final check' }).waitFor()
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await button(/Largest blocker API · 3 downstream/).click()
  await dialog.getByRole('region', { name: 'Result comparison' }).waitFor()
  assert.match(await dialog.locator('.rd-head').innerText(), /API/)
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await page.setViewportSize({ width: 375, height: 765 })
  assert.ok(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  assert.deepEqual(errors, [])
})
