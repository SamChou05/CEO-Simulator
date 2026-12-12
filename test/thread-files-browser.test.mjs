import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { checkoutChanged } from '../server/files/scope.mjs'
import { filesAction } from '../server/files/index.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const file = 'session.ts'
const source = 'return cache.read()'
const text = ['function load() {', source, '}'].join('\n')
const evidence = 'Source excerpt from ' + file + '#L2\n~~~\n' + source + '\n~~~'
const goal = 'Check session handling\nKeep the current API.'

async function workspace(t, cwd, { branch = 'topic', beforeRead } = {}) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for thread file drafts')
  }
  t.after(() => browser.close())

  const { outputFiles } = await build({
    absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
    entryPoints: ['src/main.tsx'],
    loader: { '.woff2': 'empty' },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  const worker = {
    id: 'morgan',
    name: 'Morgan',
    role: 'QA',
    skin: 1,
    chat: [],
    ...(!cwd && { cwd: '/fixture/linked', branch: 'topic' }),
    run: { key: 'run', turn: 'turn', task: 'current' },
  }
  const project = {
    id: 'atlas',
    name: 'Atlas',
    cwd: cwd || '/fixture/project',
    branch: 'main',
    workers: [{ id: 'shared', name: 'June', role: 'Engineer', skin: 2, chat: [] }, worker],
    tasks: [{ id: 'current', worker: worker.id, title: 'Build API', status: 'working', deps: [], at: 1 }],
    events: [],
    issues: [],
    notes: [],
    messages: [],
    brief: {},
  }
  const state = { projects: [project], online: true, signedIn: true }
  const context = await browser.newContext({ offline: true, serviceWorkers: 'block' })
  context.setDefaultTimeout(5000)
  const errors = []
  const reads = []
  const writes = []
  let checkoutId = 'a'.repeat(43)
  let acknowledge
  const receipt = new Promise((resolve) => {
    acknowledge = resolve
  })
  t.after(() => {
    acknowledge()
    assert.deepEqual(errors, [])
  })
  await context.route('**/*', async (route) => {
    const request = route.request()
    const { pathname: path, origin } = new URL(request.url())
    if (origin !== 'https://relay.invalid') {
      errors.push(request.url())
      return route.abort()
    }
    if (path === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>',
      })
    if (path === '/relay.svg') return route.fulfill({ status: 204 })
    if (path === '/api/state') return route.fulfill({ json: state })
    const a = path === '/api/action' && request.postDataJSON()
    const ok = (result) => route.fulfill({ json: { result } })
    if (cwd && a.project === project.id && a.worker === '' && ['listFiles', 'readFile'].includes(a.type)) {
      reads.push(a)
      return ok(await filesAction(project, a))
    }
    if (a.project === project.id && a.worker === worker.id) {
      if (a.type === 'listFiles') {
        reads.push(a)
        return ok({
          branch,
          checkoutId,
          files: [{ path: file, untracked: false }],
          total: 1,
          truncated: false,
        })
      }
      if (a.type === 'readFile' && a.path === file && a.checkoutId) {
        reads.push(a)
        if (a.checkoutId !== checkoutId)
          return route.fulfill({ status: 409, json: { error: checkoutChanged } })
        await beforeRead?.()
        return ok({ path: file, text, size: text.length, binary: false, truncated: false })
      }
      if (a.type === 'task') {
        writes.push(a)
        await receipt
        return ok('created')
      }
    }
    errors.push(a || request.url())
    return route.abort()
  })
  async function tab() {
    const page = await context.newPage()
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto('https://relay.invalid/')
    await page.evaluate((snapshot) => {
      localStorage.setItem('relay:view', 'list')
      window.EventSource = class {
        set onmessage(send) {
          window.publish = (data) => send({ data: JSON.stringify(data) })
          window.publish(snapshot)
        }
        close() {}
      }
    }, state)
    await page.addStyleTag({ content: output('.css') })
    await page.addScriptTag({ content: output('.js') })
    await page.locator('header h1').waitFor()
    const message = page.getByLabel('Message Morgan', { exact: true })
    async function openThread() {
      await page.keyboard.press('Control+k')
      await page.getByRole('button', { name: 'Agents', exact: true }).click()
      await page.getByRole('option', { name: /Morgan/ }).click()
      await message.waitFor()
    }
    await openThread()
    return {
      page,
      message,
      openThread,
      publish: () => page.evaluate((snapshot) => window.publish(snapshot), state),
    }
  }
  return {
    tab,
    worker,
    reads,
    writes,
    acknowledge,
    rotate: (id) => {
      checkoutId = id.repeat(43)
    },
  }
}

