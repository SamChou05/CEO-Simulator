// Two windows share a persistent Chromium profile. The actual Relay host
// and browser both exit before any feedback is restored.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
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

test(
  'compact keyboard review keeps evidence visible and feedback on its original checkout',
  { timeout: 60000 },
  async (t) => {
    let repo
    const { relay, current, page, actions, errors, dialog } = await loopbackHost(
      t,
      'compact-review',
      (_, n) => {
        if (n === 1 || n === 3) {
          commit(repo, 'quantity * price')
          return 'Updated checkout totals.'
        }
        return 'Reviewed checkout. Add a test for zero items.'
      },
    )
    const git = (cwd, ...args) =>
      execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=test@example.org', ...args], {
        cwd,
        env: relay.env,
      })
    function commit(cwd, expression) {
      writeFileSync(
        join(cwd, 'checkout.mjs'),
        'export const total = (price, quantity) => ' + expression + '\n',
      )
      git(cwd, 'add', 'checkout.mjs')
      git(cwd, 'commit', '-qm', 'Calculate total using ' + expression)
    }
    async function start(win, cwd) {
      repo = cwd
      commit(cwd, 'price')
      await win
        .getByRole('textbox', { name: 'First assignment' })
        .fill('Include item count in checkout totals.')
      await win.getByRole('combobox', { name: 'Assignment mode' }).selectOption('pair')
      await button(win, 'Start pair').press('Enter')
      await button(win.getByRole('dialog'), 'Close').press('Enter')
      return poll(async () => {
        const project = (await relay.state()).projects.find((p) => p.cwd === cwd)
        const issue = project?.issues.find((i) => i.kind === 'review' && !i.closed)
        return issue && { project: project.id, id: issue.id, title: issue.title }
      }, 'open review')
    }
    const original = await current()
    const first = await start(page, original.cwd)
    await page.setViewportSize({ width: 840, height: 560 })
    await button(page, 'Show sidebar').press('Enter')
    await page
      .locator('nav')
      .getByRole('button', { name: /^(Repository inbox|Inbox)/ })
      .press('Enter')
    await page.locator('.decision-row').filter({ hasText: first.title }).press('Enter')
    const feedback = dialog.getByRole('textbox', { name: 'Request changes' })
    const note = 'Check the empty order.\nKeep the rounding rule.'
    await feedback.fill(note)
    await dialog.getByText(/Feedback saved on this device/).waitFor()
    await page.keyboard.press('Tab')
    const send = button(dialog, 'Send back')
    const focused = (locator) => locator.evaluate((el) => el === document.activeElement)
    assert.ok(await focused(send))

    // A second checkout with the same basename and report adds a sticky
    // project qualifier to the open review while Send back has focus.
    const other = join(relay.home, basename(original.cwd))
    mkdirSync(other)
    git(other, 'init', '--quiet', '--template=', '-b', 'main')
    const peer = await page.context().newPage()
    await peer.setViewportSize({ width: 1440, height: 900 })
    await peer.goto(new URL(page.url()).origin)
    await peer.locator('.side-bottom').getByText('Open repository').click()
    const picker = peer.getByRole('dialog')
    await picker.getByPlaceholder('~/Projects/my-app').fill(other)
    await button(picker, 'Open repository').press('Enter')
    const second = await start(peer, other)
    assert.equal(first.title, second.title)
    const tag = dialog.locator('.rd-issue-project')
    await tag.waitFor()
    assert.ok((await tag.innerText()).includes(first.project.slice(0, 8)))
    assert.ok(await focused(send))
    const attempt = dialog.locator('.rd-result-run summary').first()
    for (let n = 0; n < 12 && !(await focused(attempt)); n++) await page.keyboard.press('Shift+Tab')
    assert.ok(await focused(attempt))
    assert.ok(
      await attempt.evaluate((el) => {
        const r = el.getBoundingClientRect()
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
      }),
      'The sticky review header covered the focused attempt.',
    )
    assert.equal(await feedback.inputValue(), note)
    for (let n = 0; n < 12 && !(await focused(send)); n++) await page.keyboard.press('Tab')
    assert.ok(await focused(send))
    await page.keyboard.press('Enter')
    await dialog.waitFor({ state: 'hidden' })
    await page.locator('.decision-row').filter({ hasText: other }).press('Enter')
    await feedback.waitFor()
    assert.equal(await feedback.inputValue(), '')
    assert.ok((await tag.innerText()).includes(second.project.slice(0, 8)))
    await button(dialog, 'Accept result').press('Enter')
    await dialog.waitFor({ state: 'hidden' })
    assert.deepEqual(
      actions.filter((a) => a.type === 'resolve').map((a) => [a.project, a.id, a.answer]),
      [
        [first.project, first.id, note],
        [second.project, second.id, 'Accept result'],
      ],
    )
    const { projects } = await relay.state()
    const issue = ({ project, id }) => projects.find((p) => p.id === project).issues.find((i) => i.id === id)
    assert.match(issue(first).closed, /^Changes requested/)
    assert.equal(issue(second).closed, 'Accept result')
    assert.ok(issue(second).acceptance)
    assert.deepEqual(errors, [])
  },
)
