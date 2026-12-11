// In-memory source bundles, simulated snapshots and a stub checkout. No host or provider.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'
import { mapBoard } from './helpers/map-board.mjs'

const start = 1780012345000
const filename = 'src/SignIn.tsx'
const address = filename + '#L2-L4'
const branch = 'review/sign-in'
const checkoutId = 'r'.repeat(43)
const next = 'Next message with files or a check'
const previous = 'Previous message with files or a check'

function fixture(p, sender, peer) {
  sender.cwd = '/garden-review'
  sender.branch = branch
  const check = (id, ms, status) => ({
    id,
    worker: sender.id,
    cwd: sender.cwd,
    branch,
    revision: '1'.repeat(40),
    source: 'package.json',
    name: id,
    status,
    code: status === 'passed' ? 0 : 1,
    startedAt: start + ms,
    endedAt: start + ms + 100,
  })
  p.tasks = [
    {
      id: 'signin',
      worker: sender.id,
      at: start - 100,
      status: 'completed',
      title: 'Check sign-in',
      context: '',
      expected: '',
      deps: [],
      files: 'newer-task-file.ts',
      result: 'later report',
      checkRuns: [check('keyboard', 100, 'failed'), check('browser', 400, 'passed')],
    },
  ]
  const send = (ms, extra = {}) => ({
    id: 'send-' + ms,
    at: start + ms,
    from: sender.id,
    to: peer.id,
    task: 'signin',
    kind: 'message',
    state: 'received',
    text: 'Step ' + ms,
    ...extra,
  })
  p.messages = [
    send(0),
    send(150),
    send(210, { kind: 'handoff', files: [address, 'package.json', '../escape.ts', '.env'].join(', ') }),
    send(450),
    send(510),
    send(650, { from: peer.id, to: sender.id }),
  ].reverse()
}

