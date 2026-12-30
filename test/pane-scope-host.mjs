import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { button, poll } from './helpers/loopback-host.mjs'
import { relayServer } from './helpers/relay-server.mjs'

const question = '  Review the launch.\nCheck the selected date.  '
const original = 'The launch is on Friday.'
const revised = 'The launch moved to Monday.'
const pane = (page, n) => page.getByRole('region', { name: 'Pane ' + n, exact: true })
const doc = (page, n) => pane(page, n).getByLabel('Document text', { exact: true })
const review = (page) => page.getByRole('dialog', { name: 'Ask across panes' })
const saved = (page) => page.locator('.pane-saving').waitFor({ state: 'hidden' })

// Drop only the writer's pane notifications. Both windows still use the real
// shared database. Avoid bringToFront, which triggers a separate focus refresh.
async function missNotifications(other) {
  await other.evaluate(() => {
    const post = BroadcastChannel.prototype.postMessage
    BroadcastChannel.prototype.postMessage = function (value) {
      if (!this.name.startsWith('relay:pane-')) return post.call(this, value)
    }
  })
}

async function fixture(
  t,
  { hold = false, before = original, after = 'Friday launch confirmed.', blankFirst = false } = {},
) {
  const relay = relayServer('pane-scope', { built: true })
  const gate = Promise.withResolvers()
  const requests = []
  let context
  t.after(async () => {
    gate.resolve()
    await relay.cleanup(context)
  })
  const url = await relay.start()
  async function launch() {
    context = await chromium.launchPersistentContext(join(relay.home, 'profile'), {
      viewport: { width: 1280, height: 800 },
    })
    context.setDefaultTimeout(6000)
    await context.route('**/*', async (route) => {
      const request = route.request()
      if (!request.url().startsWith(url + '/')) return route.abort()
      if (request.url() !== url + '/api/desks/pane-assist') return route.continue()
      const body = request.postDataJSON()
      requests.push(body)
      const { tab, revision, text } = body.panes.find((p) => p.position === 2)
      if (hold) await gate.promise
      await route.fulfill({
        json: {
          result: {
            answer: 'The launch is on Friday.',
            citations: [{ tab, revision, quote: text.slice(0, 120) }],
            edits: [{ tab, revision, before: text, after }],
            commands: [],
          },
        },
      })
    })
    const page = context.pages()[0]
    await page.goto(url + '/#personal')
    return page
  }
  const page = await launch()
  await button(page, 'Open panes').click()
  await button(pane(page, 1), 'Split right').click()
  await pane(page, 2).getByLabel('Message', { exact: true }).fill('HIDDEN unsent chat draft')
  await saved(page)
  for (const n of [1, 2]) {
    await button(pane(page, n), 'Open tab').click()
    await button(pane(page, n), 'Document').click()
    if (n === 2 || !blankFirst) await doc(page, n).fill(n === 1 ? 'EXCLUDED other client' : before)
    await saved(page)
  }
  if (blankFirst) {
    // Focus must stay on this pane so the first save changes only its content.
    await doc(page, 1).focus()
    await saved(page)
  }
  const other = await context.newPage()
  await other.goto(url + '/#personal')
  assert.equal(await doc(other, 2).inputValue(), before)
  const dialog = review(page)
  const source = dialog.getByRole('checkbox', { name: /Include Pane 2/ })
  const ask = button(dialog, 'Ask Relay')
  const cite = dialog.locator('.pr-citations button')
  const apply = button(dialog, 'Apply selected')
  await button(page, 'Ask across panes').click()
  await dialog.getByRole('textbox').fill(question)
  await source.check()
  await dialog.getByText('Preview data for Codex').click()
  const preview = async () => JSON.parse(await dialog.locator('details pre').textContent())
  const selected = await preview()
  assert.deepEqual(
    selected.panes.map((s) => s.text),
    [before],
  )
  assert.doesNotMatch(JSON.stringify(selected), /EXCLUDED|HIDDEN/)

  async function missedEdit(n) {
    await missNotifications(other)
    await doc(other, n).fill(n === 2 ? revised : 'EXCLUDED revised private note')
    await saved(other)
  }
  async function expectStale() {
    await dialog
      .getByRole('alert')
      .filter({ hasText: /selected panes changed|pane changed/i })
      .waitFor()
    assert.equal(await dialog.locator('.pr-citations button:enabled').count(), 0)
    assert.ok(!(await apply.count()) || (await apply.isDisabled()))
    assert.equal(await button(page, 'Resume review').count(), 0)
    assert.deepEqual(requests, [selected])
    assert.equal(await doc(other, 2).inputValue(), revised)
  }
  async function reopen() {
    await context.close()
    await relay.stop()
    await relay.start()
    return launch()
  }
  async function restart(expected = revised) {
    const next = await reopen()
    assert.equal(await doc(next, 2).inputValue(), expected)
    await button(next, 'Ask across panes').click()
    const reopened = review(next)
    await reopened.getByText('Unfinished requests (1)').click()
    await button(reopened, 'Resume request').click()
    await button(reopened, 'Resume request').waitFor({ state: 'hidden' })
    assert.equal(await reopened.getByRole('textbox').inputValue(), question)
    assert.equal(await reopened.locator('input:checked').count(), 0)
    assert.ok(await button(reopened, 'Ask Relay').isDisabled())
    assert.deepEqual(requests, [selected])
    return next
  }
  return {
    page,
    other,
    dialog,
    source,
    ask,
    cite,
    apply,
    preview,
    selected,
    requests,
    release: gate.resolve,
    missedEdit,
    expectStale,
    reopen,
    restart,
  }
}

