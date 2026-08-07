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

// Keep the browser offline and exercise the actual Files -> task panel contract.
// Git commands only touch the temporary fixture and its linked checkout.
test('source drafts keep checkout scope and reject stale search and preview text', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for file draft checks')
  }
  t.after(() => browser.close())
  const home = temporaryRepository(t)
  const cwd = join(home, 'project')
  const linked = join(home, 'linked')
  const path = 'src/session.ts'
  const write = (dir, value) => writeFileSync(join(dir, path), '// intro\nmarker: ' + value + '\n// end\n')
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=fixture@example.org', ...args], {
      cwd,
      env: { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1' },
    })
  mkdirSync(join(cwd, 'src'), { recursive: true })
  git('init', '--quiet', '--template=', '-b', 'main')
  write(cwd, 'base')
  git('add', '--all')
  git('commit', '-qm', 'base')
  git('worktree', 'add', '-q', '-b', 'codex/linked', linked)
  write(cwd, 'shared')
  write(linked, 'branch')
  const project = { id: 'example', cwd, workers: [{ id: 'solo', name: 'Solo', cwd: linked }] }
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
        const root = createRoot(document.querySelector('.modal'))
        window.drafts = []
        window.show = (p,worker) => root.render(<Files p={p} panel={{kind:'files',worker}}
          act={window.action} open={draft=>window.drafts.push(draft)} />)
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 375, height: 760 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.setDefaultTimeout(5000)
  await page.exposeFunction('action', (type, args) => filesAction(project, { type, ...args }))
  // Give Web Crypto a secure origin without contacting a server.
  const origin = 'http://127.0.0.1:49197/'
  const body = '<!doctype html><div class="shade panel-files"><div class="modal"></div></div>'
  await page.route('**/*', (route) =>
    route.request().url() === origin ? route.fulfill({ contentType: 'text/html', body }) : route.abort(),
  )
  await page.goto(origin)
  const bundled = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.addStyleTag({ content: bundled('.css') })
  await page.addScriptTag({ content: bundled('.js') })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const click = (name) => button(name).click()
  const result = path + ', line 2'
  async function search() {
    await click('Search')
    const query = page.getByLabel('Search file contents')
    await query.fill('marker')
    await query.press('Enter')
    await button(result).waitFor()
  }
  async function draft(value, worker) {
    await click(result)
    await page.locator('.files-code mark').waitFor()
    await click('New task')
    await page.waitForFunction(() => window.drafts.length)
    const panel = await page.evaluate(() => window.drafts.shift())
    assert.equal(panel.kind, 'task')
    assert.equal(panel.worker, worker)
    assert.equal(panel.file, path)
    assert.equal(panel.evidenceKind, 'files')
    assert.equal(panel.contextDraft, 'Source excerpt from ' + path + '#L2\n~~~\nmarker: ' + value + '\n~~~')
    const digest = createHash('sha256')
      .update('marker: ' + value)
      .digest('hex')
    const source = worker === 'solo' ? 'solo' : ''
    const { checkoutId } = await filesAction(project, { type: 'listFiles', worker: source })
    assert.deepEqual(panel.fileEvidence, {
      project: project.id,
      checkoutId,
      worker: source,
      cwd: worker === 'solo' ? linked : cwd,
      ranges: [{ path, start: 2, end: 2, digest }],
    })
  }
  await page.evaluate((p) => window.show(p, 'missing'), project)
  await page.getByText(/Choose an agent in this project/).waitFor()
  await page.getByLabel('Checkout').selectOption('')
  await search()
  // With only an isolated agent the shared checkout needs a new agent.
  await draft('shared', undefined)
  // The task form caches edits under the original owner, file and context.
  // Reopening this excerpt after agent creation must use that same key.
  project.workers.push({ id: 'first', name: 'First' })
  await page.evaluate((p) => window.show(p, 'missing'), project)
  await click('Back to files')
  await draft('shared', undefined)
  await page.evaluate((p) => window.show(p, 'first'), project)
  await search()
  await draft('shared', 'first')
  await page.getByLabel('Checkout').selectOption('solo')
  await search()
  await draft('branch', 'solo')
  await click('Back to files')
  // Same literal at the same coordinates, but a different surrounding line.
  write(linked, 'edited')
  await click(result)
  await page.getByText(/file changed/i).waitFor()
  assert.ok(await button('New task').isDisabled())
  await click('Line 2')
  write(linked, 'edited again')
  await click('New task')
  await page.getByText(/changed or is unavailable/).waitFor()
  assert.deepEqual(await page.evaluate(() => window.drafts), [])

  // A hash computed for one project must not open a task in its successor.
  await click('Try again')
  await click('Line 2')
  await page.evaluate(() => {
    const digest = crypto.subtle.digest.bind(crypto.subtle)
    crypto.subtle.digest = async (...args) => {
      const hash = await digest(...args)
      await new Promise((resolve) => {
        window.releaseDigest = resolve
      })
      return hash
    }
  })
  await click('New task')
  await page.waitForFunction(() => !!window.releaseDigest)
  await page.evaluate((p) => window.show({ ...p, id: 'other' }, 'first'), project)
  await button('Search').waitFor()
  await page.evaluate(() => window.releaseDigest())
  await click('Search')
  assert.deepEqual(await page.evaluate(() => window.drafts), [])
  assert.deepEqual(errors, [])
})
