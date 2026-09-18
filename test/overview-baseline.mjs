// Opt in with node --test test/overview-baseline.mjs. Automated routing and
// responsiveness only. A developer's decision time needs a separate human trial.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { groupText } from './helpers/context-groups.mjs'
import { workspace } from './helpers/overview-baseline.mjs'

const period = 50
const round = (n) => Math.round(n * 10) / 10
function distribution(samples) {
  const values = samples.map((x) => x.end - x.start).sort((a, b) => a - b)
  const percentile = (n) => round(values[Math.ceil((values.length * n) / 100) - 1])
  return { samples: values.length, p50: percentile(50), p95: percentile(95), max: round(values.at(-1)) }
}

// Start on the real browser event, excluding Playwright locator/actionability
// waits. Stop at the first animation frame with matching rendered DOM. This is
// a render opportunity, not a hardware presentation or network measurement.
async function time(page, control, selector, expected = '', input) {
  await page.evaluate(
    ({ selector, expected, type }) => {
      window.sample = null
      document.addEventListener(
        type,
        (event) => {
          const start = event.timeStamp
          function tick() {
            const element = document.querySelector(selector)
            if (element?.getClientRects().length && element.textContent.includes(expected))
              window.sample = { start, end: performance.now() }
            else requestAnimationFrame(tick)
          }
          requestAnimationFrame(tick)
        },
        { once: true, capture: true },
      )
    },
    { selector, expected, type: input ? 'input' : 'click' },
  )
  if (input) await control.fill(input)
  else await control.click()
  await page.waitForFunction(() => window.sample)
  return page.evaluate(() => window.sample)
}

// Check the visible part of the dialog before Playwright can scroll a target into view.
function inReview(el) {
  const rect = el.getBoundingClientRect()
  const modal = el.closest('.modal')
  const bounds = modal.getBoundingClientRect()
  return (
    rect.height > 0 &&
    rect.top >= modal.querySelector('.rd-head').getBoundingClientRect().bottom &&
    rect.bottom <= Math.min(bounds.bottom, window.innerHeight) &&
    rect.left >= bounds.left &&
    rect.right <= bounds.right
  )
}

async function counts(page) {
  return page.evaluate(() => {
    const total = (label) =>
      Number(document.querySelector('.ov-actions[aria-label="' + label + '"] h2 span')?.textContent || 0)
    return { needsYou: total('Needs you'), workToCheck: total('Work to check') }
  })
}