test('restarting during citation review recovers the question without the selection or approval', async (t) => {
  const { page, dialog, ask, cite, restart, requests } = await fixture(t)
  await ask.click()
  await dialog.getByRole('checkbox', { name: /Update Pane 2/ }).check()
  await cite.click()
  await button(page, 'Resume review').waitFor()
  const next = await restart(original)
  const reopened = review(next)
  assert.equal(await button(reopened, 'Apply selected').count(), 0)
  await reopened.getByRole('checkbox', { name: /Include Pane 2/ }).check()
  await button(reopened, 'Ask Relay').click()
  const change = reopened.getByRole('checkbox', { name: /Update Pane 2/ })
  await change.waitFor()
  assert.equal(await change.isChecked(), false)
  await change.check()
  await button(reopened, 'Apply selected').click()
  await reopened.waitFor({ state: 'hidden' })
  assert.equal(await doc(next, 2).inputValue(), 'Friday launch confirmed.')
  assert.equal(requests.length, 2)
  assert.deepEqual(requests[1], requests[0])
  assert.deepEqual(await savedQuestions(next), [])
})

async function savedQuestions(page) {
  return page.evaluate(() =>
    Object.keys(localStorage)
      .filter((key) => key.startsWith('relay:pane-request:'))
      .map((key) => localStorage.getItem(key)),
  )
}

test('closing a current review clears its question without applying checked changes', async (t) => {
  const { page, dialog, ask } = await fixture(t)
  await ask.click()
  await dialog.getByRole('checkbox', { name: /Update Pane 2/ }).check()
  assert.deepEqual(await savedQuestions(page), [question])
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(await savedQuestions(page), [])
  assert.equal(await doc(page, 2).inputValue(), original)
})

test('a reply cannot clear the quit guard on a question that failed to save', async (t) => {
  const { page, dialog, ask } = await fixture(t)
  await page.evaluate(() => {
    const set = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, text) {
      if (key.startsWith('relay:pane-request:')) {
        Storage.prototype.setItem = set
        throw new DOMException('Full', 'QuotaExceededError')
      }
      return set.call(this, key, text)
    }
  })
  const updated = question + 'Include the dependencies.'
  await dialog.getByRole('textbox').fill(updated)
  await dialog.getByText(/Storage is unavailable/).waitFor()
  await ask.click()
  await dialog.getByRole('checkbox', { name: /Update Pane 2/ }).waitFor()
  const canQuit = () =>
    page.evaluate(() => window.dispatchEvent(new Event('relay:can-quit', { cancelable: true })))
  assert.equal(await canQuit(), false)
  assert.deepEqual(await savedQuestions(page), [question])
  await page.keyboard.press('Escape')
  await button(dialog, 'Keep editing').click()
  await button(dialog, 'Retry save').click()
  assert.equal(await canQuit(), true)
  assert.deepEqual(await savedQuestions(page), [updated])
  await button(dialog, 'Back to request').click()
  const editor = dialog.getByRole('textbox')
  assert.equal(await editor.inputValue(), updated)
  assert.ok(await editor.evaluate((node) => document.activeElement === node))
})

