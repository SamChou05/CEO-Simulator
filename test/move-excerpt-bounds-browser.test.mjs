import assert from 'node:assert/strict'
import test from 'node:test'
import { prerequisiteReports } from '../server/prerequisite-reports.mjs'
import { detailsPage } from './helpers/details-page.mjs'

for (const more of [true, false])
  test('Reassign shows when an accepted excerpt could ' + (more ? 'grow' : 'shrink'), async (t) => {
    const browser = await detailsPage(t)
    if (!browser) return
    const { page, errors } = browser
    await page.setViewportSize({ width: 320, height: 600 })
    await page.locator('.shade').evaluate((el) => (el.className = 'shade panel-task'))

    // Switch from a long title to a short result, then test the opposite change.
    const prefix = 'Do not deploy before migration. '
    const accepted = Array.from({ length: 19 }, (_, index) => ({
      id: 'region-' + index,
      worker: 'Cam',
      title: 'Check region ' + index,
      at: 3 + index,
      deps: [],
      status: 'completed',
      result: prefix.padEnd(more ? 3449 : 3400, '验'),
    }))
    const pending = {
      id: 'payments',
      worker: 'Cam',
      title: more ? 'Validate payment records. '.repeat(12) : 'Check payments',
      at: 22,
      deps: [],
      status: 'blocked',
    }
    const deps = [...accepted, pending]
    const task = {
      id: 'deploy',
      title: 'Prepare deployment',
      worker: 'Ada',
      status: 'failed',
      at: 1,
      assignmentVersion: 'v1',
      attempts: [{ id: 'source', worker: 'Ada', status: 'failed', startedAt: 1, endedAt: 2 }],
      deps: deps.map((d) => d.id),
    }
    const p = {
      id: 'p',
      name: 'Checkout',
      branch: 'main',
      cwd: '/fixture',
      workers: ['Ada', 'Ben', 'Cam'].map((name, skin) => ({
        id: name,
        name,
        skin,
        role: 'Engineer',
        chat: [],
        missionVersion: name + '-profile',
      })),
      tasks: [task, ...deps],
      notes: [],
      messages: [],
      issues: [],
      events: [],
    }
    await page.evaluate(
      (args) => window.show(args),
      [p, { kind: 'task', id: task.id }, { online: true, signedIn: true, projects: [p] }],
    )
    await page.getByRole('button', { name: 'Reassign', exact: true }).press('Enter')
    await page.getByLabel('Reassign to').selectOption('Ben')
    await page.locator('summary').filter({ hasText: 'Preview prerequisite results' }).press('Enter')
    const reports = page.getByRole('region', { name: 'Prerequisite results' })
    await reports.waitFor()
    const rows = reports.getByRole('article')
    const preview = rows.first().locator('.rd-move-excerpt')
    const current = prerequisiteReports(deps)[0].text
    const alternate = prerequisiteReports([
      ...accepted,
      { ...pending, status: 'completed', result: more ? 'Done' : '验'.repeat(3400) },
    ])[0].text
    assert.equal(current.startsWith(prefix), !more)
    assert.equal(alternate.startsWith(prefix), more)
    assert.equal(await preview.textContent(), current)
    const note = reports.getByText(/Excerpts share a size limit/)
    assert.equal(await note.count(), 1)
    assert.ok(await note.isVisible())
    const summaries = rows
      .locator('summary')
      .filter({ hasText: more ? 'If more space is available' : 'If less space is available' })
    assert.equal(await summaries.count(), 19)
    assert.equal(await rows.last().locator('details').count(), 0)
    const expanded = rows.first().locator('.rd-alternate-excerpt')
    assert.equal(await expanded.isVisible(), false)
    await summaries.first().press('Enter')
    await expanded.waitFor()
    assert.equal(await expanded.textContent(), alternate)
    const marked = (more ? expanded : preview).locator('mark')
    assert.equal((await marked.textContent()) + (more ? current : alternate), more ? alternate : current)
    assert.equal(await (more ? preview : expanded).locator('mark').count(), 0)
    assert.equal(await preview.textContent(), current)
    assert.ok(
      await reports.evaluate(
        (el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth,
      ),
    )
    await reports.getByRole('checkbox', { name: 'Include future R20 excerpt · payments' }).press('Space')
    assert.equal(await note.count(), 0)
    assert.equal(await rows.locator('details').count(), 0)
    assert.equal(await preview.textContent(), more ? alternate : current)
    assert.deepEqual(await page.evaluate(() => window.events), [])
    assert.deepEqual(errors, [])
  })
