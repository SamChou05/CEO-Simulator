import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { Coordinator } from '../server/coordinator.mjs'
import { snapshotCursor } from '../server/events.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const title = 'Audit catalog links'
const short = 'Checked the catalog. Final section 🧭'
const long = 'Checked the catalog. '.repeat(125) + 'Final section 🧭'
const send = 'Send to result review'

// Dispatch for real, then restart Relay without a turn/completed event.
// History uses the input and client ID actually sent by Coordinator.
async function interrupted(t, answer = long) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Catalog', temporaryRepository(t), 'main')
  const thread = id()
  seed.workers.push({ id: 'Ada', name: 'Ada', role: 'Engineer', skin: 0, codex: thread, chat: [] })
  db.save(seed)
  const starts = []
  const hooks = {}
  const final = { type: 'agentMessage', id: id(), phase: 'final_answer', text: answer }
  const connect = () => {
    const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, params) => {
      assert.equal(params.threadId, thread)
      if (method === 'thread/resume') return { thread: { id: thread } }
      if (method === 'thread/name/set') return {}
      if (method === 'turn/start') {
        const turn = { id: id(), status: 'completed' }
        starts.push({
          turn,
          input: {
            type: 'userMessage',
            id: id(),
            clientId: params.clientUserMessageId,
            content: params.input,
          },
        })
        return { turn: { id: turn.id } }
      }
      if (method === 'thread/read')
        return { thread: { id: thread, cwd: seed.cwd, status: { type: 'notLoaded' } } }
      if (method === 'thread/turns/list') return { data: starts.map((s) => s.turn).reverse() }
      assert.equal(method, 'thread/items/list')
      const { turn, input } = starts[0]
      assert.equal(params.turnId, turn.id)
      await hooks.read?.()
      return {
        data: [final, hooks.legacy ? { ...input, clientId: undefined } : input].map((item) => ({
          turnId: turn.id,
          item,
        })),
      }
    }
    return new Coordinator(db, client, undefined, {
      observeCheckout: () => ({ revision: 'a'.repeat(40), branch: 'main', dirty: false }),
    })
  }
  const task = await connect().action({ type: 'task', project: seed.id, key: id(), worker: 'Ada', title })
  await flush()
  const c = connect()
  const saved = () => db.load()[0]
  const [hold] = saved().issues
  assert.equal(hold.kind, 'interrupted')
  const actions = []
  const cursor = snapshotCursor()
  function pending() {
    const p = saved()
    const [review, closed] = p.issues
    assert.equal(p.issues.length, 2)
    assert.equal(closed.id, hold.id)
    assert.equal(closed.recoveredReview, review.id)
    assert.equal(review.kind, 'review')
    assert.equal(review.task, task)
    assert.equal(review.result, answer)
    assert.ok(!review.closed && !review.acceptance, 'Sending to review must never also accept the result')
    assert.equal(p.tasks[0].status, 'blocked')
    assert.equal(p.tasks[0].attempts.length, 1)
    assert.equal(p.workers[0].chat.filter((m) => m.id === final.id).length, 1)
    assert.equal(p.usage.roots['task:' + task].total, 1)
    assert.equal(starts.length, 1)
    return review
  }
  return { c, saved, starts, hooks, hold, cursor, pending, actions, task, answer }
}

