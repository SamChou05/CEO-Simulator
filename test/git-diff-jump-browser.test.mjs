import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

const worker = {
  id: 'ari',
  name: 'Ari',
  role: 'Engineer',
  skin: 1,
  chat: [],
  cwd: '/fixture/garden-ari',
  branch: 'fix/keyboard',
}
const project = {
  id: 'garden',
  name: 'Garden',
  cwd: '/fixture/garden',
  branch: 'main',
  workers: [worker],
  tasks: [],
  events: [],
  messages: [],
  notes: [],
  issues: [],
  brief: {},
}
const sharedProject = {
  ...project,
  workers: [
    { id: 'bob', name: 'Bob', role: 'Reviewer', skin: 2, chat: [] },
    { ...worker, cwd: undefined, branch: undefined },
  ],
}
const file = 'src/dialog.ts'
const checkoutId = 'q'.repeat(43)
const revision = 'a'.repeat(40)
const rows = Array.from({ length: 80 }, (_, i) => (i === 41 ? 'restoreFocus()' : '// Context ' + (i + 1)))
const text = rows.join('\n') + '\n'
const diff =
  [
    'diff --git a/' + file + ' b/' + file,
    '--- a/' + file,
    '+++ b/' + file,
    '@@ -1,80 +1,80 @@',
    ...rows.map((row, i) => (i === 41 ? '-loseFocus()\n+' : ' ') + row),
  ].join('\n') + '\n'

function response(action, preview, shared) {
  if (action.project !== project.id) return
  if (!shared && action.type === 'changes' && action.worker === '')
    return { cwd: project.cwd, branch: project.branch, revision, files: [] }
  if (action.worker !== (shared ? '' : worker.id)) return
  const { branch, cwd } = shared ? project : worker
  if (action.type === 'changes')
    return {
      branch,
      cwd,
      revision,
      files: [{ path: file, status: 'modified', additions: 1, deletions: 1, staged: false, unstaged: true }],
    }
  if (action.type === 'diff' && action.path === file) return { diff, binary: false, truncated: false }
  if (action.type === 'listFiles' && [file, ''].includes(action.query))
    return { checkoutId, branch, files: [{ path: file, untracked: false }], total: 1, truncated: false }
  if (action.type === 'readFile' && action.path === file)
    return { path: file, text: preview, size: preview.length, truncated: false, binary: false }
}

async function workspace(t, browser, output, width, { preview = text, intercept, shared = false } = {}) {
  const page = await browser.newPage({
    offline: true,
    viewport: { width, height: 844 },
    hasTouch: width === 390,
  })
  page.setDefaultTimeout(5000)
  const errors = []
  const calls = []
  t.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })
  page.on('pageerror', (error) => errors.push(error.message))
  const origin = 'https://relay.invalid/'
  await page.route('**/*', async (route) => {
    const request = route.request()
    const url = request.url()
    if (url === origin)
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>',
      })
    if (url === origin + 'relay.svg') return route.fulfill({ status: 204 })
    if (url === origin + 'api/action') {
      const action = request.postDataJSON()
      calls.push(action)
      const result = response(action, preview, shared)
      if (result) {
        await intercept?.(action, result)
        return route.fulfill({ json: { result } })
      }
      errors.push(action)
    } else errors.push(url)
    return route.abort()
  })
  await page.goto(origin)
  const state = shared ? sharedProject : project
  await page.evaluate((project) => {
    localStorage.setItem('relay:view', 'list')
    window.EventSource = class {
      set onmessage(send) {
        send({ data: JSON.stringify({ projects: [project], online: true, signedIn: true }) })
      }
      close() {}
    }
  }, state)
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  await page.locator('header h1').waitFor()
  if (shared) {
    await page.keyboard.press('Control+k')
    await page.getByRole('button', { name: 'Agents', exact: true }).click()
    await page.getByRole('option', { name: /Ari/ }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Git changes', exact: true }).click()
  } else await page.keyboard.press('Control+Shift+d')
  const git = page.getByRole('dialog', { name: 'Git changes' })
  if (!shared) {
    await git.getByText('No changes', { exact: true }).waitFor()
    await git.getByLabel('Checkout', { exact: true }).selectOption(worker.id)
  }
  return { page, git, calls }
}