test('a first save in a selected blank pane invalidates approval even without a notification', async (t) => {
  const { page, other, dialog, ask, apply, missedEdit, requests } = await fixture(t, { blankFirst: true })
  await dialog.getByRole('checkbox', { name: 'All panes' }).check()
  await ask.click()
  const change = dialog.getByRole('checkbox', { name: /Update Pane 2/ })
  await change.check()
  const blank = requests[0].panes[0]
  assert.equal(blank.position, 1)
  assert.equal(blank.revision, undefined)
  assert.equal(blank.text, undefined)
  await missedEdit(1)
  assert.ok(await apply.isEnabled())
  await apply.click()
  await dialog
    .getByRole('alert')
    .filter({ hasText: /changed/i })
    .waitFor()
  assert.ok(await apply.isDisabled())
  assert.equal(await change.isChecked(), false)
  assert.equal(await doc(other, 1).inputValue(), 'EXCLUDED revised private note')
  assert.equal(await doc(other, 2).inputValue(), original)
  assert.equal(await doc(page, 2).inputValue(), original)
  assert.deepEqual(await savedQuestions(page), [question])
  assert.equal(requests.length, 1)
  assert.doesNotMatch(JSON.stringify(requests), /EXCLUDED|HIDDEN/)
})

test('renaming a selected document in another window requires approval of its new title', async (t) => {
  const { other, dialog, source, ask, cite, preview, selected, requests } = await fixture(t)
  const title = 'Private client Alder merger'
  await button(pane(other, 2), 'Tab actions').click()
  await button(pane(other, 2), 'Rename tab').click()
  const rename = other.getByRole('dialog', { name: 'Rename tab' })
  await rename.getByRole('textbox', { name: 'Tab name' }).fill(title)
  await button(rename, 'Rename').click()
  await dialog.getByRole('checkbox', { name: 'Include Pane 2 · ' + title }).waitFor()
  assert.equal(await source.isChecked(), false)
  assert.deepEqual((await preview()).panes, [])
  assert.ok(await ask.isDisabled())
  await dialog.getByRole('textbox').press('Control+Enter')
  assert.deepEqual(requests, [])
  await source.check()
  const updated = await preview()
  assert.deepEqual(updated.panes, [{ ...selected.panes[0], title }])
  await ask.click()
  await cite.waitFor()
  assert.deepEqual(requests, [updated])
})

test('a missed tab switch cannot send the now-hidden document or the newly active chat draft', async (t) => {
  const { other, dialog, source, ask, preview, selected, requests } = await fixture(t)
  await missNotifications(other)
  await pane(other, 2).getByRole('tab', { name: 'Chat', exact: true }).click()
  assert.equal(
    await pane(other, 2).getByLabel('Message', { exact: true }).inputValue(),
    'HIDDEN unsent chat draft',
  )
  await saved(other)
  assert.deepEqual(await preview(), selected)
  await ask.click()
  await dialog
    .getByRole('alert')
    .filter({ hasText: /pane changed/i })
    .waitFor()
  assert.equal(await source.isChecked(), false)
  assert.deepEqual((await preview()).panes, [])
  assert.ok(await ask.isDisabled())
  assert.deepEqual(requests, [])
})

test('a missed document update during the request preserves the question across a full restart', async (t) => {
  const { page, ask, missedEdit, release, expectStale, restart } = await fixture(t, { hold: true })
  const sent = page.waitForRequest('**/api/desks/pane-assist')
  await ask.click()
  await sent
  await missedEdit(2)
  release()
  await expectStale()
  await restart()
})

test('opening a citation rechecks its saved version even after missing the notification', async (t) => {
  const { dialog, ask, cite, apply, missedEdit, expectStale } = await fixture(t)
  await ask.click()
  await dialog.getByRole('checkbox', { name: /Update Pane 2/ }).check()
  assert.ok(await apply.isEnabled())
  await missedEdit(2)
  assert.ok(await cite.isEnabled())
  await cite.click()
  await expectStale()
})