test('Replay opens the cited lines in the original sender’s current checkout and the exact earlier check', async (t) => {
  const app = await chatProject(t, ({ p, first, ari }) => fixture(p, first, ari))
  if (!app) return
  const { page, p, button, first, actions, errors } = app
  const calls = []
  await page.route('**/api/action', async (route) => {
    const { type, project, worker, path, checkoutId: identity } = route.request().postDataJSON()
    if (!['listFiles', 'readFile'].includes(type)) return route.fallback()
    calls.push({ type, project, worker, path, identity })
    const text = 'first\nsecond\nthird\nfourth\n'
    const result =
      type === 'listFiles'
        ? { branch, checkoutId, files: [{ path: filename }], total: 1, truncated: false }
        : { path, text, binary: false, truncated: false, size: text.length }
    await route.fulfill({ json: { result } })
  })
  await button('Replay messages').click()
  const slider = page.getByRole('slider', { name: 'Message number' })
  const player = page.getByRole('group', { name: 'Message replay' })
  const openFile = player.getByRole('button', { name: /Open current file .*SignIn/ })
  const check = player.getByRole('button', { name: /Open task check · keyboard · failed/ })
  assert.equal(await player.locator('.replay-marks i').count(), 2)
  assert.equal(await openFile.count(), 0)
  await button('Play messages').click()
  await button(next).click()
  await button('Play messages').waitFor()
  assert.equal(await slider.inputValue(), '3')
  assert.equal(await player.locator('time').getAttribute('datetime'), new Date(start + 210).toISOString())
  assert.equal(await player.getByRole('button', { name: /Open current file/ }).count(), 2)
  assert.match(await openFile.getAttribute('aria-label'), /Morgan · 111111/)
  assert.deepEqual(calls, [])
  await check.click()
  await page.locator('[data-check-run="keyboard"]:focus').waitFor()
  await button('Close').click()
  await button('Sequence diagram').click()
  await openFile.click()
  await button('Line 4').and(page.locator(':focus')).waitFor()
  assert.equal(await page.getByLabel('Start line').inputValue(), '2')
  assert.ok(
    calls.length >= 2 &&
      calls.slice(0, -1).every((c) => c.type === 'listFiles' && c.worker === first.id && c.project === p.id),
  )
  assert.deepEqual(calls.at(-1), {
    type: 'readFile',
    project: p.id,
    worker: first.id,
    path: filename,
    identity: checkoutId,
  })
  await button('Close project files').click()
  await openFile.waitFor()
  assert.equal(await slider.inputValue(), '3')
  await button('Open receipt for step 3').waitFor()
  await button(next).click()
  await player.getByRole('button', { name: /Open task check · browser · passed/ }).waitFor()
  await button(previous).click()
  await check.waitFor()
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('Scoped scrubbing and file search exclude later, ambiguous and unrelated evidence on refresh', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, project: p, show, button, errors } = app
  p.demo = false
  p.cwd = '/garden'
  p.events = []
  p.issues = []
  const [sender, peer] = p.workers
  fixture(p, sender, peer)
  p.missions = [{ id: 'audit', goal: 'Review', at: start - 500, steps: [{ task: 'signin' }] }]
  const target = p.messages.find((m) => m.files)
  p.messages.push(
    { ...target, id: 'outside', task: undefined, files: 'unrelated.ts' },
    { ...target, id: 'bad', at: start + 0.5, files: 'invalid.ts' },
  )
  const refresh = () => show(p, 'audit')
  await refresh()
  await button('Messages').click()
  await button('Replay messages').click()
  const player = page.getByRole('group', { name: 'Message replay' })
  const slider = player.getByRole('slider')
  const evidence = player.getByRole('group', { name: 'Files and checks' })
  const run = evidence.getByRole('button', { name: /Open task check/ })
  assert.equal(await slider.getAttribute('max'), '6')
  assert.equal(await run.count(), 0)
  await slider.press('ArrowRight')
  assert.equal(await run.count(), 0)
  await slider.press('ArrowRight')
  assert.match(await run.innerText(), /failed/)
  await slider.press('ArrowRight')
  assert.equal(await run.count(), 0)
  await button('Follow latest message').click()
  assert.equal(await run.count(), 0)
  const bounds = await slider.boundingBox()
  await page.mouse.click(bounds.x + bounds.width - 9, bounds.y + bounds.height / 2)
  assert.equal(await button('Follow latest message').getAttribute('aria-pressed'), 'false')
  await button('Find in timeline').click()
  const search = page.getByRole('searchbox', { name: 'Find in timeline' })
  const status = page.getByRole('region', { name: 'Message timeline' }).getByRole('status')
  for (const value of ['newer-task-file', 'later report', 'invalid.ts', 'unrelated.ts']) {
    await search.fill(value)
    assert.equal(await status.innerText(), 'No matches')
  }
  await search.fill('package.json')
  assert.equal(await status.innerText(), '1 / 1')
  assert.equal(await slider.inputValue(), '3')
  assert.equal(await page.locator('.timeline-evidence mark').innerText(), 'package.json')
  await search.press('Escape')
  const checks = p.tasks[0].checkRuns
  checks.push({ ...checks[0], startedAt: start + 650, endedAt: start + 700 })
  await refresh()
  assert.equal(await run.count(), 0)
  checks.pop()
  checks[0].endedAt = start + 211
  await refresh()
  assert.equal(await run.count(), 0)
  checks[0].endedAt = start + 210
  await refresh()
  await run.waitFor()
  for (const width of [320, 390, 535, 680]) {
    await page.setViewportSize({ width, height: 640 })
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
    assert.ok(await player.evaluate((el) => el.scrollWidth <= el.clientWidth), 'Replay at ' + width + 'px')
  }
  await page.setViewportSize({ width: 320, height: 640 })
  await button('View 1 more file in receipt').click()
  assert.deepEqual(await page.evaluate(() => window.opened.splice(0)), [{ kind: 'message', id: target.id }])
  target.withdrawnAt = start + 800
  await refresh()
  await player.getByText(/no longer available/).waitFor()
  assert.equal(await evidence.count(), 0)
  assert.deepEqual(await page.evaluate(() => window.opened), [])
  assert.deepEqual(errors, [])
})