test('offline Overview coordination and interaction baseline', async (t) => {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const viewport = { width: 1440, height: 940 }
  const page = await browser.newPage({ viewport, offline: true, serviceWorkers: 'block' })
  const { api, agents, starts, streams, projects, actions, errors } = await workspace(t, page, period)
  const clock = () => page.evaluate(() => ({ at: performance.now(), frames: window.framesReceived }))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const begin = await clock()
  const first = await time(
    page,
    button('Overview'),
    '[aria-label="Needs you"] .ov-main',
    '3 downstream tasks',
  )
  const before = await counts(page)
  assert.equal(before.needsYou, 3)
  const top = page.getByRole('region', { name: 'Needs you' }).locator('.ov-main').first()
  assert.match(await top.innerText(), /API · Ari/)
  const [issue] = api.issues
  assert.equal(issue.worker, 'owner')
  assert.equal(await top.locator('strong').innerText(), issue.title)
  const opened = await time(page, top, '.rd-issue [aria-label="Result comparison"]', issue.result)
  const dialog = page.getByRole('dialog')
  assert.equal(await dialog.locator('.rd-identity').first().innerText(), 'Ari')
  assert.match(await dialog.locator('.rd-head').innerText(), /API · main/)
  assert.equal(await page.evaluate(() => localStorage.getItem('relay:project')), 'web')
  await dialog.getByText(/3 downstream tasks/).click()
  await dialog.getByRole('button', { name: /Implement expiry checks.*Mira.*waiting/i }).waitFor()
  const approve = button('Accept result')
  const offscreen = await approve.evaluate(
    (el) =>
      el.getBoundingClientRect().bottom >
      Math.min(window.innerHeight, el.closest('.modal').getBoundingClientRect().bottom),
  )
  assert.equal(offscreen, false)
  assert.ok(await approve.evaluate(inReview))
  assert.ok(await dialog.getByRole('region', { name: 'Result comparison' }).evaluate(inReview))
  assert.equal(await dialog.evaluate((el) => el.scrollTop), 0)
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/state'))
  const acted = await time(page, approve, '.ov-actions[aria-label="Needs you"] h2 span', '2')
  assert.ok((await saved).ok())
  // The snapshot can replace the review editor before the POST returns.
  // The local acceptance must return to the queue without an extra dismissal.
  await dialog.waitFor({ state: 'hidden' })
  await page.waitForFunction((n) => window.framesReceived >= n, (await clock()).frames + 2)
  const receiptStillOpen = await dialog.isVisible()
  assert.equal(receiptStillOpen, false)
  const after = await counts(page)
  assert.equal(after.needsYou, 2)
  assert.equal(issue.closed, 'Accept result')
  assert.equal(issue.acceptance.attempt, 'api-submission')
  assert.ok(projects.filter((p) => p !== api).every((p) => !p.issues[0].closed))
  const consumer = api.workers.find((w) => w.id === 'builder')
  assert.equal(consumer.run?.task, 'implement')
  const next = starts.find((s) => s.threadId === consumer.codex)
  assert.equal(next.cwd, api.cwd)
  const active = JSON.parse(next.additionalContext.relayActive.value)
  assert.equal(active.worker, consumer.id)
  assert.equal(active.task, consumer.run.task)
  const [source] = JSON.parse(
    groupText(next.additionalContext).split('Prerequisite sources: ')[1].split('\n')[0],
  )
  assert.equal(source.worker, issue.worker)
  assert.equal(source.task, issue.task)
  assert.equal(source.lastAttempt.id, issue.acceptance.attempt)
  assert.equal(JSON.parse(groupText(next.additionalContext, 'relayResults'))[0].text, issue.result)

  // Start the switch series in Office so every sample is Office to Office.
  await button('Open Web office').click()
  await page.getByRole('heading', { name: 'Web', exact: true, level: 1 }).waitFor()
  const projectsStart = await clock()
  const switches = []
  const names = ['QA', 'API', 'Web']
  for (let i = 0; i < 30; i++) {
    const name = names[i % names.length]
    const target = page.locator('.project-name').filter({ hasText: name })
    switches.push(await time(page, target, '.station [aria-label="Open Ari · ' + name + ' reviewer"]'))
    assert.equal(await page.evaluate(() => localStorage.getItem('relay:project')), name.toLowerCase())
  }
  const projectsEnd = await clock()
  await page.locator('.open-search').click()
  await button('Agents').click()
  const box = page.getByRole('combobox', { name: 'Search workspace' })
  const inputStart = await clock()
  const inputs = []
  for (let i = 0; i < 30; i++) {
    const name = names[i % names.length]
    inputs.push(
      await time(
        page,
        box,
        '#quick-results [role=option]:only-child small',
        name + ' · ' + name + ' reviewer',
        name + ' Ari',
      ),
    )
    assert.equal(await page.getByRole('option').locator('strong').innerText(), 'Ari')
  }
  const end = await clock()
  assert.deepEqual(errors, [])
  assert.ok(streams.every((w) => w.chat.some((row) => row.text.includes('Checking step'))))
  const mutations = actions.filter((a) => a.type !== 'history')
  assert.deepEqual(
    mutations.map((a) => [a.type, a.project, a.id, a.answer]),
    [['resolve', 'api', 'gate', 'Accept result']],
  )
  const forwards = mutations.filter((a) => ['message', 'shareNote', 'sendUpdate'].includes(a.type))
  const released = starts.filter((start) => start.threadId === consumer.codex)
  assert.equal(released.length, 1)
  assert.equal(starts.length, streams.length + 1)
  const running = projects.flatMap((p) => p.workers).filter((w) => w.run?.turn)
  assert.equal(running.length, starts.length)
  const metrics = {
    scenario: 'synthetic offline production frontend, simulated agents',
    chromium: browser.version(),
    viewport,
    agents,
    activeTurns: { before: streams.length, after: running.length },
    snapshots: {
      requestedHz: 1000 / period,
      observedHz: round(((end.frames - begin.frames) * 1000) / (end.at - begin.at)),
      delivered: end.frames - begin.frames,
      duringProjectSwitches: projectsEnd.frames - projectsStart.frames,
      duringSearch: end.frames - inputStart.frames,
    },
    timing: 'browser event to first matching animation frame, ms',
    overview: {
      toRankedBlockerMs: round(first.end - first.start),
      toResultMs: round(opened.end - opened.start),
      acceptanceToQueueUpdateMs: round(acted.end - acted.start),
      scriptedToActionMs: round(acted.start - first.start),
      scriptedPathMs: round(acted.end - first.start),
      receiptStillOpen,
      acceptBelowViewport: offscreen,
      project: api.id,
      owner: issue.worker,
      downstreamWorker: active.worker,
      downstreamStarts: released.length,
    },
    projectSwitchMs: distribution(switches),
    quickOpenInputMs: distribution(inputs),
    historyRequests: actions.filter((a) => a.type === 'history').length,
    manualForwardingActions: forwards.length,
    alerts: { before, after },
    humanDecisionTimeMeasured: false,
  }
  assert.equal(metrics.historyRequests, 0)
  t.diagnostic('relay-overview ' + JSON.stringify(metrics))
})