async function tab(t, browser, files, f) {
  const page = await browser.newPage({ offline: true, viewport: { width: 375, height: 780 } })
  const errors = []
  page.setDefaultTimeout(8000)
  page.on('pageerror', (e) => errors.push(e.message))
  t.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })
  const frame = () => ({ data: JSON.stringify(f.c.snapshot()), lastEventId: f.cursor() })
  const publish = () => page.evaluate((event) => window.publish(event), frame())
  await page.route('**/*', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
    if (path === '/relay.svg') return route.fulfill({ status: 204 })
    if (path === '/api/state')
      return route.fulfill({ json: f.c.snapshot(), headers: { 'X-Relay-Snapshot': f.cursor() } })
    if (path !== '/api/action') {
      errors.push(path)
      return route.abort()
    }
    const action = req.postDataJSON()
    f.actions.push(action)
    let result
    try {
      result = await f.c.action(action)
    } catch (error) {
      return route.fulfill({ status: 400, json: { error: error.message } })
    }
    if (action.type === 'recoverResult' && f.hooks.receipt) return f.hooks.receipt(route, result)
    return route.fulfill({ json: { result } })
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate((initial) => {
    window.EventSource = class {
      set onmessage(handler) {
        window.publish = handler
        handler(initial)
      }
      close() {}
    }
  }, frame())
  await page.addStyleTag({ content: files.find((f) => f.path.endsWith('.css')).text })
  await page.addScriptTag({ content: files.find((f) => f.path.endsWith('.js')).text })
  await page.locator('header h1').waitFor()
  const dialog = page.getByRole('dialog')
  const button = (name) => dialog.getByRole('button', { name, exact: true })
  async function open(query) {
    await page.keyboard.press('ControlOrMeta+k')
    await page.getByRole('combobox', { name: 'Search workspace' }).fill(query)
    if (query === title) await button('Tasks').click()
    await page.getByRole('option').filter({ hasText: query }).click()
    await button('Check turn').waitFor()
  }
  const region = (name) => dialog.getByRole('region', { name })
  async function checkTurn() {
    await button('Check turn').click()
    const history = await region('Last Codex reply').textContent()
    assert.ok(history && f.answer.startsWith(history))
    if (f.answer === long) assert.ok(history.length < f.answer.length)
    await button('Review original result').click()
  }
  async function inspect(legacy = false) {
    await checkTurn()
    if (legacy) {
      await dialog.getByText(/original input does not match/).waitFor()
      assert.ok(await button(send).isHidden())
      return
    }
    assert.equal(await region('Original Codex result').textContent(), f.answer)
    assert.ok(await button('Accept result').isHidden())
  }
  async function review() {
    await button('Accept result').waitFor()
    const issue = f.pending()
    await dialog.getByText(issue.title, { exact: true }).waitFor()
    await dialog.getByText(/Final section 🧭/).waitFor()
    const evidence = await region('Verification').innerText()
    assert.match(evidence, /Reply recovered from the original Codex turn for attempt 1\./)
    assert.match(evidence, /No final checkout was observed\. Commit diff unavailable\./)
    assert.doesNotMatch(evidence, /could not be matched|Compare commits|Final revision|Clean at finish/)
    assert.ok(await button(send).isHidden())
  }
  return { page, button, open, checkTurn, inspect, review, publish, dialog }
}

async function tabs(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for this browser test')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
    entryPoints: ['src/main.tsx'],
    loader: { '.woff2': 'empty' },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  return (f) => tab(t, browser, outputFiles, f)
}

