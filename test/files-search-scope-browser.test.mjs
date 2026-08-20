import assert from 'node:assert/strict'
import { renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { examples } from '../server/files/demo.mjs'
import { filesAction } from '../server/files/index.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const path = 'src/[entry].ts'
const query = 'Rate.*'
const demo = {
  id: 'sample',
  name: 'Sample',
  demo: true,
  workers: [{ id: 'solo', name: 'Solo', cwd: '/fixture/solo' }],
}

async function openFiles(t, project = demo) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for file search checks')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
        import { createRoot } from 'react-dom/client'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import Files from './src/files/Files'
        window.drafts = []
        async function read(type, args) {
          const result = await window.action(type, args)
          if (type === 'searchFiles' && window.hold) {
            window.hold = false
            await new Promise(resolve => { window.release = resolve })
          }
          return result
        }
        createRoot(document.querySelector('.modal')).render(<Files p={window.project}
          panel={{kind:'files'}} act={read} open={draft => window.drafts.push(draft)} />)
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 390, height: 844 }, hasTouch: true })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const calls = []
  const replies = []
  await page.exposeFunction('action', async (type, args) => {
    if (type === 'searchFiles') calls.push(args)
    const result = await filesAction(project, { type, ...args })
    if (!project.demo) replies.push(result)
    return result
  })
  // Give Web Crypto a local secure origin while keeping all requests offline.
  const origin = 'http://127.0.0.1:49197/'
  const body = '<!doctype html><div class="shade panel-files"><div class="modal"></div></div>'
  await page.route('**/*', (route) =>
    route.request().url() === origin ? route.fulfill({ contentType: 'text/html', body }) : route.abort(),
  )
  await page.goto(origin)
  await page.evaluate((p) => {
    window.project = p
  }, project)
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  return { page, calls, replies, errors }
}

