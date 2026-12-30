// Production Relay, real local Git reads and two independent tab sessions.
import assert from 'node:assert/strict'
import { renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const button = (page, name) => page.getByRole('button', { name, exact: true })
const editor = (page) => page.getByLabel('Review comment', { exact: true })
async function file(page, name) {
  await page.locator('.git-file').filter({ hasText: name }).click()
  await page.getByLabel('Diff for ' + name, { exact: true }).waitFor()
}
async function line(page) {
  await page.locator('.git-line.git-add').first().hover()
  await button(page, 'Comment on line 1').click()
}
async function review(page) {
  await page.getByTitle('Review Git changes', { exact: true }).click()
  await file(page, 'alpha.js')
}

test('unfinished Git review comments survive file changes and reload in their own tab', async (t) => {
  const cwd = temporaryRepository(t)
  for (const name of ['alpha.js', 'beta.js']) writeFileSync(join(cwd, name), 'const count = 1\n')
  const prefix = '// ' + 'x'.repeat(330)
  writeFileSync(join(cwd, 'gamma.js'), prefix + ' original\n')
  const relay = relayServer('git-review-interruption', { built: true })
  let browser
  t.after(() => relay.cleanup(browser))
  browser = await chromium.launch()
  const url = await relay.start()
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  context.setDefaultTimeout(5000)
  const requests = []
  const errors = []
  context.on('weberror', (event) => errors.push(event.error().message))
  await context.route('**/*', (route) => {
    const req = route.request()
    if (req.url() === url + '/api/action') requests.push(req.postDataJSON())
    if (new URL(req.url()).origin !== url || req.url().includes('assist')) return route.abort()
    return route.continue()
  })
  const left = await context.newPage()
  await left.goto(url)
  await left.locator('.side-bottom').getByText('Open repository').click()
  const picker = left.getByRole('dialog', { name: 'Open repository' })
  await picker.getByPlaceholder('~/Projects/my-app').fill(cwd)
  await button(picker, 'Open repository').click()
  await review(left)
  const first = 'Check the empty state.\n  Preserve this example. '
  await line(left)
  await editor(left).fill(first)
  const right = await context.newPage()
  await right.goto(url)
  await review(right)
  assert.equal(await editor(right).count(), 0)
  await line(right)
  const second = 'Different checkout note in this window'
  await editor(right).fill(second)
  await file(left, 'beta.js')
  assert.equal(await editor(left).count(), 0)
  await file(left, 'alpha.js')
  assert.equal(await editor(left).inputValue(), first)

  // Both reads stall on a quick round trip. The first alpha patch must
  // not become editable again while the second alpha read is pending.
  const release = Promise.withResolvers()
  const action = url + '/api/action'
  const hold = async (route) => {
    const req = route.request().postDataJSON()
    if (req.type !== 'diff') return route.fallback()
    await release.promise
    if (req.path === 'alpha.js') {
      requests.push(req)
      return route.fulfill({ status: 503, json: { error: 'Checkout temporarily unavailable' } })
    }
    return route.fallback()
  }
  await left.route(action, hold)
  try {
    for (const name of ['beta.js', 'alpha.js']) {
      const requested = left.waitForRequest((r) => r.url() === action && r.postDataJSON().path === name)
      await left.locator('.git-file').filter({ hasText: name }).click()
      await requested
      assert.equal(await left.locator('.git-diff').count(), 0, 'No stale diff for ' + name)
      assert.equal(await editor(left).count(), 0)
      assert.ok(await left.getByText('Loading diff…').isVisible())
    }
  } finally {
    release.resolve()
  }
  await left.getByText('Checkout temporarily unavailable').waitFor()
  await left.unroute(action, hold)
  await button(left, 'Try again').click()
  assert.equal(await editor(left).inputValue(), first)
  await right.reload()
  await review(right)
  assert.equal(await editor(right).inputValue(), second)
  // A partially edited collected note stays distinct from a new inline comment.
  await button(left, 'Add to review').click()
  const board = (page) => page.getByRole('button', { name: /^Review\s*1$/ }).click()
  await board(left)
  await button(left, 'Edit comment').click()
  const changed = 'Check both null and zero.'
  await editor(left).fill(changed)
  assert.ok(await button(left, 'Draft task').isDisabled())
  await button(left, 'Back to files').click()
  assert.equal(await editor(left).inputValue(), changed)
  await left.reload()
  await review(left)
  assert.equal(await editor(left).inputValue(), changed)
  await button(left, 'Save comment').click()
  await file(left, 'gamma.js')
  await line(left)
  const longLine = 'Does the final word belong here?'
  await editor(left).fill(longLine)
  await file(left, 'beta.js')
  await line(left)
  const pending = 'Unfinished private question'
  await editor(left).fill(pending)
  await board(left)
  await left.getByText(pending, { exact: true }).waitFor()
  await button(left, 'Back to files').click()
  await file(left, 'beta.js')
  assert.equal(await editor(left).inputValue(), pending)

  // A changed line must never inherit the previous comment just because its number matches.
  writeFileSync(join(cwd, 'beta.js'), 'const count = 5\n')
  writeFileSync(join(cwd, 'gamma.js'), prefix + ' replacement\n')
  await left.reload()
  await review(left)
  await file(left, 'beta.js')
  assert.equal(await editor(left).count(), 0)
  await file(left, 'gamma.js')
  assert.equal(await editor(left).count(), 0, 'the first 300 characters are identical')
  await board(left)
  const detached = left.locator('.git-note-text').filter({ hasText: pending })
  assert.ok((await detached.innerText()).includes('const count = 1'))
  await button(detached, 'Discard').click()
  await detached.waitFor({ state: 'detached' })
  const remaining = left.locator('.git-note-text').filter({ hasText: longLine })
  assert.ok((await remaining.innerText()).includes(prefix + ' original'))
  await button(remaining, 'Discard').click()
  await remaining.waitFor({ state: 'detached' })
  await button(right, 'Cancel').click()
  await right.reload()
  await review(right)
  assert.equal(await editor(right).count(), 0)
  await line(right)
  assert.equal(await editor(right).inputValue(), '')
  assert.ok(requests.every(({ type }) => ['open', 'changes', 'diff'].includes(type)))
  for (const text of [first, second, changed, pending, longLine])
    assert.ok(!JSON.stringify(requests).includes(JSON.stringify(text).slice(1, -1)))
  assert.deepEqual(errors, [])
})

const saved = (page) =>
  page.waitForFunction(() => window.dispatchEvent(new Event('relay:can-quit', { cancelable: true })))
const records = (page) =>
  page.evaluate(async () => {
    const db = await new Promise((ok, fail) => {
      const r = indexedDB.open('relay-git-reviews')
      r.onsuccess = () => ok(r.result)
      r.onerror = fail
    })
    try {
      return await new Promise((ok, fail) => {
        const r = db.transaction('gitReviews').objectStore('gitReviews').getAll()
        r.onsuccess = () => ok(r.result)
        r.onerror = fail
      })
    } finally {
      db.close()
    }
  })

test(
  'a browser and host restart keeps separate reviews and rejects a replacement repository at the same path',
  { timeout: 60000 },
  async (t) => {
    const cwd = temporaryRepository(t)
    const swap = temporaryRepository(t)
    const code = 'const inventory = 312 // do not persist this line'
    for (const repo of [cwd, swap])
      for (const name of ['alpha.js', 'beta.js']) writeFileSync(join(repo, name), code + '\n')
    const relay = relayServer('git-reopen', { built: true })
    let context
    t.after(() => relay.cleanup(context))
    async function launch() {
      const url = await relay.start()
      context = await chromium.launchPersistentContext(join(relay.home, 'profile'), {
        headless: true,
        viewport: { width: 840, height: 560 },
      })
      context.setDefaultTimeout(6500)
      await context.route('**/*', (route) =>
        new URL(route.request().url()).origin === url ? route.continue() : route.abort(),
      )
      return url
    }
    const url = await launch()
    async function visit(open = false) {
      const p = await context.newPage()
      await p.goto(url)
      if (open) {
        await button(p, 'Show sidebar').click()
        await p.locator('.side-bottom').getByText('Open repository').click()
        const picker = p.getByRole('dialog', { name: 'Open repository' })
        await picker.getByPlaceholder('~/Projects/my-app').fill(cwd)
        await button(picker, 'Open repository').click()
      }
      await review(p)
      return p
    }
    const left = await visit(true)
    await line(left)
    const comment = 'Did we count backorders?'
    const edited = '  Follow up on returns.\nKeep the count precise. '
    await editor(left).fill(comment)
    await button(left, 'Add to review').click()
    await button(left, 'Edit comment').click()
    await editor(left).fill(edited)
    await file(left, 'beta.js')
    await line(left)
    const original = 'Confirm the supplier count'
    await editor(left).fill(original)
    await button(left, 'Add to review').click()
    await button(left, 'Edit comment').click()
    const shifted = 'Check this before ordering more'
    await editor(left).fill(shifted)
    await saved(left)
    const right = await visit()
    assert.equal(await button(right, 'Restore review').count(), 0)
    const other = 'Second independent draft'
    await line(right)
    await editor(right).fill(other)
    await saved(right)
    const copies = await records(right)
    assert.equal(copies.length, 2)
    assert.ok(!JSON.stringify(copies).includes(code))
    assert.ok(!JSON.stringify(copies).includes(cwd))
    await context.close()
    await relay.stop()
    writeFileSync(join(cwd, 'beta.js'), 'const inventory = 100\n')
    // A different repository at exactly the same path, branch and line.
    renameSync(cwd, cwd + '.old')
    renameSync(swap, cwd)
    try {
      assert.equal(await launch(), url)
      const replacement = await visit()
      await replacement.getByRole('button', { name: 'Review', exact: true }).click()
      await replacement.getByText('No comments yet').waitFor()
      assert.equal(await button(replacement, 'Restore review').count(), 0)
      assert.ok(!(await replacement.locator('body').innerText()).includes(other))
      await replacement.close()
    } finally {
      renameSync(cwd, swap)
      renameSync(cwd + '.old', cwd)
    }
    const first = await visit()
    const second = await visit()
    for (const p of [first, second])
      await p.getByLabel('Saved review', { exact: true }).selectOption({ index: 1 })
    await button(first, 'Discard saved review').click()
    await button(first, 'Keep review').click()
    assert.equal((await records(first)).length, 2)
    await button(first, 'Restore review').click()
    assert.equal(await editor(first).inputValue(), edited)
    await button(second, 'Restore review').click()
    await second.getByText(/Could not reopen this review/).waitFor()
    await button(second, 'Refresh reviews').click()
    await button(second, 'Restore review').click()
    assert.equal(await editor(second).inputValue(), other)
    await button(second, 'Cancel').click()
    await saved(second)
    assert.equal((await records(second)).length, 1)
    await button(first, 'Cancel').click()
    await file(first, 'beta.js')
    assert.equal(await editor(first).count(), 0)
    await first.getByRole('button', { name: /^Review\s*1$/ }).click()
    await first.getByText(comment, { exact: true }).waitFor()
    await first.getByText(shifted, { exact: true }).waitFor()
    await first.getByText(original, { exact: true }).waitFor()
    const detached = first.locator('.git-note-text')
    await button(detached.filter({ hasText: original }), 'Discard').click()
    await button(detached.filter({ hasText: shifted }), 'Discard').click()
    await button(first, 'Remove comment').click()
    await saved(first)
    assert.deepEqual(await records(first), [])
    // A blocked local write must retain the active text and guard a native quit until retry.
    await button(first, 'Back to files').click()
    await file(first, 'alpha.js')
    await line(first)
    await first.evaluate(() => {
      const put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (...args) {
        if (this.name === 'gitReviews') throw new DOMException('Full', 'QuotaExceededError')
        return put.apply(this, args)
      }
      window.restorePut = () => {
        IDBObjectStore.prototype.put = put
      }
    })
    await editor(first).fill(edited)
    await button(first, 'Retry save').waitFor()
    const canQuit = () =>
      first.evaluate(() => window.dispatchEvent(new Event('relay:can-quit', { cancelable: true })))
    assert.equal(await canQuit(), false)
    await first.evaluate(() => window.restorePut())
    await button(first, 'Retry save').click()
    await saved(first)
    assert.equal((await records(first))[0].entries[0].comment, edited)
    await editor(first).fill('token = synthetic-value')
    await first.getByText(/comments can’t be saved for restart/).waitFor()
    assert.equal(await canQuit(), false)
    assert.deepEqual(await records(first), [])
    await button(first, 'Cancel').click()
    await saved(first)
    await line(first)
    await editor(first).fill('Retire just this draft.')
    await saved(first)
    await first.close()
    const final = await visit()
    await button(final, 'Discard saved review').click()
    await button(final, 'Confirm discard').click()
    await button(final, 'Restore review').waitFor({ state: 'detached' })
    await final.locator('.git-recovery').waitFor({ state: 'detached' })
    assert.deepEqual(await records(final), [])
  },
)
