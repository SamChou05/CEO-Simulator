// Two windows share a persistent Chromium profile. The actual Relay host
// and browser both exit before any feedback is restored.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { button, loopbackHost, poll } from './helpers/loopback-host.mjs'

test(
  'two coding feedback drafts survive a restart and stay with the reviewed attempt',
  { timeout: 60000 },
  async (t) => {
    const respond = (_, n) => {
      if (n === 1) {
        commit('price * count')
        return 'Checkout now includes the item count.'
      }
      // Even identical report text on the next attempt must not inherit feedback.
      return 'Reviewed the checkout change. Add a test for zero items.'
    }
    const { relay, current, page, click, requests, actions, errors } = await loopbackHost(
      t,
      'coding-feedback',
      respond,
    )
    const { cwd } = await current()
    function commit(expression) {
      const git = (...args) =>
        execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=test@example.org', ...args], {
          cwd,
          env: relay.env,
        })
      writeFileSync(join(cwd, 'checkout.mjs'), 'export const total = (price, count) => ' + expression + '\n')
      git('add', 'checkout.mjs')
      git('commit', '-qm', 'Calculate total using ' + expression)
    }
    commit('price')
    await page
      .getByRole('textbox', { name: 'First assignment' })
      .fill('Include item count in checkout totals.')
    await page.getByRole('combobox', { name: 'Assignment mode' }).selectOption('pair')
    await button(page, 'Start pair').click()
    await click('Close')
    const pending = () =>
      poll(async () => (await current()).issues.find((i) => i.kind === 'review' && !i.closed), 'open review')
    const review = await pending()
    const url = new URL(page.url()).origin
    await page.context().browser().close()

    let context
    async function launch() {
      context = await chromium.launchPersistentContext(join(relay.home, 'profile'), {
        viewport: { width: 1280, height: 800 },
      })
      context.setDefaultTimeout(6000)
      context.on('weberror', (e) => errors.push(e.error().message))
      context.on('request', (req) => {
        if (req.url() === url + '/api/action') actions.push(req.postDataJSON())
      })
      const win = context.pages()[0] ?? (await context.newPage())
      await win.goto(url)
      return win
    }
    async function popup(win) {
      const opened = context.waitForEvent('page')
      await win.evaluate(() => window.open(location.origin, '_blank', 'popup,noopener'))
      return opened
    }
    async function open(win, issue) {
      await win
        .locator('nav')
        .getByRole('button', { name: /^(Repository inbox|Inbox)/ })
        .click()
      await win.locator('.decision-row').filter({ hasText: issue.title }).click()
      const dialog = win.getByRole('dialog')
      const field = dialog.getByRole('textbox', { name: 'Request changes' })
      await field.waitFor()
      assert.equal(await field.inputValue(), '')
      const restore = button(dialog, 'Restore feedback')
      const saved = () => dialog.getByText(/Feedback saved on this device/).waitFor()
      return { dialog, field, restore, saved }
    }
    const decisions = () => actions.filter((a) => a.type === 'resolve')
    const notes = ['Check the empty order.\nKeep the rounding rule.', 'Verify the case with three items.']
    try {
      const win = await launch()
      const first = await open(win, review)
      await first.field.fill(notes[0])
      await first.saved()
      const second = await open(await popup(win), review)
      await second.field.fill(notes[1])
      await second.saved()
      assert.equal(await first.field.inputValue(), notes[0])
      assert.equal(await second.field.inputValue(), notes[1])
      assert.equal(await first.restore.count(), 0)
      assert.equal(await second.restore.count(), 0)
      await context.close()
      await relay.stop()
      assert.equal(await relay.start(), url)

      const reopened = await launch()
      const a = await open(reopened, review)
      await poll(async () => (await a.restore.count()) === 2, 'both saved copies')
      assert.equal(await a.field.inputValue(), '')
      await a.restore.first().click()
      await a.saved()
      // Choosing a different draft must not require deleting the first.
      const firstChoice = await a.field.inputValue()
      await button(a.dialog, 'Choose another draft').click()
      await poll(async () => (await a.restore.count()) === 2, 'both copies after switching')
      assert.equal(await a.field.inputValue(), '')
      await a.restore.last().click()
      await a.saved()
      assert.notEqual(await a.field.inputValue(), firstChoice)
      const b = await open(await popup(reopened), review)
      await b.restore.click()
      await b.saved()
      const selected = await a.field.inputValue()
      const other = await b.field.inputValue()
      assert.deepEqual([selected, other].sort(), [...notes].sort())
      assert.deepEqual(decisions(), [])
      assert.equal(requests.length, 2)
      assert.equal((await pending()).id, review.id)
      await button(a.dialog, 'Send back').click()
      const next = await poll(
        async () =>
          (await current()).issues.find((i) => i.kind === 'review' && !i.closed && i.id !== review.id),
        'new review after the explicit send',
      )
      assert.equal(next.result, review.result)
      assert.equal(decisions().length, 1)
      const [sent] = decisions()
      assert.deepEqual([sent.id, sent.revise, sent.answer], [review.id, true, selected])
      assert.equal(requests.length, 3)
      assert.ok(JSON.stringify(requests[2]).includes(selected.split('\n')[0]))
      assert.ok(!JSON.stringify([requests, actions]).includes(other.split('\n')[0]))
      await context.close()
      const fresh = await open(await launch(), next)
      // A positive control on the next attempt avoids relying on a negative
      // button count while the browser may still be reading the saved copies.
      const followUp = 'Cover one omitted count in the updated implementation.'
      await fresh.field.fill(followUp)
      await fresh.saved()
      assert.equal(await fresh.restore.count(), 0)
      await context.close()
      const again = await open(await launch(), next)
      await again.restore.click()
      await again.saved()
      assert.equal(await again.field.inputValue(), followUp)
      assert.equal(decisions().length, 1)
      assert.equal(requests.length, 3)
      assert.deepEqual(errors, [])
    } finally {
      await context?.close()
    }
  },
)