test('scoped search on a phone keeps page and excerpt ownership and drops late replies', async (t) => {
  // Exercise real server paging without granting the browser filesystem access.
  const lines = Array.from({ length: 101 }, (_, i) => query + ' ' + (i + 1))
  examples.set(path, [...lines, 'rate.* lowercase', 'Rate123'].join('\n'))
  examples.set('src-copy/other.ts', query + ' outside')
  t.after(() => {
    examples.delete(path)
    examples.delete('src-copy/other.ts')
  })
  const fixture = await openFiles(t)
  if (!fixture) return
  const { page, calls, errors } = fixture
  const button = (name) => page.getByRole('button', { name, exact: true })
  const tap = (name) => button(name).tap()
  const field = page.getByLabel('Search file contents')
  const scope = page.getByLabel('Search path', { exact: true })
  const results = page.locator('.files-match')

  async function holdSearch() {
    await page.evaluate(() => {
      window.hold = true
      window.release = undefined
    })
    await field.press('Enter')
    await page.waitForFunction(() => !!window.release)
  }
  async function releaseSearch() {
    await page.evaluate(() => {
      window.release()
      return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    })
    assert.equal(await results.count(), 0)
  }

  await tap('Search')
  await field.fill(query)
  await tap('Match case')
  await tap('Files')
  await tap('src')
  const here = page.getByRole('button', { name: /^Search here/ })
  await here.waitFor()
  await tap('src')
  assert.equal(await button('src').getAttribute('aria-expanded'), 'false')
  await here.tap()
  assert.equal(await scope.inputValue(), 'src/')
  assert.equal(await field.inputValue(), query)
  assert.equal(await button('Match case').getAttribute('aria-pressed'), 'true')
  assert.equal(calls.length, 0)
  await field.press('Enter')
  await button('Next page').waitFor()
  await page.getByText('Partial search', { exact: true }).waitFor()
  assert.equal(await results.count(), 100)
  const layout = page.locator('.files-view, .files-repo-search, .files-repo-search .files-list')
  assert.ok(
    await layout.evaluateAll((nodes) => nodes.every((node) => node.scrollWidth <= node.clientWidth + 1)),
  )
  await tap('Next page')
  await button(path + ', line 101').waitFor()
  assert.equal(await results.count(), 1)
  assert.ok(await button('Next page').isDisabled())
  await tap('Previous page')
  await button(path + ', line 1').waitFor()
  assert.ok(await button('Previous page').isDisabled())
  await tap('Next page')
  await button(path + ', line 101').waitFor()
  // A finished page survives tab changes without a fresh scan.
  await tap('Files')
  await tap('Search')
  await button(path + ', line 101').waitFor()
  assert.equal(calls.length, 4)
  for (const args of calls) {
    assert.equal(args.query, query)
    assert.equal(args.caseSensitive, true)
    assert.equal(args.scope, 'src/')
  }
  assert.ok(calls[1].cursor)
  assert.ok(calls[2].cursor && calls[2].cursor !== calls[1].cursor)
  assert.ok(calls[3].cursor)
  await tap(path + ', line 101')
  await page.locator('.files-code mark').waitFor()
  await tap('Add excerpt')
  await button('Review excerpts').waitFor()
  await tap('Back to files')
  await scope.fill(path)
  assert.equal(await results.count(), 0)
  await holdSearch()
  assert.equal(calls.at(-1).scope, path)
  assert.ok(!calls.at(-1).cursor)
  await tap('Files')
  await tap('Search')
  await releaseSearch()
  assert.equal(await scope.inputValue(), path)
  await tap('Clear search path')
  assert.equal(await scope.inputValue(), '')
  assert.equal(await field.inputValue(), query)
  assert.equal(calls.length, 5)

  await tap('Review excerpts')
  await tap('New task from excerpts')
  await page.waitForFunction(() => window.drafts.length)
  const [draft] = await page.evaluate(() => window.drafts)
  assert.equal(draft.contextDraft, 'Source excerpt from ' + path + '#L101\n~~~\nRate.* 101\n~~~')
  assert.equal(draft.fileEvidence.worker, '')
  assert.equal(draft.fileEvidence.ranges[0].start, 101)
  await tap('Continue browsing')

  await holdSearch()
  assert.ok(!calls.at(-1).scope)
  await page.getByLabel('Checkout').selectOption('solo')
  await tap('Search')
  await releaseSearch()
  assert.equal(await button('Review excerpts').count(), 0)
  await page.setViewportSize({ width: 1200, height: 820 })
  await field.fill(query)
  await scope.fill('../src')
  await scope.press('Enter')
  await page.getByText(/relative to this checkout/i).waitFor()
  assert.equal(await scope.inputValue(), '../src')
  assert.equal(await results.count(), 0)
  await scope.fill('src/missing.ts')
  await scope.press('Enter')
  await page.getByText(/No searchable files/i).waitFor()
  assert.equal(await results.count(), 0)
  await scope.fill(path)
  await scope.press('Enter')
  await button(path + ', line 1').waitFor()
  assert.equal(calls.at(-1).worker, 'solo')
  assert.equal(calls.at(-1).scope, path)
  assert.deepEqual(errors, [])
})

async function checkout(t, contents) {
  const cwd = temporaryRepository(t)
  writeFileSync(join(cwd, 'entry.ts'), contents)
  const fixture = await openFiles(t, { id: 'p', name: 'Synthetic', cwd, workers: [] })
  if (!fixture) return
  const { page } = fixture
  const button = (name) => page.getByRole('button', { name, exact: true })
  const click = (name) => button(name).click()
  const field = page.getByLabel('Search file contents')
  const branch = (name) => writeFileSync(join(cwd, '.git/HEAD'), 'ref: refs/heads/' + name + '\n')
  const blocked = async (marker) => {
    await page
      .getByText(/Refresh the file list/i)
      .first()
      .waitFor()
    assert.deepEqual(await page.evaluate(() => window.drafts), [])
    if (marker) {
      assert.doesNotMatch(JSON.stringify(fixture.replies), marker)
      assert.doesNotMatch(await page.locator('.files-view').textContent(), marker)
    }
  }
  await button('entry.ts').waitFor()
  assert.equal(
    fixture.replies.some((reply) => reply.path),
    false,
  )
  await page.locator('.files-heading').getByText('main').waitFor({ state: 'attached' })
  return { ...fixture, button, click, field, branch, blocked, cwd }
}