test('an excluded document edit leaves the selected citation usable and the hidden chat private', async (t) => {
  const { page, ask, cite, selected, requests, missedEdit, release } = await fixture(t, { hold: true })
  const sent = page.waitForRequest('**/api/desks/pane-assist')
  await ask.click()
  await sent
  await missedEdit(1)
  release()
  await cite.click()
  await button(page, 'Resume review').waitFor()
  const editor = doc(page, 2)
  await poll(
    async () =>
      (await editor.evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd))) === original,
    'citation highlighted in the selected document',
  )
  assert.deepEqual(requests, [selected])
})

test('repeated document citations highlight the chosen occurrence on either page without edits', async (t) => {
  const relay = relayServer('repeated-passages', { built: true })
  const browser = await chromium.launch()
  t.after(() => relay.cleanup(browser))
  const page = await browser.newPage({ viewport: { width: 840, height: 560 } })
  page.setDefaultTimeout(6000)
  const text =
    '☕️ June briefing\nNot approved. Budget approved, scope approved.\nDraft approved. Copy approved.\nLaunch approved by the editor.'
  let calls = 0
  await page.route('**/api/desks/pane-assist', (route) => {
    calls++
    const { tab, revision } = route.request().postDataJSON().panes[0]
    return route.fulfill({
      json: {
        result: {
          answer: 'Review the approvals.',
          citations: [{ tab, revision, quote: 'approved' }],
          commands: [],
          edits: [],
        },
      },
    })
  })
  await page.goto((await relay.start()) + '/#personal')
  await button(page, 'Open panes').click()
  await button(pane(page, 1), 'Open tab').click()
  await button(pane(page, 1), 'Document').click()
  const editor = doc(page, 1)
  await editor.fill(text)
  await saved(page)
  await button(page, 'Ask across panes').click()
  const dialog = review(page)
  await dialog.getByRole('textbox').fill('What was approved?')
  await dialog.getByRole('checkbox', { name: 'All panes' }).check()
  await button(dialog, 'Ask Relay').click()
  await button(dialog, 'Next matches').click()
  async function follow(label, at) {
    const choice = dialog.getByRole('button', { name: label })
    assert.equal(await choice.locator('mark').textContent(), 'approved')
    assert.equal(await choice.locator('q').textContent(), text)
    assert.equal(
      await choice.locator('mark').evaluate((mark) => mark.previousSibling?.textContent.length),
      at,
    )
    await choice.press('Enter')
    await button(page, 'Resume review').waitFor()
    await poll(
      () => editor.evaluate((el, i) => el.selectionStart === i && el.selectionEnd === i + 8, at),
      'selected approval',
    )
    assert.equal(await editor.inputValue(), text)
  }
  await follow(/Match 6 of 6/, text.lastIndexOf('approved'))
  await button(page, 'Resume review').click()
  await button(dialog, 'Previous matches').click()
  await follow(/Match 1 of 6/, text.indexOf('approved'))
  assert.equal(calls, 1)
})

test('long pane comparisons show the first change in both boxes without moving focus on redraw', async (t) => {
  const prefix = 'Staffing and facilities confirmed.\n'.repeat(1100)
  const suffix = '\nSecurity will close the other venues.'.repeat(25)
  const before = prefix + 'Close Friday at four.' + suffix
  const after = prefix + 'Close Monday at noon.' + suffix
  const { page, dialog, ask, apply } = await fixture(t, { before, after })
  await page.setViewportSize({ width: 840, height: 560 })
  await ask.click()
  const boxes = dialog.locator('.text-comparison pre')
  await boxes.first().waitFor()
  assert.deepEqual(await boxes.allTextContents(), [before, after])
  assert.deepEqual(await boxes.first().locator('del').allTextContents(), ['Friday', 'four'])
  assert.deepEqual(await boxes.last().locator('ins').allTextContents(), ['Monday', 'noon'])
  assert.equal(await dialog.locator('.pr-body').evaluate((el) => el.scrollTop), 0)
  assert.ok(await apply.isDisabled())
  for (const box of await boxes.all()) {
    assert.ok(
      await box.evaluate((el) => {
        const bounds = el.getBoundingClientRect()
        const change = el.querySelector('del, ins').getClientRects()[0]
        return change.top >= bounds.top && change.bottom <= bounds.bottom && !el.matches(':focus')
      }),
    )
  }

  const checkbox = dialog.getByRole('checkbox', { name: /Update Pane 2/ })
  await checkbox.focus()
  const positions = () => boxes.evaluateAll((els) => els.map((el) => el.scrollTop))
  const initial = await positions()
  for (const label of ['Before', 'After']) {
    await page.keyboard.press('Tab')
    assert.equal(await page.locator(':focus').getAttribute('aria-label'), label)
    await page.keyboard.press('Home')
  }
  await poll(async () => (await positions()).every((y) => y === 0), 'both boxes scroll independently')
  assert.ok(initial.every((y) => y > 0))
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Shift+Tab')
  assert.ok(await checkbox.evaluate((el) => el.matches(':focus')))
  await page.keyboard.press('Space')
  assert.ok(await apply.isEnabled())
  assert.ok(await checkbox.evaluate((el) => el.matches(':focus')))
  assert.deepEqual(await positions(), [0, 0])
})