test(
  'a thread draft becomes a reviewed file task without sending chat or erasing a newer draft',
  { timeout: 30_000 },
  async (t) => {
    const fixture = await workspace(t)
    if (!fixture) return
    const { tab, worker, reads, writes, acknowledge, rotate } = fixture
    const { page, message, openThread, publish } = await tab()
    const dialog = page.getByRole('dialog')
    const button = (name) => dialog.getByRole('button', { name, exact: true })
    const click = (name) => button(name).click()
    const field = (name) => dialog.locator('[name=' + name + ']')
    const clickAction = async (name, clickCount = 1) => {
      const action = button(name)
      await action.waitFor()
      assert.ok(
        await action.evaluate((el) => {
          const box = el.getBoundingClientRect()
          const bar = el.closest('.rd-composer, .files-footer, .rd-foot')
          return box.left >= 0 && box.right <= innerWidth && bar.scrollWidth <= bar.clientWidth + 1
        }),
        name + ' controls are clipped',
      )
      await action.click({ clickCount })
    }
    const files = async () => {
      await clickAction('Task with files')
      await button(file).waitFor()
      assert.equal(await dialog.locator('select[aria-label="Checkout"]:enabled').count(), 0)
    }
    const review = async () => {
      await click(file)
      await click('Line 2')
      await clickAction('Review excerpt')
      const preview = page.getByRole('region', { name: 'Selected excerpts' })
      assert.equal(await preview.getByLabel('Copied goal').textContent(), goal)
      assert.equal(await preview.getByLabel('Task context preview').textContent(), evidence)
      await preview.getByText('Untrusted file reference', { exact: true }).waitFor()
      await clickAction('New task from excerpts')
      assert.equal(await field('title').inputValue(), goal)
      assert.equal(await field('context').inputValue(), '')
      assert.equal(await dialog.getByLabel('Assign to').inputValue(), worker.id)
      assert.equal(await field('evidence').inputValue(), evidence)
      assert.equal(await field('files').inputValue(), file)
      assert.equal(await field('confirmScope').isChecked(), false)
      assert.equal(await button('Assign task').isDisabled(), true)
    }

    // The active turn must never receive the draft as a steering message.
    await message.fill(goal)
    const draft = () => page.evaluate(() => localStorage.getItem('relay:draft:atlas:morgan'))
    const original = await draft()
    await files()
    await review()
    await field('title').fill('Edited assignment')
    await page.keyboard.press('Escape')
    await click('New task from excerpts')
    assert.equal(await field('title').inputValue(), 'Edited assignment')
    await click('Back')
    await click('Back')
    assert.equal(await message.inputValue(), goal)
    await files()
    await review()
    await click('Cancel')
    await dialog.waitFor({ state: 'hidden' })
    await openThread()
    assert.equal(await message.inputValue(), goal)
    assert.deepEqual(writes, [])
    assert.equal(await draft(), original)

    // Viewport resize can finish while the thread is still laid out in
    // Relay’s 42vw desktop dock. Wait for the mobile dialog before measuring.
    await dialog.and(page.locator('[aria-modal="false"]')).waitFor()
    await page.setViewportSize({ width: 390, height: 844 })
    await dialog.and(page.locator('[aria-modal="true"]')).waitFor()
    await files()
    rotate('b')
    await click(file)
    await dialog
      .getByText(/Refresh the file list/)
      .first()
      .waitFor()
    await click('Refresh file list')
    await dialog.getByText(/This thread’s checkout changed/).waitFor()
    assert.equal(await button(file).count(), 0)
    await click('Close project files')
    await files()
    const before = reads.length
    worker.cwd = '/fixture/replacement'
    rotate('c')
    await publish()
    await dialog.getByText(/This thread’s checkout changed/).waitFor()
    // Returning to the same path must not bind the old panel to a replacement checkout.
    worker.cwd = '/fixture/linked'
    await publish()
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    )
    assert.equal(await dialog.getByText(/This thread’s checkout changed/).count(), 1)
    await click('Close project files')
    assert.equal(reads.length, before)
    assert.equal(await message.inputValue(), goal)

    await page.setViewportSize({ width: 320, height: 740 })
    await files()
    await click('Close project files')
    await page.setViewportSize({ width: 390, height: 844 })

    // The second tab edits the same composer while the first reviews the original.
    const peer = await tab()
    const newer = 'Check the deployment next.'
    await files()
    await peer.message.fill(newer)
    const updated = await draft()
    assert.notEqual(updated, original)
    await page.waitForFunction(
      (value) => document.querySelector('[aria-label="Message Morgan"]')?.value === value,
      newer,
    )
    await review()
    await field('context').fill('Keep the interface stable.')
    await field('confirmScope').check()
    assert.deepEqual(writes, [])
    const saving = page.waitForRequest(
      (r) => r.url().endsWith('/api/action') && r.postDataJSON().type === 'task',
    )
    await clickAction('Assign task', 2)
    await saving
    assert.ok(await button('Assign task').isDisabled())
    acknowledge()
    await dialog.waitFor({ state: 'hidden' })
    await openThread()
    assert.equal(await message.inputValue(), newer)
    assert.equal(await peer.message.inputValue(), newer)
    assert.equal(await draft(), updated)
    assert.equal(writes.length, 1)
    const [task] = writes
    assert.equal(task.title, goal)
    assert.equal(task.worker, worker.id)
    assert.ok(!('expectedTurnId' in task) && !('next' in task))
    assert.notEqual(task.key, JSON.parse(original.slice(original.indexOf('{'))).key)
    assert.equal(task.context, 'Keep the interface stable.')
    assert.equal(task.files, file)
    assert.deepEqual(task.evidence, { kind: 'files', text: evidence, edited: false })
    assert.ok(!('fileEvidence' in task) && !('threadTask' in task) && !('reviewDraft' in task))
    const persisted = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))
    assert.ok(!persisted.includes(source) && !persisted.includes('Check session handling'))
  },
)

