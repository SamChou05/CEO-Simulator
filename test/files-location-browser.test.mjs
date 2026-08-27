import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

import { filesAction } from '../server/files/index.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

async function viewer(t, project, intercept) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for file locations')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import {createRoot} from 'react-dom/client'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import Files from './src/files/Files'
        window.drafts=[]
        createRoot(document.querySelector('.modal')).render(
          <Files p={window.project} act={window.action} panel={{kind:'files'}} foreground
            open={draft=>window.drafts.push(draft)} />
        )
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 390, height: 844 }, hasTouch: true })
  page.setDefaultTimeout(4500)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  t.after(() => assert.deepEqual(errors, []))
  const reads = []
  await page.exposeFunction('action', async (type, args) => {
    if (type === 'readFile') reads.push(args)
    const result = await filesAction(project, { type, ...args })
    return intercept ? intercept(type, args, result) : result
  })
  const origin = 'https://relay.invalid/'
  await page.route(origin, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><meta name="viewport" content="width=device-width"><div class="shade panel-files"><div class="modal" role="dialog" tabindex="-1"></div></div>',
    }),
  )
  await page.goto(origin)
  await page.evaluate((p) => {
    window.project = p
  }, project)
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  return { page, reads }
}

test('Filter files opens explicit source locations, respects literal names and retains full-line evidence', async (t) => {
  const cwd = temporaryRepository(t)
  mkdirSync(join(cwd, 'src'))
  mkdirSync(join(cwd, 'archive/src'), { recursive: true })
  const literal = process.platform === 'win32' ? 'src/main.ts#L7' : 'src/main.ts:7'
  const range = 'src/other.ts#L42-L54'
  const rows = Array.from({ length: 100 }, (_, i) => 'Other row ' + (i + 1))
  writeFileSync(join(cwd, literal), 'Exact filename')
  writeFileSync(join(cwd, 'archive', literal), 'Earlier substring match')
  writeFileSync(join(cwd, range + '.log'), 'Ordinary filter match')
  writeFileSync(
    join(cwd, 'src/main.ts'),
    Array.from({ length: 200 }, (_, i) => '🚩Row ' + (i + 1)).join('\n'),
  )
  writeFileSync(join(cwd, 'src/other.ts'), rows.join('\r\n'))

  const fixture = await viewer(t, { id: 'atlas', name: 'Atlas', cwd, workers: [] })
  if (!fixture) return
  const { page, reads } = fixture
  const filter = page.getByLabel('Filter files')
  const button = (name) => page.getByRole('button', { name, exact: true })
  const location = button('Open location')
  const code = page.getByRole('region', { name: 'Source code' })
  async function selected(start, end = start) {
    await button('Line ' + end)
      .and(page.locator(':focus'))
      .waitFor()
    assert.equal(await page.getByLabel('Start line').inputValue(), String(start))
    assert.equal(await page.getByLabel('End line').inputValue(), String(end))
  }

  await filter.pressSequentially('src/main.ts:189')
  await location.waitFor()
  assert.ok(
    await location.evaluate((el) => {
      const box = el.getBoundingClientRect()
      return box.left >= 0 && box.right <= innerWidth && el.scrollWidth <= el.clientWidth + 1
    }),
    'Open location must fit at 390px',
  )
  assert.deepEqual(reads, [])
  await filter.press('Enter')
  await selected(189)
  await button('Back to files').tap()

  // Enter must prefer the exact literal over both the line and a lexically earlier substring.
  await filter.fill(literal)
  await button(literal).waitFor()
  assert.equal(await location.count(), 0)
  await filter.press('Enter')
  await code.getByText('Exact filename', { exact: true }).waitFor()
  assert.deepEqual(
    reads.map(({ path }) => path),
    ['src/main.ts', literal],
  )
  assert.equal(await code.getByRole('button', { pressed: true }).count(), 0)

  await page.setViewportSize({ width: 1280, height: 860 })
  await filter.fill('src/main.ts:9:3')
  await filter.press('Enter')
  await selected(9)
  // The leading emoji occupies two UTF-16 units. A column marker never clips evidence.
  assert.equal(await code.locator('mark').innerText(), 'R')
  await button('Add excerpt').click()
  await button('Review excerpts').waitFor()
  await filter.fill('src/other.ts:999')
  await filter.press('Enter')
  await page
    .getByRole('alert')
    .filter({ hasText: /loaded preview/i })
    .waitFor()
  assert.equal(await code.getByRole('button', { pressed: true }).count(), 0)

  // A partial literal match stays browseable alongside the explicit keyboard action.
  const before = reads.length
  await filter.fill(range)
  await button(range + '.log').waitFor()
  assert.equal(reads.length, before)
  await filter.press('Enter')
  await selected(42, 54)
  await button('Add excerpt').click()
  await page.getByText(/2 \/ 6 excerpts/).waitFor()
  await button('Review excerpts').click()
  const expected = [
    'Source excerpt from src/main.ts#L9\n~~~\n🚩Row 9\n~~~',
    'Source excerpt from ' + range + '\n~~~\n' + rows.slice(41, 54).join('\n') + '\n~~~',
  ].join('\n\n')
  assert.equal(await page.getByLabel('Task context preview').textContent(), expected)
  assert.deepEqual(await page.evaluate(() => window.drafts), [])
  await button('New task from excerpts').click()
  await page.waitForFunction(() => window.drafts.length === 1)
  const [draft] = await page.evaluate(() => window.drafts)
  assert.equal(draft.contextDraft, expected)
  assert.ok(draft.fileEvidence.checkoutId)
  assert.ok(reads.every(({ checkoutId }) => checkoutId === draft.fileEvidence.checkoutId))
  assert.deepEqual(
    draft.fileEvidence.ranges.map(({ path, start, end }) => [path, start, end]),
    [
      ['src/main.ts', 9, 9],
      ['src/other.ts', 42, 54],
    ],
  )
})