test('a one-sided insertion aligns the other pane with the gap instead of a later replacement', async (t) => {
  const prefix = 'Volunteer station open.\n'.repeat(140)
  const suffix = 'Lunch break at noon.\n'.repeat(55)
  const before = prefix + suffix + 'Close Friday.'
  const after = prefix + 'Security briefing.\n' + suffix + 'Close Monday.'
  const { dialog, ask } = await fixture(t, { before, after })
  await ask.click()
  const boxes = dialog.locator('.text-comparison pre')
  await boxes.first().waitFor()
  const [left, right] = await boxes.evaluateAll((els) => els.map((el) => el.scrollTop))
  assert.ok(left > 0 && Math.abs(left - right) < 25)
  assert.ok(
    await boxes
      .last()
      .locator('ins')
      .first()
      .evaluate((mark) => {
        const bounds = mark.closest('pre').getBoundingClientRect()
        const first = mark.getClientRects()[0]
        return first.top >= bounds.top && first.bottom <= bounds.bottom
      }),
  )
})

test('undo and a missed storage notification cannot strand a competing pane edit after restart', async (t) => {
  const { page, other, dialog, ask, apply, requests, reopen } = await fixture(t)
  const pending = '  Unsent revision for Thursday.\nConfirm the venue ☕️  '
  await other.addInitScript(() => {
    window.addEventListener('storage', (event) => event.stopImmediatePropagation(), true)
  })
  await other.reload()
  assert.equal(await doc(other, 2).inputValue(), original)
  await ask.click()
  await dialog.getByRole('checkbox', { name: /Update Pane 2/ }).check()
  await apply.click()
  await dialog.waitFor({ state: 'hidden' })
  await poll(async () => (await doc(other, 2).inputValue()) === 'Friday launch confirmed.', 'peer update')
  await missNotifications(page)
  await button(page, 'Undo changes').click()
  await poll(async () => (await doc(page, 2).inputValue()) === original, 'undo')
  await doc(other, 2).fill(pending)
  await other.getByRole('alert').filter({ hasText: 'Another window changed' }).waitFor()
  const recovery = (window) => window.getByRole('dialog', { name: 'Pane recovery' })
  const local = (window) => recovery(window).getByLabel('Local copy')
  await button(page, 'Recovery (1)').click()
  assert.equal(await local(page).inputValue(), pending)
  await button(recovery(page), 'Keep as new tab').press('Enter')
  await recovery(page).getByRole('alert').filter({ hasText: 'open in another window' }).waitFor()
  assert.equal(await local(page).inputValue(), pending)
  await button(recovery(page), 'Discard local copy').press('Enter')
  await recovery(page).getByRole('alert').filter({ hasText: 'open in another window' }).waitFor()
  assert.equal(await local(page).inputValue(), pending)
  assert.equal(await doc(other, 2).inputValue(), pending)
  const next = await reopen()
  assert.equal(await doc(next, 2).inputValue(), original)
  assert.equal(await doc(next, 1).inputValue(), 'EXCLUDED other client')
  await button(next, 'Recovery (1)').click()
  assert.equal(await local(next).inputValue(), pending)
  await button(recovery(next), 'Discard local copy').press('Enter')
  await local(next).waitFor({ state: 'hidden' })
  assert.ok(await button(recovery(next), 'Done').evaluate((el) => el === document.activeElement))
  await next.keyboard.press('Enter')
  await recovery(next).waitFor({ state: 'hidden' })
  assert.equal(await doc(next, 2).inputValue(), original)
  assert.equal(requests.length, 1)
})