test('retrying a paged search cannot switch branches under an old heading', async (t) => {
  const fixture = await checkout(t, 'needle\n'.repeat(101))
  if (!fixture) return
  const { page, click, field, branch, blocked, cwd, errors } = fixture
  await page.setViewportSize({ width: 1200, height: 820 })
  await click('Search')
  await field.fill('needle')
  await field.press('Enter')
  await page.getByLabel('Next page').waitFor()
  // Expire the cursor, then change the checkout before retrying without a cursor.
  writeFileSync(join(cwd, 'extra.ts'), '')
  await click('Next page')
  await page.getByText(/Search results changed/i).waitFor()
  branch('fix-orders')
  writeFileSync(join(cwd, 'entry.ts'), 'needle branch-only\n')
  await field.press('Enter')
  await blocked(/branch-only/)
  await click('Refresh file list')
  await page.locator('.files-heading').getByText('fix-orders').waitFor()
  assert.equal(await field.inputValue(), 'needle')
  await field.press('Enter')
  await page.locator('.files-match').filter({ hasText: 'branch-only' }).waitFor()
  assert.deepEqual(errors, [])
})

test('an unchanged search hit cannot open another repository at the same path', async (t) => {
  const fixture = await checkout(t, 'needle\noriginal\n')
  if (!fixture) return
  const { page, button, click, field, blocked, cwd, errors } = fixture
  await click('Search')
  await field.fill('needle')
  await field.press('Enter')
  await button('entry.ts, line 1').waitFor()
  // Keep the directory, branch, file path and matching line unchanged.
  const other = temporaryRepository(t)
  renameSync(join(cwd, '.git'), join(other, 'saved'))
  renameSync(join(other, '.git'), join(cwd, '.git'))
  writeFileSync(join(cwd, 'entry.ts'), 'needle\nreplacement-only\n')
  await click('entry.ts, line 1')
  await blocked(/replacement-only/)
  assert.equal(await button('New task').and(page.locator(':enabled')).count(), 0)
  await click('Refresh files')
  await click('Files')
  await button('entry.ts').waitFor()
  assert.doesNotMatch(JSON.stringify(fixture.replies), /replacement-only/)
  await click('entry.ts')
  await page.getByText('replacement-only', { exact: true }).waitFor()
  await click('Line 1')
  await click('New task')
  await page.waitForFunction(() => window.drafts.length)
  const draft = await page.evaluate(() => window.drafts[0])
  const ids = fixture.replies.filter((reply) => reply.files).map((reply) => reply.checkoutId)
  assert.notEqual(ids[0], ids.at(-1))
  assert.equal(draft.fileEvidence.checkoutId, ids.at(-1))
  assert.equal(draft.contextDraft, 'Source excerpt from entry.ts#L1\n~~~\nneedle\n~~~')
  assert.deepEqual(errors, [])
})