test('working-tree line jumps keep the original Changes review mounted', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for Git diff navigation')
  }
  t.after(() => browser.close())
  const output = await workspaceBundle()
  for (const width of [1366, 390])
    await t.test(width + 'px · Back restores focus, scroll and an unsaved comment', async (t) => {
      const { page, git, calls } = await workspace(t, browser, output, width)
      const button = (name) => git.getByRole('button', { name, exact: true })
      const patch = git.getByLabel('Diff for ' + file)
      const open = button('Open line 42 in Files')
      await open.and(page.locator(':enabled')).waitFor()
      await button('Open in Files').waitFor()
      const removed = patch.locator('.git-remove')
      assert.equal(await removed.getByRole('button', { name: /in Files/i }).count(), 0)
      await removed.getByRole('button', { name: 'Comment on removed line 42' }).waitFor()

      const wrap = button('Wrap lines')
      await wrap.click()
      const wrapped = await wrap.getAttribute('aria-pressed')
      await button('Comment on line 42').click()
      const editor = git.getByLabel('Review comment')
      const comment = 'Keep focus inside the dialog.\nStill drafting.'
      await editor.fill(comment)
      await open.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'nearest' }))
      const scroll = () => patch.evaluate((el) => el.scrollTop)
      const before = await scroll()
      assert.ok(before > 0)
      assert.ok(!calls.some((a) => a.type === 'readFile'))

      const start = calls.length
      if (width === 390) await open.tap()
      else await open.press('Enter')
      const files = page.getByRole('dialog', { name: 'Project files' })
      const target = files.getByRole('button', { name: 'Line 42', exact: true, pressed: true })
      await target.and(page.locator(':focus')).waitFor()
      assert.equal(await files.getByLabel('Checkout', { exact: true }).inputValue(), worker.id)
      assert.equal(await files.getByLabel('Start line').inputValue(), '42')
      assert.equal(await files.getByLabel('End line').inputValue(), '42')
      await files.getByText('restoreFocus()', { exact: true }).waitFor()

      const fresh = calls.slice(start)
      for (const type of ['changes', 'diff', 'readFile'])
        assert.ok(
          fresh.some((a) => a.type === type),
          'Expected fresh ' + type,
        )
      assert.ok(calls.some((a) => a.type === 'listFiles' && a.query === file))
      assert.ok(fresh.some((a) => a.type === 'listFiles' && a.query === ''))
      for (const a of fresh) {
        assert.equal(a.worker, worker.id)
        if (a.type === 'readFile' || (a.type === 'listFiles' && a.query === ''))
          assert.equal(a.checkoutId, checkoutId)
      }

      const count = calls.length
      const back = files.getByRole('button', { name: 'Back', exact: true })
      if (width === 390) await back.tap()
      else await back.press('Enter')
      await open.and(page.locator(':focus')).waitFor()
      assert.equal(await editor.inputValue(), comment)
      assert.equal(await git.getByLabel('Checkout', { exact: true }).inputValue(), worker.id)
      assert.equal(await git.getByLabel('Comparison base').inputValue(), '')
      assert.equal(await wrap.getAttribute('aria-pressed'), wrapped)
      assert.equal(await scroll(), before)
      assert.ok(
        calls.slice(count).every((a) => a.type === 'listFiles'),
        'Back must reuse the original diff',
      )
      assert.doesNotMatch(JSON.stringify(calls), /Still drafting/)
      if (width === 390) {
        const toolbar = button('Open in Files')
        assert.ok(
          await toolbar.evaluate((el) => {
            const bar = el.closest('.git-tools')
            return bar.scrollWidth <= bar.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth
          }),
        )
        await toolbar.tap()
        const source = files.getByRole('region', { name: 'Source code' })
        await source.waitFor()
        assert.equal(await source.getByRole('button', { pressed: true }).count(), 0)
        await back.tap()
        assert.equal(await editor.inputValue(), comment)
      }
    })

  await t.test('a shared checkout keeps the agent whose review opened Files', async (t) => {
    const { page, git, calls } = await workspace(t, browser, output, 390, { shared: true })
    await git.getByRole('button', { name: 'Open line 42 in Files' }).press('Enter')
    const files = page.getByRole('dialog', { name: 'Project files' })
    await files.getByRole('button', { name: 'Line 42', exact: true, pressed: true }).waitFor()
    await files.getByRole('button', { name: 'New task', exact: true }).click()
    const task = page.getByRole('dialog')
    assert.equal(await task.getByLabel('Assign to').inputValue(), worker.id)
    assert.equal(await task.locator('[name=files]').inputValue(), file)
    assert.match(
      await task.locator('[name=evidence]').inputValue(),
      /src\/dialog\.ts#L42\n~~~\nrestoreFocus\(\)/,
    )
    assert.ok(calls.every((action) => action.worker === ''))
  })

  await t.test('a newer HEAD requires refreshing without losing the draft', async (t) => {
    let lists = 0
    const { git, calls } = await workspace(t, browser, output, 1280, {
      intercept(action, result) {
        if (action.worker === worker.id && action.type === 'changes' && lists++)
          result.revision = 'b'.repeat(40)
      },
    })
    await git.getByRole('button', { name: 'Comment on line 42', exact: true }).click()
    const editor = git.getByLabel('Review comment')
    await editor.fill('Review this again')
    await git.getByRole('button', { name: 'Open in Files', exact: true }).click()
    await git
      .getByRole('alert')
      .filter({ hasText: /Refresh Changes/ })
      .waitFor()
    assert.equal(await editor.inputValue(), 'Review this again')
    assert.ok(!calls.some((action) => action.type === 'readFile'))
  })

  await t.test('a second line supersedes a slow first lookup', async (t) => {
    const hold = Promise.withResolvers()
    let first = true
    const { page, git, calls } = await workspace(t, browser, output, 1280, {
      intercept(action) {
        if (first && action.type === 'listFiles') {
          first = false
          return hold.promise
        }
      },
    })
    const initial = page.waitForRequest(
      (r) => r.url().endsWith('/api/action') && r.postDataJSON().type === 'listFiles',
    )
    try {
      await git.getByRole('button', { name: 'Open line 42 in Files' }).click()
      await initial
      await git.getByRole('button', { name: 'Open line 43 in Files' }).click()
      await page.getByRole('button', { name: 'Line 43', exact: true, pressed: true }).waitFor()
    } finally {
      hold.resolve()
    }
    const request = await initial
    const response = await request.response()
    await response.finished()
    assert.equal(calls.filter((request) => request.type === 'readFile').length, 1)
    assert.equal(await page.getByLabel('Start line').inputValue(), '43')
  })

  await t.test('a delayed lookup cannot follow a checkout switch', async (t) => {
    const hold = Promise.withResolvers()
    const { page, git, calls } = await workspace(t, browser, output, 1280, {
      intercept(action) {
        if (action.type === 'listFiles') return hold.promise
      },
    })
    const received = page.waitForResponse(
      (r) => r.url().endsWith('/api/action') && r.request().postDataJSON().type === 'listFiles',
    )
    try {
      const open = git.getByRole('button', { name: 'Open in Files', exact: true })
      await open.click()
      await open.and(page.locator('[aria-busy=true]')).waitFor()
      await git.getByLabel('Checkout', { exact: true }).selectOption('')
      await git.getByText('No changes', { exact: true }).waitFor()
    } finally {
      hold.resolve()
    }
    await (await received).finished()
    await page.evaluate(() => new Promise(requestAnimationFrame))
    assert.equal(await git.getByLabel('Checkout', { exact: true }).inputValue(), '')
    assert.equal(calls.filter((a) => a.type === 'changes' && a.worker === worker.id).length, 1)
    assert.ok(!calls.some((a) => a.type === 'readFile'))
  })

  await t.test('a line changed after lookup cannot be selected or attached', async (t) => {
    // The metadata and refreshed diff still match. Only the final source read has changed.
    const changed = text.replace('restoreFocus()', 'dismissFocus()')
    const { page, git, calls } = await workspace(t, browser, output, 1280, { preview: changed })
    await git.getByRole('button', { name: 'Comment on line 42', exact: true }).click()
    const editor = git.getByLabel('Review comment')
    const comment = 'Check this line before submitting.'
    await editor.fill(comment)
    await git.getByRole('button', { name: 'Open line 42 in Files' }).click()

    const files = page.getByRole('dialog', { name: 'Project files' })
    await files
      .getByRole('status')
      .filter({ hasText: /line changed/i })
      .waitFor()
    const read = calls.findIndex((a) => a.type === 'readFile')
    assert.ok(read > 0 && calls.slice(0, read).some((a) => a.type === 'listFiles' && a.query === file))
    assert.equal(calls[read].checkoutId, checkoutId)
    assert.equal(await files.getByRole('button', { name: /^Line \d+$/, pressed: true }).count(), 0)
    assert.equal(await files.getByRole('button', { name: 'Add excerpt', disabled: false }).count(), 0)
    await files.getByRole('button', { name: 'Back to Changes' }).click()
    assert.equal(await editor.inputValue(), comment)
  })
})