test('a layout reply cannot redirect focus to an unshared chat after moving its document', async (t) => {
  const { page, dialog, ask, apply } = await fixture(t)
  await dialog.getByRole('checkbox', { name: 'All panes' }).check()
  await dialog.getByRole('checkbox', { name: 'Share layout only' }).check()
  const attempts = []
  await page.route('**/api/desks/pane-assist', (route) => {
    const { panes } = route.request().postDataJSON()
    attempts.push(panes)
    const [to, from] = panes
    const commands = [{ type: 'move', pane: to.pane, tab: from.tab }]
    if (attempts.length === 1)
      commands.push({ type: 'add', pane: from.pane, kind: 'document' }, { type: 'maximize', pane: from.pane })
    return route.fulfill({
      json: { result: { answer: 'Proposed layout.', commands, edits: [], citations: [] } },
    })
  })
  await ask.click()
  await dialog.getByRole('alert').filter({ hasText: 'proposal did not match' }).waitFor()
  assert.equal(await apply.count(), 0)
  assert.equal(await doc(page, 2).inputValue(), original)
  await ask.click()
  const move = dialog.getByRole('checkbox', { name: /Move the tab from Pane 2/ })
  await move.check()
  await dialog.getByText(/can reveal another tab in Pane 2/).waitFor()
  await apply.click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await doc(page, 1).inputValue(), original)
  assert.equal(
    await pane(page, 2).getByLabel('Message', { exact: true }).inputValue(),
    'HIDDEN unsent chat draft',
  )
  await button(page, 'Undo changes').click()
  await poll(
    async () => (await doc(page, 1).inputValue()) === 'EXCLUDED other client',
    'restore original tab',
  )
  assert.equal(await doc(page, 2).inputValue(), original)
  assert.equal(attempts.length, 2)
  for (const panes of attempts) {
    assert.equal(panes.length, 2)
    for (const pane of panes) assert.deepEqual(Object.keys(pane).sort(), ['kind', 'pane', 'position', 'tab'])
  }
})

test('a maximized review rejects inverted restore actions and can still restore and undo', async (t) => {
  const { page, dialog, ask, apply, source } = await fixture(t)
  let attempt = 0
  await page.route('**/api/desks/pane-assist', (route) => {
    const { panes } = route.request().postDataJSON()
    const pane = panes[0].pane
    const toggle = { type: 'maximize', pane }
    const split = { type: 'split', pane, kind: 'chat', axis: 'row' }
    const commands = [[toggle], [split, toggle], [toggle, toggle], [toggle]][attempt++]
    return route.fulfill({
      json: { result: { answer: 'Review the layout.', commands, edits: [], citations: [] } },
    })
  })
  await dialog.getByRole('textbox').fill('Maximize the launch document.')
  await ask.click()
  await dialog.getByRole('checkbox', { name: /Maximize Pane 2/ }).check()
  await apply.click()
  await dialog.waitFor({ state: 'hidden' })
  await pane(page, 1).waitFor({ state: 'hidden' })
  await button(page, 'Ask across panes').click()
  await dialog.getByRole('textbox').fill('Restore all panes.')
  await source.check()
  for (let i = 0; i < 2; i++) {
    await ask.click()
    await dialog.getByRole('alert').filter({ hasText: 'proposal did not match' }).waitFor()
    assert.equal(await apply.count(), 0)
    assert.equal(await doc(page, 2).inputValue(), original)
  }
  await ask.click()
  await dialog.getByRole('checkbox', { name: 'Restore all panes' }).check()
  await apply.click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await doc(page, 1).inputValue(), 'EXCLUDED other client')
  await button(page, 'Undo changes').click()
  await pane(page, 1).waitFor({ state: 'hidden' })
  assert.equal(await doc(page, 2).inputValue(), original)
  assert.equal(attempt, 4)
})