test('phone review reaches evidence before controls without accepting or losing focus', async (t) => {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    offline: true,
    serviceWorkers: 'block',
  })
  const { api, actions, errors } = await workspace(t, page, period)
  await page.getByTitle('Show sidebar').tap()
  await page.getByRole('button', { name: 'Overview', exact: true }).tap()
  await page.getByRole('region', { name: 'Needs you' }).locator('.ov-main').first().tap()
  const dialog = page.getByRole('dialog')
  const jump = dialog.getByRole('button', { name: 'Go to result evidence' })
  const comparison = dialog.getByRole('region', { name: 'Result comparison' })
  const accept = dialog.getByRole('button', { name: 'Accept result' })
  await dialog.getByText(/3 downstream tasks/).tap()
  await dialog.getByRole('button', { name: /Implement expiry checks/ }).waitFor()
  assert.equal(await dialog.evaluate((el) => el.scrollTop), 0)
  await jump.press('Enter')
  assert.ok(await comparison.evaluate(inReview))
  assert.ok(await accept.evaluate(inReview))
  await page.waitForFunction(
    (n) => window.framesReceived > n + 1,
    await page.evaluate(() => window.framesReceived),
  )
  assert.ok(
    await dialog
      .getByRole('group', { name: 'Result evidence and feedback' })
      .evaluate((el) => el === document.activeElement),
  )
  await page.keyboard.press('Tab')
  assert.ok(
    await dialog.getByRole('button', { name: 'Open task' }).evaluate((el) => el === document.activeElement),
  )
  // A long report must start at its evidence, even when acceptance cannot fit.
  await page.setViewportSize({ width: 320, height: 667 })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  const issue = api.issues[0]
  issue.result += '\n\n' + 'Inspect the observed timestamps. '.repeat(48)
  api.tasks.find((task) => task.id === issue.task).result = issue.result
  await comparison.getByText(/Inspect the observed timestamps/).waitFor()
  await jump.tap()
  assert.ok(await comparison.getByText('Expected outcome').evaluate(inReview))
  assert.ok(await comparison.getByText('Worker report').evaluate(inReview))
  assert.equal(await accept.evaluate(inReview), false)
  assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  assert.equal(await accept.count(), 1)
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})
