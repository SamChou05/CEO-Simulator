import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

test(
  'a deferred handoff stays reserved across restart until the assignment is cancelled',
  { timeout: 60000 },
  async (t) => {
    const app = relayServer('deferred-handoff', { built: false })
    let browser
    t.after(() => app.cleanup(browser))
    try {
      browser = await chromium.launch()
    } catch (error) {
      if (!error.message.includes("Executable doesn't exist")) throw error
      return t.skip('Install Playwright Chromium to test deferred handoffs')
    }
    const cwd = join(app.home, 'Calendar')
    execFileSync('git', ['init', '--quiet', '-b', 'main', cwd], { env: app.env })
    const url = await app.start()
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' })
    page.setDefaultTimeout(8000)
    const errors = []
    const submissions = []
    page.on('request', (request) => {
      if (request.url() !== url + '/api/action') return
      const action = request.postDataJSON()
      if (action.type === 'task') submissions.push(action.key)
    })
    page.on('pageerror', (error) => errors.push(error.message))

    const post = (data) => page.request.post(url + '/api/action', { data: { key: randomUUID(), ...data } })
    const act = async (data) => {
      const response = await post(data)
      const body = await response.json()
      assert.equal(response.status(), 200, body.error)
      return body.result
    }
    const project = await act({ type: 'open', cwd })
    const from = await act({ type: 'worker', project, name: 'Ada', role: 'Developer' })
    const to = await act({ type: 'worker', project, name: 'Ben', role: 'Reviewer' })
    const text = 'Fallback offset correction is ready'
    const remaining = 'Verify the repeat hour'
    const files = 'src/date.ts'
    const id = await act({
      type: 'message',
      project,
      from,
      to,
      kind: 'handoff',
      defer: true,
      text,
      remaining,
      files,
    })

    // Serve only the UI from memory. HTTP actions, SSE and SQLite stay real.
    const bundle = await workspaceBundle({ production: true })
    await page.route('**/*', (route) => {
      const { origin, pathname } = new URL(route.request().url())
      if (origin !== url) return route.abort()
      if (pathname.startsWith('/api/')) return route.continue()
      if (pathname === '/')
        return route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script src="/app.js"></script>',
        })
      if (pathname === '/app.js')
        return route.fulfill({ contentType: 'application/javascript', body: bundle('.js') })
      if (pathname === '/app.css') return route.fulfill({ contentType: 'text/css', body: bundle('.css') })
      return route.fulfill({ status: 204 })
    })
    const dialog = page.getByRole('dialog')
    const button = (name) => dialog.getByRole('button', { name, exact: true })
    const prepare = button('Prepare assignment')
    const dismiss = button('Dismiss delivery')
    const reserved = dialog.getByText('Reserved for assignment', { exact: true })
    const linked = button(remaining)
    async function openHandoff() {
      await page.locator('header h1').waitFor()
      await page.keyboard.press('ControlOrMeta+k')
      await button('Messages').click()
      await dialog.getByRole('combobox').fill(text)
      await dialog.getByRole('option').filter({ hasText: text }).click()
      await dialog.getByText(text, { exact: true }).waitFor()
    }
    async function verify(status, taskId) {
      const snapshot = await app.state()
      assert.equal(snapshot.online, false)
      const p = snapshot.projects.find((p) => p.id === project)
      assert.equal(p.workers.length, 2)
      assert.ok(p.workers.every((w) => !w.run))
      assert.equal(p.messages.length, 1)
      const [m] = p.messages
      assert.deepEqual([m.id, m.from, m.to, m.state, m.defer], [id, from, to, 'sent', true])
      assert.ok(!m.dismissed && !m.failed && !m.attempt && !m.receivedAt && !m.actedAt)
      assert.deepEqual(submissions, status ? [taskId] : [])
      assert.equal(p.tasks.length, status ? 1 : 0)
      if (!status) return
      const [task] = p.tasks
      assert.deepEqual([task.id, task.title, task.worker, task.status], [taskId, remaining, to, status])
      assert.ok(!task.attempts?.length)
      assert.equal(task.evidence.kind, 'handoff')
      assert.deepEqual(JSON.parse(task.evidence.text), { result: text, remaining, files })
      assert.deepEqual(task.evidence.source, {
        project,
        message: id,
        from,
        to,
        at: m.at,
        createdByUser: true,
        task: null,
        replyTo: null,
      })
    }
    async function checkReservation(taskId) {
      await reserved.waitFor()
      await linked.waitFor()
      assert.equal(await prepare.count(), 0)
      assert.equal(await dismiss.count(), 0)
      assert.equal(await button('Confirm dismissal').count(), 0)
      await verify('queued', taskId)
    }

    await page.goto(url)
    await openHandoff()
    await dismiss.waitFor()
    await prepare.press('Enter')
    const goal = dialog.getByRole('textbox', { name: 'Goal', exact: true })
    assert.equal(await goal.inputValue(), '')
    await button('Use remaining work').press('Enter')
    assert.equal(await goal.inputValue(), remaining)
    await button('Review assignment').press('Enter')
    const review = dialog.getByRole('region', { name: 'Task from handoff' })
    await review.getByText('Ben', { exact: true }).waitFor()
    await review.getByText('Goal · ' + remaining, { exact: true }).waitFor()
    await verify()
    const [response] = await Promise.all([
      page.waitForResponse(
        (r) => r.url() === url + '/api/action' && r.request().postDataJSON().type === 'task',
      ),
      button('Assign task').press('Enter'),
    ])
    const receipt = await response.json()
    assert.equal(response.status(), 200, receipt.error)
    const taskId = receipt.result
    assert.equal(taskId, response.request().postDataJSON().key)
    await checkReservation(taskId)

    await page.setViewportSize({ width: 390, height: 844 })
    await app.restart(page)
    await openHandoff()
    await checkReservation(taskId)
    // A dismissal from an older tab must also fail at the server.
    const rejected = await post({ type: 'dismissDeferred', project, id })
    assert.equal(rejected.status(), 400)
    assert.match((await rejected.json()).error, /reserved/i)
    await linked.click()
    await dialog.getByRole('heading', { name: remaining, exact: true }).waitFor()
    await button('Cancel task').click()
    await button('Confirm cancellation').click()
    await dialog.waitFor({ state: 'hidden' })
    await openHandoff()
    await prepare.waitFor()
    assert.ok(await prepare.isEnabled())
    assert.ok(await dismiss.isEnabled())
    await prepare.click()
    await button('Use remaining work').click()
    assert.equal(await goal.inputValue(), remaining)
    assert.equal(await reserved.count(), 0)
    await verify('cancelled', taskId)
    assert.deepEqual(errors, [])
  },
)