test('shared checkout keeps the second agent, full queue draft and separately verified excerpts', async (t) => {
  const cwd = temporaryRepository(t)
  writeFileSync(join(cwd, file), text)
  writeFileSync(join(cwd, 'client.ts'), 'first\nsecond\nthird\n')
  const fixture = await workspace(t, cwd)
  if (!fixture) return
  const { tab, worker, reads, writes } = fixture
  const { page, message } = await tab()
  const dialog = page.getByRole('dialog')
  const button = (name) => dialog.getByRole('button', { name, exact: true })
  const click = (name) => button(name).click()
  const draft = () => page.evaluate(() => localStorage.getItem('relay:draft:atlas:morgan'))

  await message.fill('/task')
  await button('Open command').waitFor()
  assert.equal(await button('Task with files').count(), 0)
  const instructions = '  Keep these spaces\n\nRead both files.  '
  await message.fill(instructions)
  await click('Queue next')
  const original = await draft()
  await button('Task with files').press('Space')
  await click(file)
  await click('Line 2')
  await click('Add excerpt')
  await button('Review excerpts').waitFor()
  await click('client.ts')
  await click('Line 2')
  await page.keyboard.press('Shift+ArrowDown')
  await click('Add excerpt')
  await dialog.getByText('2 / 6 excerpts · 2 files').waitFor()
  await click('Review excerpts')
  const combined = evidence + '\n\nSource excerpt from client.ts#L2-L3\n~~~\nsecond\nthird\n~~~'
  assert.equal(await dialog.getByLabel('Task context preview').textContent(), combined)
  assert.equal(await dialog.getByLabel('Copied goal').textContent(), instructions)
  await click('New task from excerpts')
  assert.equal(await dialog.getByLabel('Assign to').inputValue(), worker.id)
  assert.equal(await dialog.locator('[name=title]').inputValue(), instructions)
  assert.equal(await dialog.locator('[name=evidence]').inputValue(), combined)
  assert.equal(await dialog.locator('[name=files]').inputValue(), file + ', client.ts')
  await click('Back')
  writeFileSync(join(cwd, 'client.ts'), 'different version\n')
  await click('New task from excerpts')
  await dialog.getByText('Changed or unavailable').waitFor()
  assert.ok(await button('New task from excerpts').isDisabled())
  assert.ok(reads.length > 1 && reads.every((a) => a.worker === ''))
  await click('Close project files')
  assert.equal(await draft(), original)
  assert.equal(await button('Queue next').getAttribute('aria-pressed'), 'true')

  // A retry can appear before the other tab's storage event reaches this one.
  await page.evaluate(() => {
    const key = 'relay:draft:atlas:morgan'
    const raw = localStorage.getItem(key)
    const split = raw.indexOf('{')
    const saved = JSON.parse(raw.slice(split))
    localStorage.setItem(key, raw.slice(0, split) + JSON.stringify({ ...saved, submitted: true }))
    document.querySelector('[aria-label="Task with files"]').click()
    window.dispatchEvent(new StorageEvent('storage', { key }))
  })
  await dialog.getByText(/Delivery unconfirmed/).waitFor()
  assert.equal(await button('Task with files').count(), 0)
  assert.deepEqual(writes, [])
})