test('closing a paused review during an undo conflict keeps the unfinished request', async (t) => {
  const { page, other, dialog, ask, cite, apply, reopen, requests } = await fixture(t)
  await ask.click()
  await dialog.getByRole('checkbox', { name: /Update Pane 2/ }).check()
  await cite.click()
  await button(page, 'Resume review').waitFor()

  await button(other, 'Ask across panes').click()
  const peer = review(other)
  await peer.getByRole('textbox').fill('Confirm the date.')
  await peer.getByRole('checkbox', { name: /Include Pane 2/ }).check()
  await button(peer, 'Ask Relay').click()
  await peer.getByRole('checkbox', { name: /Update Pane 2/ }).check()
  await button(peer, 'Apply selected').click()
  await peer.waitFor({ state: 'hidden' })
  await poll(async () => (await doc(page, 2).inputValue()) === 'Friday launch confirmed.', 'apply')
  // The original review is now stale. A missed undo notification and
  // competing local edit prevent a fresh comparison while the user closes it.
  await missNotifications(other)
  await button(other, 'Undo changes').click()
  await poll(async () => (await doc(other, 2).inputValue()) === original, 'undo')
  const draft = 'Local draft during undo'
  await doc(page, 2).fill(draft)
  await page.getByText(/Another window changed this tab/).waitFor()
  await button(page, 'Resume review').click()
  await dialog.getByText(/Save or recover your pane edits/).waitFor()
  assert.ok(await apply.isDisabled())
  await button(dialog, 'Close pane review').click()
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(await savedQuestions(page), [question])

  const next = await reopen()
  assert.equal(await doc(next, 2).inputValue(), original)
  await button(next, 'Recovery (1)').click()
  const recovery = next.getByRole('dialog', { name: 'Pane recovery' })
  assert.equal(await recovery.getByLabel('Local copy').inputValue(), draft)
  await button(recovery, 'Done').click()
  await button(next, 'Ask across panes').click()
  const reopened = review(next)
  await reopened.getByText('Unfinished requests (1)').click()
  await button(reopened, 'Resume request').click()
  await button(reopened, 'Resume request').waitFor({ state: 'hidden' })
  assert.equal(await reopened.getByRole('textbox').inputValue(), question)
  assert.equal(await reopened.locator('input:checked').count(), 0)
  assert.equal(requests.length, 2)
})

test('a conflict can be edited in its own tab across restart without overwriting either client', async (t) => {
  const { page, dialog, missedEdit, reopen, requests } = await fixture(t)
  await button(dialog, 'Close pane review').click()
  await dialog.waitFor({ state: 'hidden' })
  await missedEdit(2)
  const draft = '  My venue change.\nHold for approval 👋  '
  await doc(page, 2).fill(draft)
  await page.getByRole('alert').filter({ hasText: 'Another window changed' }).waitFor()
  await page.setViewportSize({ width: 840, height: 560 })
  const recovery = page.getByRole('dialog', { name: 'Pane recovery' })
  await button(page, 'Recovery (1)').press('Enter')
  assert.equal(await recovery.getByLabel('Local copy').inputValue(), draft)
  const keep = button(recovery, 'Keep as new tab')
  assert.equal(await keep.count(), 1, 'a recoverable copy should be editable without manual copying')
  await keep.press('Enter')
  await recovery.waitFor({ state: 'hidden' })
  const recovered = pane(page, 2).getByRole('tab', { name: /Recovered/ })
  await recovered.waitFor()
  assert.equal(await doc(page, 2).inputValue(), draft)
  assert.ok(
    await doc(page, 2).evaluate(
      (el) => el === document.activeElement && el.selectionStart === el.value.length,
    ),
  )
  await page.keyboard.type('OK')
  await saved(page)
  const next = await reopen()
  assert.equal(await doc(next, 2).inputValue(), draft + 'OK')
  assert.equal(await doc(next, 1).inputValue(), 'EXCLUDED other client')
  assert.equal(await button(next, 'Recovery (1)').count(), 0)
  await pane(next, 2).getByRole('tab', { name: 'Document', exact: true }).click()
  await poll(async () => (await doc(next, 2).inputValue()) === revised, 'peer version unchanged')
  assert.deepEqual(requests, [])
})

