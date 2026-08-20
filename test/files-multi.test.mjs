import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { filesAction } from '../server/files/index.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const one = 'src/one.ts'
const two = 'src/two.ts'
const restricted = 'content-before-restriction'
const credential = 'ghp_' + 'x'.repeat(36)
const citation = (ref, text) => 'Source excerpt from ' + ref + '\n~~~\n' + text + '\n~~~'
const range = (path, start, end, text) => ({
  path,
  start,
  end,
  digest: createHash('sha256').update(text).digest('hex'),
})

function fixture(t) {
  const home = temporaryRepository(t)
  const cwd = join(home, 'project')
  const linked = join(home, 'linked')
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=fixture@example.org', ...args], {
      cwd,
      env: { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1' },
    })
  mkdirSync(join(cwd, 'src'), { recursive: true })
  git('init', '--quiet', '--template=', '-b', 'main')
  writeFileSync(join(cwd, one), 'alpha\nbeta\ngamma\n')
  git('add', '--all')
  git('commit', '-qm', 'base')
  git('worktree', 'add', '-q', '-b', 'codex/linked', linked)
  const first = citation(one + '#L1', 'one')
  const boundary = 'x'.repeat(12000 - first.length - 2 - citation(one + '#L8', '').length)
  writeFileSync(
    join(cwd, one),
    ['one', 'two', 'three', 'four', 'five', 'six', 'seven', boundary, boundary + 'x'].join('\n'),
  )
  const write = (path, text) => writeFileSync(join(linked, path), text)
  // Hash only the selected lines, normalized to LF, without the file's final newline.
  write(one, 'alpha\r\nbeta\r\ngamma\r\n')
  write(two, 'second file\n')
  write('src/stale.ts', 'original\n')
  write('src/restricted.ts', restricted + '\n')
  write('src/un,scoped.ts', 'comma in path\n')
  const workers = [
    { id: 'shared', name: 'Shared' },
    { id: 'solo', name: 'Solo', cwd: linked },
  ]
  return { project: { id: 'project', cwd, workers }, linked, first, write }
}