test('the initial listing must be from the thread branch', async (t) => {
  const fixture = await workspace(t, undefined, { branch: 'replacement' })
  if (!fixture) return
  const { page, message } = await fixture.tab()
  await message.fill(goal)
  const button = (name) => page.getByRole('dialog').getByRole('button', { name, exact: true })
  await button('Task with files').click()
  await page.getByText(/This thread’s checkout changed/).waitFor()
  assert.equal(await button(file).count(), 0)
  assert.deepEqual(
    fixture.reads.map((a) => a.type),
    ['listFiles'],
  )
  await button('Back to thread').click()
  assert.equal(await message.inputValue(), goal)
})

test('a late successful source check cannot submit across a same-path branch change', async (t) => {
  const release = Promise.withResolvers()
  let delay = false
  const fixture = await workspace(t, undefined, {
    beforeRead: () => (delay ? release.promise : undefined),
  })
  if (!fixture) return
  const { worker, writes } = fixture
  const { page, message, publish } = await fixture.tab()
  const dialog = page.getByRole('dialog')
  const click = (name) => dialog.getByRole('button', { name, exact: true }).click()
  await message.fill(goal)
  await click('Task with files')
  await click(file)
  await click('Line 2')
  await click('Review excerpt')
  await click('New task from excerpts')
  await dialog.locator('[name=confirmScope]').check()
  const read = page.waitForRequest(
    (r) => r.url().endsWith('/api/action') && r.postDataJSON().type === 'readFile',
  )
  delay = true
  try {
    await click('Assign task')
    await read
    worker.branch = 'replacement'
    await publish()
    await page
      .locator('.files-notice')
      .filter({ hasText: /checkout changed/ })
      .waitFor({ state: 'attached' })
  } finally {
    release.resolve()
  }
  await dialog.getByText(/original project or checkout no longer matches/).waitFor()
  assert.equal(await dialog.locator('[name=evidence]').inputValue(), evidence)
  assert.equal(await dialog.getByRole('button', { name: 'Keep current reference' }).count(), 0)
  assert.deepEqual(writes, [])
  await click('Back')
  await click('Close project files')
  assert.equal(await message.inputValue(), goal)
})