test(
  'original turn recovery opens a pending result review, survives a lost receipt and rejects a racing Resume',
  { timeout: 45000 },
  async (t) => {
    const openTab = await tabs(t)
    if (!openTab) return

    // A live snapshot can remove the original control before the POST returns.
    // Lose the receipt entirely. Its exact review remains reachable from Inbox.
    const lost = await interrupted(t)
    const inbox = await openTab(lost)
    await inbox.open(lost.hold.title)
    await inbox.inspect()
    const release = Promise.withResolvers()
    const dropped = inbox.page.waitForEvent('requestfailed', (r) => r.url().endsWith('/api/action'))
    lost.hooks.receipt = async (route) => {
      await inbox.publish()
      await release.promise
      await route.abort()
    }
    try {
      await inbox.button(send).evaluate((el) => {
        el.click()
        el.click()
      })
      await inbox.button('Open result review').waitFor()
      assert.ok(await inbox.button('Resume').isHidden())
      await inbox.button('Open result review').click()
      await inbox.review()
    } finally {
      release.resolve()
    }
    assert.equal((await dropped).postDataJSON().type, 'recoverResult')
    await inbox.review()
    const posts = lost.actions.filter((a) => a.type === 'recoverResult')
    assert.equal(posts.length, 1)
    assert.equal(await lost.c.action(posts[0]), lost.pending().id)
    assert.ok(!lost.actions.some((a) => a.type === 'resolve'))

    // Hold the last history read open while a second tab explicitly resumes.
    const race = await interrupted(t)
    const [reviewer, other] = await Promise.all([openTab(race), openTab(race)])
    await reviewer.open(race.hold.title)
    await other.open(title)
    await reviewer.inspect()
    // Legacy history can show a final answer but cannot prove the attempt.
    // Keep the user's normal recovery path usable in that tab.
    race.hooks.legacy = true
    await other.inspect(true)
    race.hooks.legacy = false
    const entered = Promise.withResolvers()
    const resume = Promise.withResolvers()
    race.hooks.read = () => {
      entered.resolve()
      return resume.promise
    }
    const response = reviewer.page.waitForResponse('**/api/action', { timeout: 15000 })
    try {
      await reviewer.button(send).click()
      await Promise.race([
        entered.promise,
        response.then(() => {
          throw new Error('Expected another history read before commit')
        }),
      ])
      assert.ok(await reviewer.button('Resume').isDisabled())
      await other.button('Resume').click()
      await other.dialog.waitFor({ state: 'hidden' })
      await reviewer.publish()
      await reviewer.dialog.getByText('Resumed', { exact: true }).waitFor()
    } finally {
      resume.resolve()
    }
    assert.equal((await response).status(), 400)
    assert.equal(race.starts.length, 2)
    assert.equal(race.actions.at(-1).expectedAttemptId, race.starts[0].input.clientId)
    assert.notEqual(race.starts[0].input.clientId, race.starts[1].input.clientId)
    const p = race.saved()
    assert.equal(p.tasks[0].attempts.length, 2)
    assert.equal(p.tasks[0].status, 'working')
    assert.equal(p.usage.roots['task:' + race.task].total, 2)
    assert.ok(!p.issues.some((i) => i.kind === 'review'))
    assert.ok(await reviewer.button('Open result review').isHidden())

    // Ordinary HTTP acknowledgement leads straight to a separate decision.
    const direct = await interrupted(t, short)
    const [details, stale] = await Promise.all([openTab(direct), openTab(direct)])
    await stale.open(title)
    await details.page.setViewportSize({ width: 430, height: 900 })
    await details.open(title)
    await details.inspect()
    // A short result can place Accept result directly under the pointer.
    // Deliver the second click after the panel changes, even on slow hosts.
    await details.button(send).scrollIntoViewIfNeeded()
    const box = await details.button(send).boundingBox()
    const x = box.x + box.width * 0.75
    const y = box.y + box.height / 2
    await details.page.mouse.click(x, y)
    await details.button('Accept result').waitFor()
    await details.page.mouse.click(x, y, { clickCount: 2 })
    await details.review()
    assert.deepEqual(
      direct.actions.map((a) => a.type),
      ['readRecovery', 'reviewRecovery', 'recoverResult'],
    )
    // No event has reached the other tab yet. Its stale Resume must not
    // bypass the pending decision or create another attempt.
    const [rejected] = await Promise.all([
      stale.page.waitForResponse('**/api/action'),
      stale.button('Resume').click(),
    ])
    assert.equal(rejected.status(), 400)
    assert.equal(direct.actions.at(-1).type, 'resume')
    direct.pending()
    await stale.publish()
    await stale.dialog.getByRole('button', { name: /Review result/ }).click()
    await stale.review()
    assert.ok(await stale.button('Accept result').isDisabled())
    assert.ok(await details.button('Accept result').isDisabled())
    await details.dialog.getByRole('checkbox', { name: /I checked the recovered reply/ }).check()
    assert.ok(await stale.button('Accept result').isDisabled())
    await details.dialog
      .getByRole('button', { name: 'Accept result', exact: true, disabled: false })
      .press('Enter')
    await details.dialog.waitFor({ state: 'hidden' })
    assert.equal(direct.saved().tasks[0].status, 'completed')
    assert.equal(direct.starts.length, 1)
  },
)

test(
  'recovery opens a deferred receipt read-only and requires fresh inspection after dismissal',
  { timeout: 30000 },
  async (t) => {
    const f = await interrupted(t, short)
    const text = 'Check the catalog index on your next assignment.'
    const message = await f.c.action({
      type: 'message',
      project: f.saved().id,
      key: id(),
      to: 'Ada',
      kind: 'message',
      defer: true,
      text,
    })
    const openTab = await tabs(t)
    if (!openTab) return
    const ui = await openTab(f)
    await ui.open(f.hold.title)
    await ui.checkTurn()
    const blockers = ui.dialog.getByRole('region', { name: 'Recovery blockers', exact: true })
    await blockers.waitFor()
    assert.ok(await ui.button(send).isHidden())
    assert.ok(!(await blockers.textContent()).includes(text))
    await blockers.getByRole('button', { name: /Open receipt/ }).click()
    await ui.dialog.getByText(text, { exact: true }).waitFor()
    const posted = () => f.actions.map((a) => a.type)
    assert.deepEqual(posted(), ['readRecovery', 'reviewRecovery'])
    assert.equal(f.starts.length, 1)

    await ui.button('Dismiss delivery').click()
    await ui.button('Confirm dismissal').click()
    await ui.dialog.getByText('This delivery was dismissed.', { exact: true }).waitFor()
    assert.equal(f.actions.at(-1).id, message)
    assert.equal(f.saved().tasks[0].status, 'interrupted')
    await ui.button('Close').click()
    await ui.open(f.hold.title)
    await ui.inspect()
    await ui.button(send).click()
    await ui.review()
    assert.deepEqual(posted(), [
      'readRecovery',
      'reviewRecovery',
      'dismissDeferred',
      'readRecovery',
      'reviewRecovery',
      'recoverResult',
    ])
  },
)
