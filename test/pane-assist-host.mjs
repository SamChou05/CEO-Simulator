import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { chromium } from 'playwright'
import { button, poll } from './helpers/loopback-host.mjs'
import { relayServer } from './helpers/relay-server.mjs'
import { isolated } from './helpers/codex-loopback.mjs'
import { paneWalkthrough } from './helpers/pane-walkthrough.mjs'

function payload(request) {
  return JSON.parse(request.input.findLast((row) => row.role === 'user').content[0].text)
}

test('pane review sends only selected documents through the CLI and undoes approved edits and layout', async (t) => {
  const { root, requests, c } = await isolated(t, (request) => {
    const { panes, splits } = payload(request)
    const counts = panes.map(({ text }) => Number(text.match(/\d+/)[0]))
    return JSON.stringify({
      answer: 'There are ' + (counts[0] + counts[1]) + ' crates.',
      citations: panes.map(({ tab, revision, text }) => ({ tab, revision, quote: text })),
      edits: panes.map(({ tab, revision, text }, i) => ({
        tab,
        revision,
        after: text.replace(/\d+/, String(counts[i] + 3)),
      })),
      commands: [{ type: 'resize', split: splits[0].split, ratio: 0.6 }],
    })
  })
  const stopped = once(c.proc, 'exit')
  c.close()
  await stopped
  const preview = await paneWalkthrough({ offlineHome: root })
  assert.equal(requests.length, 2)
  assert.deepEqual(payload(requests[0]), preview)
  assert.deepEqual(
    payload(requests[1]).panes.map((s) => s.text),
    preview.panes.map((s) => s.text),
  )
  assert.doesNotMatch(JSON.stringify(requests), /EXCLUDED/)
})

async function scopedReview(t) {
  const relay = relayServer('paused-pane-review', { built: true })
  t.after(() => relay.cleanup())
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1024, height: 640 } })
  page.setDefaultTimeout(6000)
  const requests = []
  await page.route('**/api/desks/pane-assist', (route) => {
    const request = route.request().postDataJSON()
    requests.push(request)
    const { panes } = request
    const { tab, revision, text } = panes[0]
    return route.fulfill({
      json: {
        result: {
          answer: 'Use the source to update the target.',
          citations: panes.map(({ tab, revision, text }) => ({ tab, revision, quote: text })),
          edits: [{ tab, revision, before: text, after: 'Update ' + requests.length }],
          commands: [],
        },
      },
    })
  })
  const pane = (n) => page.getByRole('region', { name: 'Pane ' + n, exact: true })
  const doc = (n) => pane(n).getByLabel('Document text', { exact: true })
  const review = page.getByRole('dialog', { name: 'Ask across panes' })
  const change = review.getByRole('checkbox', { name: 'Update Pane 2 · Document' })
  const apply = button(review, 'Apply selected')
  const click = (name) => button(page, name).click()
  const saved = () => page.locator('.pane-saving').waitFor({ state: 'hidden' })
  await page.goto((await relay.start()) + '/#personal')
  await click('Open panes')
  await button(pane(1), 'Split right').click()
  await button(pane(2), 'Split below').click()
  for (const n of [1, 2, 3]) {
    await button(pane(n), 'Open tab').click()
    await button(pane(n), 'Document').click()
    await doc(n).fill(['', 'EXCLUDED', 'Target', 'Source'][n])
    await saved()
  }
  async function ask(text) {
    await click('Ask across panes')
    await review.getByRole('textbox').fill(text)
    for (const n of [2, 3])
      await review.getByRole('checkbox', { name: 'Include Pane ' + n + ' · Document' }).check()
    await button(review, 'Ask Relay').click()
    await change.check()
    assert.deepEqual(
      requests.at(-1).panes.map((p) => p.position),
      [2, 3],
    )
    assert.doesNotMatch(JSON.stringify(requests.at(-1)), /EXCLUDED/)
  }
  async function pause() {
    await review.locator('.pr-citations button').filter({ hasText: 'Pane 3' }).click()
    await button(page, 'Resume review').waitFor()
  }
  async function expectStale() {
    await click('Resume review')
    await review.getByText(/selected panes changed/).waitFor()
    assert.equal(await change.isChecked(), false)
    assert.ok(await apply.isDisabled())
  }
  return { page, review, requests, ask, pause, click, doc, apply, change, saved, expectStale }
}

test('undoing an older edit preserves the paused review and its request without restoring approval', async (t) => {
  const { page, review, requests, ask, pause, click, doc, apply, saved, expectStale } = await scopedReview(t)
  await ask('Make the initial edit')
  await apply.click()
  await poll(async () => (await doc(2).inputValue()) === 'Update 1', 'initial approval')
  const followup = '  Check the updated target again.\nInclude the Friday note.  '
  await ask(followup)
  await pause()
  await click('Undo changes')
  await poll(async () => (await doc(2).inputValue()) === 'Target', 'undo of the first review')
  await saved()
  await expectStale()
  assert.equal(await review.locator('.pr-question').textContent(), followup)
  await page.reload()
  await click('Ask across panes')
  await review.getByText('Unfinished requests (1)').click()
  await button(review, 'Resume request').click()
  await button(review, 'Resume request').waitFor({ state: 'hidden' })
  assert.equal(await review.getByRole('textbox').inputValue(), followup)
  assert.equal(await review.locator('input:checked').count(), 0)
  assert.ok(await button(review, 'Ask Relay').isDisabled())
  assert.equal(requests.length, 2)
})

test('a paused review survives an excluded edit but rejects changes to either selected document', async (t) => {
  const { review, requests, ask, pause, click, doc, apply, change, saved, expectStale } =
    await scopedReview(t)
  await ask('Update only the second pane')
  await pause()
  await doc(1).fill('EXCLUDED manual change')
  await saved()
  await click('Resume review')
  assert.equal(await change.isChecked(), true)
  assert.ok(await apply.isEnabled())
  await apply.click()
  await poll(async () => (await doc(2).inputValue()) === 'Update 1', 'scoped approval')
  assert.equal(await doc(1).inputValue(), 'EXCLUDED manual change')
  assert.equal(await doc(3).inputValue(), 'Source')
  for (const n of [3, 2]) {
    await ask('Update from the latest version of pane ' + n)
    await pause()
    await doc(n).fill('New manual version ' + n)
    await saved()
    await expectStale()
    await button(review, 'Close pane review').click()
    assert.equal(await doc(n).inputValue(), 'New manual version ' + n)
  }
  assert.equal(requests.length, 3)
})

test('a citation is selected before the paused document becomes editable', async (t) => {
  const { page, ask, pause, doc, saved, expectStale } = await scopedReview(t)
  await ask('Change the target using the source')
  // Observe the first point an editor can accept input after leaving the modal.
  await page.evaluate(() => {
    const dialog = document.querySelector('.pane-review')
    const observer = new MutationObserver(() => {
      if (dialog.open) return
      observer.disconnect()
      const focus = document.activeElement
      window.selectedAtDismissal =
        focus instanceof HTMLTextAreaElement
          ? focus.value.slice(focus.selectionStart, focus.selectionEnd)
          : ''
    })
    observer.observe(dialog, { attributes: true, attributeFilter: ['open'] })
  })
  await pause()
  assert.equal(await page.evaluate(() => window.selectedAtDismissal), 'Source')
  await doc(3).fill('Immediate correction')
  await saved()
  await expectStale()
  assert.equal(await doc(3).inputValue(), 'Immediate correction')
})
