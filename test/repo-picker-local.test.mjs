import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

test('recent repository identity is checked after resolving the Git root but before any writes', async (t) => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  let notifications = 0
  const coordinator = new Coordinator(store, new EventEmitter(), () => notifications++)
  const open = (cwd, options) => coordinator.action({ type: 'open', key: id(), cwd, ...options })
  const cwd = temporaryRepository(t)
  const other = temporaryRepository(t)
  const nested = join(cwd, 'src')
  mkdirSync(nested)
  const expectedProject = await open(cwd)
  const project = coordinator.projects.find((p) => p.id === expectedProject)
  project.branch = 'cached'
  coordinator.save(project)
  const before = structuredClone(coordinator.projects)
  const stored = store.load()
  const changes = notifications
  // A stale shortcut can resolve to an unregistered repository or one
  // owned by another project. Neither may be created, updated or logged.
  await assert.rejects(open(other, { expectedProject }), /recent repository/i)
  await assert.rejects(open(nested, { expectedProject: id() }), /recent repository/i)
  await assert.rejects(open(cwd, { expectedProject: null }), /recent repository/i)
  assert.deepEqual(coordinator.projects, before)
  assert.deepEqual(store.load(), stored)
  assert.equal(notifications, changes)

  assert.equal(await open(nested, { expectedProject }), expectedProject)
  assert.equal(project.branch, 'main')
  assert.equal(project.events.length, 1)
  assert.equal(await open(cwd), expectedProject)
  assert.notEqual(await open(other), expectedProject)
})

const { outputFiles } = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('..', import.meta.url)),
    loader: 'tsx',
    contents: `
      import {createRoot} from 'react-dom/client'
      import './src/style.css'
      import './src/themes.css'
      import {Repo} from './src/Repo'
      const root = createRoot(document.querySelector('.modal'))
      window.calls = []
      window.opened = []
      window.show = projects => root.render(<Repo projects={projects}
        close={() => root.render(null)}
        openProject={id=>window.opened.push(id)}
        act={(type,payload) => {
          window.calls.push({type,...payload})
          return new Promise((resolve,reject) => {
            window.respond = id => id ? resolve(id) : reject(new Error('Cannot find this folder'))
          })
        }}/> )
    `,
  },
  jsx: 'automatic',
  bundle: true,
  write: false,
  outdir: 'memory',
})
const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text

test('verified local repository shortcuts, pasted paths and inline retries', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for repository picker checks')
  }
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, viewport: { width: 390, height: 760 } })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const origin = 'https://relay.invalid/'
  await page.route('**/*', (route) => {
    const url = route.request().url()
    if (url === origin)
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div class="modal"></div>' })
    if (url === origin + 'api/cwd') return route.fulfill({ json: { cwd: '/fixture/current location' } })
    errors.push(url)
    return route.abort()
  })
  await page.goto(origin)
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const repository = (id, cwd, at) => ({ id, name: 'Garden', cwd, events: [{ at }] })
  const older = '/fixture/older/Garden',
    newer = '/fixture/' + 'nested'.repeat(16) + '/Garden'
  await page.evaluate(
    (projects) => window.show(projects),
    [
      repository('older', older, 1),
      { ...repository('demo', '/example', 10), demo: true },
      repository('unknown', undefined, 20),
      repository('newer', newer, 4),
    ],
  )
  const button = (name) => page.getByRole('button', { name, exact: true })
  const input = page.getByRole('textbox', { name: 'Repository path' })
  const status = page.getByRole('status')
  const shortcuts = page.getByRole('region', { name: 'Recently active repositories' }).getByRole('button')
  const current = page.getByRole('button', { name: /Use current folder/ })
  const calls = () => page.evaluate(() => window.calls)
  const opened = () => page.evaluate(() => window.opened)
  await current.waitFor()
  await input.and(page.locator(':focus')).waitFor()
  assert.deepEqual(await shortcuts.locator('small').allTextContents(), [newer, older])
  assert.deepEqual(await calls(), [])
  for (const width of [320, 390, 1366]) {
    await page.setViewportSize({ width, height: 760 })
    assert.ok(await page.locator('.modal').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  }
  await shortcuts.first().press('Enter')
  await button('Opening…').waitFor()
  assert.equal(await shortcuts.last().isDisabled(), true)
  assert.deepEqual(await calls(), [{ type: 'open', cwd: newer, expectedProject: 'newer' }])
  await page.evaluate(() => window.respond('older'))
  await status.filter({ hasText: /another repository/ }).waitFor()
  assert.deepEqual(await opened(), [])
  await shortcuts.last().click()
  await page.evaluate(() => window.respond('older'))
  await page.waitForFunction(() => window.opened.length === 1)
  assert.deepEqual(await opened(), ['older'])
  assert.deepEqual((await calls()).at(-1), { type: 'open', cwd: older, expectedProject: 'older' })
  await current.click()
  assert.equal(await input.inputValue(), '/fixture/current location')
  await input.and(page.locator(':focus')).waitFor()
  for (const invalid of [
    'file://host/private',
    'file:////remote/path',
    'https://example.org',
    'file:///a?b',
    'file:///a#b',
    'file:///bad%',
    'file:///a%00b',
    'file:///a%2fb',
    'file:///a%5Cb',
    '"/a" "/b"',
    "'unclosed",
    'git clone anything',
  ]) {
    await input.fill(invalid)
    await input.press('Enter')
    assert.equal(await input.getAttribute('aria-invalid'), 'true', invalid)
  }
  await input.evaluate((el) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', '/one\n/two')
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
  })
  await status.filter({ hasText: /one local folder/ }).waitFor()
  assert.ok(await button('Open repository').isDisabled())
  assert.equal((await calls()).length, 2)
  for (const [value, expected] of [
    ['~/Garden', '~/Garden'],
    ['"/fixture/Space Here"', '/fixture/Space Here'],
    ["'./literal%20#folder'", './literal%20#folder'],
    ['file:/fixture/%2520', '/fixture/%20'],
    ['file:///fixture/green%20tea', '/fixture/green tea'],
    ['file://localhost/fixture/O%27Brien', "/fixture/O'Brien"],
  ]) {
    await input.fill(value)
    if (expected !== value) assert.equal(await status.locator('bdi').textContent(), expected)
    await input.press('Enter')
    await button('Opening…').waitFor()
    assert.deepEqual((await calls()).at(-1), { type: 'open', cwd: expected })
    await page.evaluate(() => window.respond(null))
    await status.filter({ hasText: /Cannot find this folder/ }).waitFor()
    assert.equal(await input.inputValue(), value)
    await input.and(page.locator(':focus')).waitFor()
  }
  await input.press('Enter')
  await button('Dismiss').click()
  await input.waitFor({ state: 'detached' })
  await page.evaluate(async () => {
    window.respond('stale')
    await new Promise(requestAnimationFrame)
  })
  assert.deepEqual(await opened(), ['older'])
  assert.deepEqual(errors, [])
})