test('multi-file task excerpts stay in one checkout and validate the reviewed context before handoff', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for file excerpt checks')
  }
  t.after(() => browser.close())
  const { project, linked, first, write } = fixture(t)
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
          if (type === 'readFile' && args.path === window.hold) {
            window.hold = undefined
            await new Promise(resolve => { window.release = resolve })
          }
          return result
        }
        createRoot(document.querySelector('.modal')).render(<Files p={window.project}
          panel={{kind:'files', worker:'shared'}} act={read}
          open={draft => window.drafts.push(draft)} />)
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.exposeFunction('action', (type, args) => filesAction(project, { type, ...args }))
  const origin = 'http://127.0.0.1:49197/'
  const body = '<!doctype html><div class="shade panel-files"><div class="modal"></div></div>'
  await page.route('**/*', (route) =>
    route.request().url() === origin ? route.fulfill({ contentType: 'text/html', body }) : route.abort(),
  )
  await page.goto(origin)
  await page.evaluate((p) => {
    window.project = p
  }, project)
  const bundle = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.addStyleTag({ content: bundle('.css') })
  await page.addScriptTag({ content: bundle('.js') })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const click = (name) => button(name).click()
  const preview = page.locator('pre[aria-label="Task context preview"]')
  async function holdRead(action) {
    await page.evaluate((path) => {
      window.release = undefined
      window.hold = path
    }, one)
    await click(action)
    await page.waitForFunction(() => !!window.release)
  }
  async function add(start, end) {
    await click('Line ' + start)
    if (end) await button('Line ' + end).click({ modifiers: ['Shift'] })
    await click('Add excerpt')
    // The selection is re-read before it is accepted into the collection.
    await button('Review excerpts').and(page.locator(':enabled')).waitFor()
  }
  async function draft() {
    await page.waitForFunction(() => window.drafts.length === 1)
    return page.evaluate(() => window.drafts.shift())
  }

  const identity = async (worker) => (await filesAction(project, { type: 'listFiles', worker })).checkoutId
  async function openFirstFile() {
    await click('src')
    await click(one)
  }
  await openFirstFile()
  await click('Line 1')
  await click('New task')
  assert.deepEqual(await draft(), {
    kind: 'task',
    worker: 'shared',
    file: one,
    contextDraft: first,
    evidenceKind: 'files',
    fileEvidence: {
      project: project.id,
      checkoutId: await identity(''),
      worker: '',
      cwd: project.cwd,
      ranges: [range(one, 1, 1, 'one')],
    },
  })

  // The combined limit includes both citations and the two separating newlines.
  await add(1)
  assert.ok(await button('Add excerpt').isDisabled())
  await click('Line 9')
  assert.ok(await button('Add excerpt').isDisabled())
  await add(8)
  await click('Review excerpts')
  assert.equal((await preview.textContent()).length, 12000)
  await click('Remove ' + one + '#L8')
  await click('Continue browsing')
  for (let line = 2; line <= 6; line++) await add(line)
  await page.getByText(/6 \/ 6 excerpts · 1 file/).waitFor()
  await click('Line 7')
  assert.ok(await button('Add excerpt').isDisabled())

  await page.getByLabel('Checkout').selectOption('solo')
  await openFirstFile()
  await page.getByText('alpha', { exact: true }).waitFor()
  assert.equal(await button('Review excerpts').count(), 0)
  // A comma in the path would represent two distinct entries in Relay's file scope.
  await click('src/un,scoped.ts')
  await click('Line 1')
  assert.ok(await button('New task').isDisabled())
  assert.ok(await button('Add excerpt').isDisabled())
  await click(one)
  // Leaving the source while Add is checking it must preserve that selection.
  await click('Line 1')
  await button('Line 2').click({ modifiers: ['Shift'] })
  await holdRead('Add excerpt')
  await click(two)
  await page.getByText('second file', { exact: true }).waitFor()
  await page.evaluate(() => window.release())
  await button('Review excerpts').waitFor()
  await add(1)
  await click(one)
  await add(3)
  await click('src/stale.ts')
  await add(1)
  await click('src/restricted.ts')
  await add(1)
  await page.getByText(/5 \/ 6 excerpts · 4 files/).waitFor()
  await click('Review excerpts')
  await preview.waitFor()

  // Change files only after review, so the final submission must revalidate them.
  for (const [path, value] of [
    ['src/stale.ts', 'edited\n'],
    ['src/restricted.ts', restricted + '\n' + credential],
  ]) {
    write(path, value)
    await click('New task from excerpts')
    await page
      .getByText(/changed or unavailable/i)
      .first()
      .waitFor()
    assert.deepEqual(await page.evaluate(() => window.drafts), [])
    assert.equal(await preview.count(), 0)
    assert.ok(await button('New task from excerpts').isDisabled())
    // textContent includes the hidden source viewer behind the review screen.
    const dom = await page.locator('.files-view').textContent()
    assert.ok(!dom.includes(credential))
    if (path === 'src/restricted.ts') assert.ok(!dom.includes(restricted))
    await click('Remove ' + path + '#L1')
  }
  const combined = [
    citation(one + '#L1-L2', 'alpha\nbeta'),
    citation(two + '#L1', 'second file'),
    citation(one + '#L3', 'gamma'),
  ].join('\n\n')
  assert.equal(await preview.textContent(), combined)
  await click('New task from excerpts')
  assert.deepEqual(await draft(), {
    kind: 'task',
    worker: 'solo',
    file: one + ', ' + two,
    contextDraft: combined,
    evidenceKind: 'files',
    fileEvidence: {
      project: project.id,
      checkoutId: await identity('solo'),
      worker: 'solo',
      cwd: linked,
      ranges: [range(one, 1, 2, 'alpha\nbeta'), range(two, 1, 1, 'second file'), range(one, 3, 3, 'gamma')],
    },
  })
  // Leaving the checkout during a draft check must cancel that handoff.
  await holdRead('New task from excerpts')
  await page.getByLabel('Checkout').selectOption('')
  await openFirstFile()
  await page.getByText('one', { exact: true }).waitFor()
  await page.evaluate(() => window.release())
  await click('Line 1')
  assert.deepEqual(await page.evaluate(() => window.drafts), [])
  assert.equal(await button('Review excerpts').count(), 0)
  assert.deepEqual(errors, [])
})
