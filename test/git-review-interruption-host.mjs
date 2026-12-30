// Production Relay, real local Git reads and two independent tab sessions.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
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
