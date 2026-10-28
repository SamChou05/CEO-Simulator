import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'
import { makeProject } from '../server/store.mjs'
import test from 'node:test'

test('Map keeps the answered question visible without overriding a deliberate scroll', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for the Team map')
  }
  t.after(() => browser.close())
  const output = await workspaceBundle({ production: true, fonts: true })
  for (const manual of [false, true])
    await t.test(manual ? 'reading older receipts' : 'keyboard return', async (t) => {
      const p = makeProject('Release', '/fixture', 'main')
      p.workers = ['east', 'west'].map((id, skin) => ({
        id,
        name: 'Morgan',
        skin,
        chat: [],
        role: 'Developer',
      }))
      const task = {
        id: 'ship',
        worker: 'east',
        status: 'waiting',
        deps: [],
        title: 'Publish package',
        at: 1,
      }
      p.tasks = [task]
      const q = {
        id: 'ask',
        kind: 'question',
        from: 'east',
        to: 'west',
        text: 'Which endpoint?',
        at: 100,
        receivedAt: 101,
        attempt: 'original',
        state: 'received',
        task: task.id,
      }
      const issue = {
        id: 'decision',
        kind: 'question',
        peerQuestion: true,
        worker: q.from,
        message: q.id,
        title: q.text,
        task: q.task,
        at: 102,
      }
      p.issues = [issue]
      p.messages = [
        q,
        ...Array.from({ length: 12 }, (_, i) => ({
          ...q,
          id: 'old' + i,
          text: 'Other ' + i,
          attempt: 'old' + i,
          at: i + 4,
          receivedAt: i + 5,
          state: 'acted',
          actedAt: i + 6,
          result: 'Closed',
        })),
      ]
      const snapshot = () => ({ projects: [p], online: true, signedIn: true, models: [] })
      const page = await browser.newPage({
        offline: true,
        viewport: { width: 320, height: 680 },
      })
      t.after(() => page.close())
      page.setDefaultTimeout(6000)
      const calls = [],
        errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      await page.route('**/*', (r) => {
        const req = r.request(),
          path = new URL(req.url()).pathname
        if (path === '/')
          return r.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
        if (path === '/api/state') return r.fulfill({ json: snapshot() })
        if (path === '/api/action') {
          const body = req.postDataJSON()
          calls.push(body)
          return r.fulfill({ json: { result: true } })
        }
        return r.fulfill({ status: 204 })
      })
      await page.goto('https://relay.invalid/')
      await page.evaluate((initial) => {
        localStorage.setItem('relay:project', initial.projects[0].id)
        localStorage.setItem('relay:view', 'map')
        localStorage.setItem('relay:prefs', JSON.stringify({ start: 'last' }))
        window.EventSource = class {
          set onmessage(fn) {
            window.publish = (s) => fn({ data: JSON.stringify(s) })
            window.publish(initial)
          }
          close() {}
        }
      }, snapshot())
      await page.addStyleTag({ content: output('.css') })
      await page.addScriptTag({ content: output('.js') })
      const settleLayout = () =>
        page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
      const map = page.getByRole('region', { name: 'Team map' }),
        dialog = page.getByRole('dialog')

      const question = map.locator('.mi-row').filter({ hasText: q.text })
      const scroller = map.locator('.mi-scroll')
      const position = () =>
        question.evaluate((row) => {
          const box = row.getBoundingClientRect(),
            view = row.closest('.mi-scroll').getBoundingClientRect()
          return {
            focused: document.activeElement === row,
            visible: box.top >= view.top - 1 && box.bottom <= Math.min(view.bottom, innerHeight) + 1,
            top: box.top,
            bottom: box.bottom,
            viewBottom: view.bottom,
          }
        })
      const edge = map.locator('.team-map-link')
      await edge.waitFor()
      await page.evaluate(() => document.fonts.ready)
      await edge.press('Enter')
      await page.keyboard.press('Enter')
      await dialog.getByRole('button', { name: /Review question|Answer in Inbox/ }).press('Enter')
      await dialog.getByRole('textbox').fill('Use the stable endpoint.')
      await dialog.getByRole('button', { name: 'Send answer' }).press('Enter')
      await dialog.waitFor({ state: 'hidden' })
      await page.waitForFunction(() => document.activeElement?.matches('.mi-row'))
      const before = await position()
      assert.ok(before.focused && before.visible, JSON.stringify(before))
      // Only the local resolve has returned. The new reply arrives on the next snapshot.
      if (manual) {
        await scroller.evaluate((el) => {
          el.scrollTop = el.scrollHeight
        })
        await settleLayout()
        assert.equal((await position()).visible, false)
      }
      const offset = await scroller.evaluate((el) => el.scrollTop)
      issue.closed = 'Answered'
      Object.assign(q, {
        state: 'acted',
        result: 'Use the stable endpoint.',
        actedByUser: true,
        actedAt: 120,
      })
      p.messages.unshift({
        kind: 'message',
        id: 'return',
        createdByUser: true,
        replyTo: q.id,
        from: q.to,
        to: q.from,
        state: 'sent',
        text: q.result,
        at: 120,
        resume: q.task,
      })

      await page.evaluate((s) => window.publish(s), snapshot())
      await question.getByText(/Acted on/).waitFor()
      await settleLayout()
      assert.deepEqual(
        calls.map(({ type, id }) => [type, id]),
        [['resolve', issue.id]],
      )
      assert.deepEqual(errors, [])
      const after = await position()
      assert.equal(after.focused, true)
      assert.equal(after.visible, !manual, JSON.stringify(after))
      if (manual) {
        // Scroll anchoring may compensate for the reply inserted above.
        assert.ok(await scroller.evaluate((el, min) => el.scrollTop >= min - 1, offset))
      } else {
        await page.keyboard.press('Enter')
        await dialog.getByText(q.text, { exact: true }).first().waitFor()
      }
    })
})