test('changing branches with identical bytes blocks direct drafts, Add and reviewed handoff', async (t) => {
  const fixture = await checkout(t, 'needle\n')
  if (!fixture) return
  const { page, button, click, branch, blocked, errors } = fixture
  await page.setViewportSize({ width: 1200, height: 820 })
  await click('entry.ts')
  for (const [name, action] of [
    ['other', 'New task'],
    ['third', 'Add excerpt'],
  ]) {
    await click('Line 1')
    branch(name)
    await click(action)
    await blocked()
    await click('Refresh files')
    await page.locator('.files-heading').getByText(name).waitFor()
    assert.equal(await button('Review excerpts').count(), 0)
    await click('entry.ts')
  }
  // The checkout may also change while the browser computes the line digest.
  await click('Line 1')
  await page.evaluate(() => {
    const digest = crypto.subtle.digest.bind(crypto.subtle)
    crypto.subtle.digest = async (...args) => {
      crypto.subtle.digest = digest
      await new Promise((resolve) => {
        window.releaseDigest = resolve
      })
      return digest(...args)
    }
  })
  await click('Add excerpt')
  await page.waitForFunction(() => !!window.releaseDigest)
  branch('during-hash')
  await page.evaluate(() => window.releaseDigest())
  await blocked()
  await click('Refresh files')
  await click('entry.ts')
  await click('Line 1')
  await click('Add excerpt')
  await button('Review excerpts').waitFor()
  // Refreshing the same checkout preserves the selection.
  await click('Refresh files')
  await click('Review excerpts')
  await page.getByLabel('Task context preview').waitFor()
  branch('final')
  await click('New task from excerpts')
  await blocked()
  await click('Refresh files')
  await page.locator('.files-heading').getByText('final').waitFor()
  assert.equal(await button('Review excerpts').count(), 0)
  assert.deepEqual(errors, [])
})

test('a pinned file uses the current checkout and the same evidence and privacy checks', async (t) => {
  const fixture = await checkout(t, 'original source\n')
  if (!fixture) return
  const { page, button, click, cwd, replies, errors } = fixture
  await page.setViewportSize({ width: 1200, height: 820 })
  await click('entry.ts')
  await click('Pin file')
  const pin = button('Open pinned file entry.ts')
  await pin.waitFor()
  assert.equal(replies.filter((reply) => reply.path).length, 1)
  writeFileSync(join(cwd, 'entry.ts'), 'reviewed excerpt\n')
  await pin.click()
  await page.getByText('reviewed excerpt', { exact: true }).waitFor()
  await click('Line 1')
  await click('New task')
  await page.waitForFunction(() => window.drafts.length === 1)
  const draft = await page.evaluate(() => window.drafts.shift())
  assert.equal(draft.evidenceKind, 'files')
  assert.equal(draft.fileEvidence.checkoutId, replies[0].checkoutId)
  assert.equal(draft.contextDraft, 'Source excerpt from entry.ts#L1\n~~~\nreviewed excerpt\n~~~')

  const secret = 'ghp_' + 'x'.repeat(36)
  writeFileSync(join(cwd, 'entry.ts'), secret)
  await click('New task')
  await page.getByText(/file changed or is unavailable/i).waitFor()
  assert.deepEqual(await page.evaluate(() => window.drafts), [])
  await pin.click()
  await page.getByText(/private files are unavailable/i).waitFor()
  assert.equal(await button('New task').count(), 0)
  assert.ok(!JSON.stringify(replies).includes(secret))
  const stored = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))
  assert.doesNotMatch(stored, /reviewed excerpt|original source|ghp_/)
  assert.ok(!stored.includes(cwd))
  writeFileSync(join(cwd, '.gitignore'), 'entry.ts\n')
  await click('Refresh files')
  await pin.waitFor()
  assert.ok(await pin.isDisabled())
  await click('Unpin entry.ts')
  assert.equal(await pin.count(), 0)
  assert.deepEqual(errors, [])
})

test('a checked search discovery can be pinned before refreshing the file tree', async (t) => {
  const fixture = await checkout(t, 'existing file\n')
  if (!fixture) return
  const { page, click, field, cwd, errors } = fixture
  await page.setViewportSize({ width: 1200, height: 820 })
  writeFileSync(join(cwd, 'new.ts'), 'discover me\n')
  await click('Search')
  await field.fill('discover me')
  await field.press('Enter')
  await click('new.ts, line 1')
  await click('Pin file')
  await click('Files')
  await click('entry.ts')
  await page.getByText('existing file', { exact: true }).waitFor()
  await click('Open pinned file new.ts')
  await page.getByRole('region', { name: 'Source code' }).getByText('discover me', { exact: true }).waitFor()
  assert.deepEqual(errors, [])
})
