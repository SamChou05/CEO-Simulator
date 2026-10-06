import assert from 'node:assert/strict'
import test from 'node:test'
import { makeProject } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'

test('Run history keeps each meter with its own turn across retries, reassignment and refresh', async (t) => {
  const fixture = await detailsPage(t)
  if (!fixture) return
  const { page, errors } = fixture
  const p = makeProject('Ship', '/fixture', 'main')
  p.workers = ['Ari', 'Kim'].map((name, skin) => ({
    id: name.toLowerCase(),
    name,
    skin,
    role: 'Dev',
    chat: [],
  }))
  // The worker aggregates and checkout timestamps include unrelated activity.
  p.usage = { workers: p.workers.map(({ id }) => ({ worker: id, tokens: 98765, elapsedMs: 99000 })) }
  const attempt = (n, worker, status, meter) => ({
    id: 'run-' + n,
    turn: 'turn-' + n,
    worker,
    status,
    cwd: p.cwd,
    startedAt: n * 100000,
    endedAt: status === 'working' ? undefined : n * 100000 + 81000,
    meter,
  })
  const attempts = [
    attempt(1, 'ari', 'failed'),
    attempt(2, 'ari', 'interrupted', { tokens: 25, partial: true, elapsedMs: 3000, timePartial: true }),
    attempt(3, 'kim', 'failed', { elapsedMs: 9000 }),
    attempt(4, 'kim', 'interrupted', { tokens: 0, elapsedMs: 375 }),
    attempt(5, 'kim', 'working', { tokens: 1 }),
  ]
  p.tasks = [{ id: 'ship', title: 'Release', worker: 'kim', status: 'working', at: 1, deps: [], attempts }]
  p.workers[1].run = { task: 'ship', key: 'run-5', turn: 'turn-5' }
  const show = async (width, theme) => {
    await page.setViewportSize({ width, height: 820 })
    await page.evaluate(
      ([p, theme]) => {
        document.documentElement.dataset.theme = theme
        document.querySelector('.shade').className = 'shade panel-task'
        window.show([p, { kind: 'task', id: 'ship' }])
      },
      [p, theme],
    )
  }
  const history = page.locator('.rd-evidence')
  const rows = history.getByRole('article')
  async function check(latest) {
    for (const [n, worker, line] of [
      [1, 'Ari', 'Tokens unknown · Turn time unknown'],
      [2, 'Ari', '25 tokens (partial) · 3s turn time (partial)'],
      [3, 'Kim', 'Tokens unknown · 9s turn time'],
      [4, 'Kim', '0 tokens · 375ms turn time'],
      [5, 'Kim', latest],
    ]) {
      const row = rows.filter({ has: page.getByText('Turn turn-' + n, { exact: true }) })
      assert.ok(await row.getByText(worker, { exact: true }).isVisible())
      assert.equal(await row.locator('.rd-attempt-meter').innerText(), line)
    }
    assert.ok(await rows.evaluateAll((nodes) => nodes.every((row) => row.scrollWidth <= row.clientWidth + 1)))
  }
  await show(390, 'dark')
  await history.locator(':scope > summary').press('Enter')
  await check('1 token so far · Turn in progress')
  p.workers[1].run.key = 'different-attempt'
  await show(390, 'dark')
  await check('1 token (partial) · Turn time unknown')
  // A terminal snapshot for Kim's last turn may change only that row.
  delete p.workers[1].run
  p.tasks[0].status = 'completed'
  attempts[4] = attempt(5, 'kim', 'completed', { tokens: 67, elapsedMs: 62000 })
  await show(1280, 'light')
  await check('67 tokens · 1m 02s turn time')
  attempts[4].meter.breakdown = {
    inputTokens: 50,
    cachedInputTokens: 21,
    outputTokens: 17,
    reasoningTokens: 7,
  }
  await show(320, 'dark')
  await check('67 tokens · 1m 02s turn time\n50 input (21 cached) · 17 output (7 reasoning)')
  delete attempts[4].turn
  await show(1280, 'light')
  assert.equal(
    await rows.first().locator('.rd-attempt-meter').innerText(),
    'Tokens unknown · Turn time unknown',
  )
  p.workers.shift()
  await show(390, 'light')
  assert.equal(await rows.last().locator('.rd-name').innerText(), 'Agent unavailable')
  assert.deepEqual(await page.evaluate(() => window.events), [])
  assert.deepEqual(errors, [])
})