test('ambiguous addresses require a choice and invalid pastes and partial lines never select text', async (t) => {
  const cwd = temporaryRepository(t)
  mkdirSync(join(cwd, 'src'))
  writeFileSync(join(cwd, 'src/main.ts'), 'first\nsecond\nthird')
  if (process.platform !== 'win32') writeFileSync(join(cwd, 'src/main.ts:3'), 'literal\nsecond literal')
  writeFileSync(join(cwd, 'src/large.ts'), ('x'.repeat(1023) + '\n').repeat(255) + 'last '.repeat(250))
  const fixture = await viewer(t, { id: 'atlas', name: 'Atlas', cwd, workers: [] })
  if (!fixture) return
  const { page, reads } = fixture
  const filter = page.getByLabel('Filter files')
  const button = (name) => page.getByRole('button', { name, exact: true })
  const code = page.getByRole('region', { name: 'Source code' })
  await filter.fill('src/main.ts:2')
  for (const value of ['src/main.ts:1\n2', 'x'.repeat(257)]) {
    const accepted = await filter.evaluate((el, value) => {
      const data = new DataTransfer()
      data.setData('text/plain', value)
      return el.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      )
    }, value)
    assert.equal(accepted, false)
    await page.getByText(/Paste one line/).waitFor()
    await filter.press('Enter')
    assert.equal(await filter.inputValue(), 'src/main.ts:2')
  }
  await filter.press('Escape')
  assert.equal(await filter.inputValue(), '')
  if (process.platform !== 'win32') {
    await filter.fill('src/main.ts:3:2')
    await filter.press('ArrowDown')
    await button('Open location').and(page.locator(':focus')).press('Enter')
    await page.getByText('Choose the file and line to open.').waitFor()
    assert.deepEqual(reads, [])
    await page.locator('.files-location button:focus').first().waitFor()
    await page.keyboard.press('Tab')
    await page.locator('.files-location button:focus').filter({ hasText: 'src/main.ts:3' }).waitFor()
    await page.keyboard.press('Enter')
    await button('Line 2').and(page.locator(':focus')).waitFor()
    assert.equal(reads.at(-1).path, 'src/main.ts:3')
    await code.getByText('second literal').waitFor()
    await button('Back to files').tap()
  }
  await filter.fill('src/large.ts#L255-L256')
  await button('Open location').tap()
  await page
    .getByRole('alert')
    .filter({ hasText: /loaded preview/ })
    .waitFor()
  assert.equal(await code.getByRole('button', { pressed: true }).count(), 0)
  assert.ok(await button('Add excerpt').isDisabled())
  assert.deepEqual(await page.evaluate(() => window.drafts), [])
})

test('late literal matches win, changed filters cancel and a replaced checkout cannot open its copy', async (t) => {
  const cwd = temporaryRepository(t)
  const replacement = temporaryRepository(t)
  const literal = 'main.ts#L2'
  writeFileSync(join(cwd, 'main.ts'), 'one\ntwo')
  writeFileSync(join(cwd, literal), 'Exact from original')
  writeFileSync(join(cwd, 'main.ts#L10'), 'Partial filename match')
  writeFileSync(join(replacement, 'main.ts'), 'Other checkout')
  const project = { id: 'atlas', name: 'Atlas', cwd, workers: [] }
  const filterResponse = Promise.withResolvers()
  let hold = Promise.withResolvers()
  const fixture = await viewer(t, project, async (type, args, result) => {
    if (type === 'listFiles') {
      // Simulate a capped initial list. The debounced filter and the explicit
      // shorter-name lookup can resolve in either order.
      if (args.query === '') return { ...result, files: [], truncated: true }
      if (args.query === literal) await filterResponse.promise
      if (args.query === 'main.ts') await hold.promise
    }
    return result
  })
  if (!fixture) return
  const { page, reads } = fixture
  await page.setViewportSize({ width: 1120, height: 840 })
  const filter = page.getByLabel('Filter files')
  const pending = page.getByText('Checking exact paths…')
  await filter.fill(literal)
  await filter.press('Enter')
  await pending.waitFor()
  filterResponse.resolve()
  await page.getByRole('button', { name: literal, exact: true }).waitFor()
  hold.resolve()
  await page.getByText('Exact from original').waitFor()
  assert.deepEqual(
    reads.map((item) => item.path),
    [literal],
  )

  hold = Promise.withResolvers()
  await filter.fill('main.ts:1')
  await filter.press('Enter')
  await pending.waitFor()
  await filter.fill('main.ts:2')
  hold.resolve()
  await filter.press('Enter')
  await page.getByRole('button', { name: 'Line 2', exact: true }).and(page.locator(':focus')).waitFor()
  assert.deepEqual(
    reads.map((item) => item.path),
    [literal, 'main.ts'],
  )

  // Wait for the literal filter on the original checkout. Changing the
  // checkout any earlier can expire the panel before the intended Enter.
  await filter.fill('main.ts#L1')
  await page.getByRole('button', { name: 'main.ts#L10', exact: true }).waitFor()
  project.cwd = replacement
  await filter.press('Enter')
  await page.getByRole('button', { name: 'Refresh file list' }).waitFor()
  assert.equal(reads.length, 2)
  assert.equal(await page.getByRole('region', { name: 'Source code' }).count(), 0)
})