test('a recovered copy survives a failed write and interrupted cleanup without a duplicate tab', async (t) => {
  const { page, dialog, missedEdit, reopen, requests } = await fixture(t)
  await button(dialog, 'Close pane review').click()
  await dialog.waitFor({ state: 'hidden' })
  await missedEdit(2)
  const draft = 'Private unfinished schedule.\n  Recheck hours.'
  await doc(page, 2).fill(draft)
  await page.getByRole('alert').filter({ hasText: 'Another window changed' }).waitFor()
  const next = await reopen()
  await button(next, 'Recovery (1)').click()
  const recovery = next.getByRole('dialog', { name: 'Pane recovery' })
  const keep = button(recovery, 'Keep as new tab')
  await next.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'layouts') {
        IDBObjectStore.prototype.put = put
        throw Error('Local write interrupted.')
      }
      return put.apply(this, args)
    }
  })
  await keep.click()
  await recovery.getByRole('alert').filter({ hasText: 'Local write interrupted.' }).waitFor()
  assert.equal(await recovery.getByLabel('Local copy').inputValue(), draft)
  await next.evaluate(() => {
    const remove = Storage.prototype.removeItem
    Storage.prototype.removeItem = function (key) {
      if (key.startsWith('relay:pane-content:')) throw Error('Interrupted cleanup')
      return remove.call(this, key)
    }
  })
  await keep.press('Enter')
  await recovery.waitFor({ state: 'hidden' })
  assert.equal(await doc(next, 2).inputValue(), draft)
  const restarted = await reopen()
  assert.equal(await doc(restarted, 2).inputValue(), draft)
  assert.equal(
    await pane(restarted, 2)
      .getByRole('tab', { name: /Recovered/ })
      .count(),
    1,
  )
  assert.equal(await button(restarted, 'Recovery (1)').count(), 0)
  await pane(restarted, 2).getByRole('tab', { name: 'Document', exact: true }).click()
  await poll(
    async () => (await doc(restarted, 2).inputValue()) === revised,
    'saved original after interrupted cleanup',
  )
  await pane(restarted, 2)
    .getByRole('tab', { name: /Recovered/ })
    .click()
  await poll(async () => (await doc(restarted, 2).inputValue()) === draft, 'recovered copy active')
  await doc(restarted, 2).fill('Further change after restart')
  await saved(restarted)
  const edited = await reopen()
  assert.equal(await doc(edited, 2).inputValue(), 'Further change after restart')
  assert.equal(await button(edited, 'Recovery (1)').count(), 0, 'the obsolete backup stays retired')
  assert.deepEqual(requests, [])
})

test('a selected occurrence shares, cites and revises only that text, then restores the full draft', async (t) => {
  const { page, dialog, source, ask, cite, apply, requests } = await fixture(t, { after: revised })
  await button(dialog, 'Close pane review').click()
  const prefix = 'EXCLUDED private address · Friday.\n🪴\n' + original + '\n'
  const suffix = '\nEXCLUDED after the passage.'
  const editor = doc(page, 2)
  await editor.fill(prefix + original + suffix)
  await saved(page)
  await editor.evaluate(
    (el, [a, b]) => {
      el.focus()
      el.setSelectionRange(a, b)
    },
    [prefix.length, prefix.length + original.length],
  )
  await button(page, 'Ask across panes').click()
  await dialog.getByRole('textbox').fill('Move the selected launch to Monday.')
  const narrow = dialog.getByRole('checkbox', { name: 'Use selected text only in Pane 2' })
  await narrow.check()
  await source.check()
  await narrow.uncheck()
  assert.ok(!(await source.isChecked()))
  await narrow.check()
  await source.check()
  await ask.click()
  await cite.click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await editor.evaluate((el) => el.selectionStart), prefix.length)
  assert.equal(requests[0].panes[0].text, original)
  assert.equal(requests[0].panes[0].selection, true)
  assert.doesNotMatch(JSON.stringify(requests), /EXCLUDED|HIDDEN/)
  await button(page, 'Resume review').click()
  await dialog.getByRole('checkbox', { name: /Update Pane 2.*selected text only/ }).check()
  await apply.click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await editor.inputValue(), prefix + revised + suffix)
  await page.reload()
  await button(page, 'Undo changes').click()
  await poll(async () => (await editor.inputValue()) === prefix + original + suffix, 'whole draft after undo')
})
