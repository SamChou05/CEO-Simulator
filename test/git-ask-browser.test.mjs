import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

const path = 'src/dialog.ts'
const revision = 'a'.repeat(40)
const checkoutId = 'q'.repeat(43)
const diff = [
  'diff --git a/' + path + ' b/' + path,
  '--- a/' + path,
  '+++ b/' + path,
  '@@ -1,4 +1,4 @@ function closeDialog()',
  ' function closeDialog() {',
  '-  closeAll()',
  '+  restoreFocus()',
  '   cancelPending()',
  ' }',
  '@@ -8 +8 @@',
  '-oldCall()',
  '+newCall()',
  '',
].join('\n')
const source = 'function closeDialog() {\n  restoreFocus()\n  cancelPending()\n}\n\n\n\nnewCall()\n'

async function fixture(t, browser, bundle, width) {
  const page = await browser.newPage({
    offline: true,
    viewport: { width, height: 820 },
    hasTouch: width < 500,
  })
  page.setDefaultTimeout(5500)
  const calls = []
  const errors = []
  const project = {
    id: 'garden',
    name: 'Garden',
    cwd: '/fixture/garden',
    branch: 'main',
    tasks: [],
    messages: [],
    events: [],
    notes: [],
    issues: [],
    brief: {},
    workers: ['Ari', 'Bo', 'Kai'].map((name, i) => ({
      id: name,
      name,
      role: 'Engineer',
      skin: i,
      chat: [],
      ...(i === 2 && { cwd: '/fixture/isolated', branch: 'fix/keyboard' }),
    })),
  }
  const live = { checkoutId, diff, source, revision }
  const snapshot = { projects: [project], online: true, signedIn: true }
  const origin = 'https://relay.invalid/'
  page.on('pageerror', (e) => errors.push(e.message))
  t.after(async () => {
    live.hold?.resolve()
    await page.close()
    assert.deepEqual(errors, [])
  })
  await page.route('**/*', async (route) => {
    const url = route.request().url()
    if (url === origin)
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>',
      })
    if (url === origin + 'relay.svg') return route.fulfill({ status: 204 })
    if (url === origin + 'api/state') return route.fulfill({ json: snapshot })
    if (url !== origin + 'api/action') {
      errors.push(url)
      return route.abort()
    }
    const action = route.request().postDataJSON()
    calls.push(action)
    const { type, worker } = action
    const file = { path, status: 'modified', staged: false, unstaged: true, additions: 2, deletions: 2 }
    const reply = (result) => route.fulfill({ json: { result } })
    if (type === 'task') return reply('ticket')
    if (worker !== '' || action.project !== 'garden') {
      errors.push(action)
      return route.abort()
    }
    if (type === 'changes')
      return reply({ cwd: project.cwd, branch: project.branch, revision: live.revision, files: [file] })
    if (type === 'diff' && action.path === path)
      return reply({ diff: live.diff, truncated: live.truncated, binary: false })
    if (type === 'listFiles' && action.query === path) {
      await live.hold?.promise
      return reply({ branch: project.branch, files: [file], truncated: false, checkoutId: live.checkoutId })
    }
    if (type === 'readFile' && action.path === path) {
      if (action.checkoutId !== live.checkoutId)
        return route.fulfill({ status: 409, json: { error: 'Checkout changed.' } })
      return reply({ path, text: live.source, size: live.source.length, truncated: false, binary: false })
    }
    errors.push(action)
    return route.abort()
  })
  await page.goto(origin)
  await page.evaluate((data) => {
    window.EventSource = class {
      set onmessage(send) {
        send({ data: JSON.stringify(data) })
      }
      close() {}
    }
  }, snapshot)
  await page.addStyleTag({ content: bundle('.css') })
  await page.addScriptTag({ content: bundle('.js') })
  await page.locator('header h1').waitFor()
  await page.keyboard.press('Control+Shift+d')
  const git = page.getByRole('dialog', { name: 'Git changes' })
  const ask = git.getByRole('button', { name: 'Ask agent' }).first()
  await ask.waitFor()
  const options = git.getByRole('group', { name: 'Ask about change' })
  const task = page.getByRole('dialog', { name: 'New task' })
  const field = (name) => task.locator('[name=' + name + ']')
  const click = (name, scope = git) => scope.getByRole('button', { name, exact: true }).click()
  const assign = () => click('Assign task', task)
  const assigned = () => calls.filter((x) => x.type === 'task')
  const select = async (other = false) =>
    git.locator('.git-lines').evaluate((list, other) => {
      const start = list.querySelector('.git-remove .git-text').firstChild
      const end = list.querySelectorAll('.git-add .git-text')[other ? 1 : 0].firstChild
      window.getSelection().setBaseAndExtent(end, 4, start, 2)
    }, other)
  return { page, git, ask, options, task, field, click, assign, assigned, select, live, calls }
}

test('Ask agent creates an editable, checkout-bound diff task only after explicit review', async (t) => {
  const browser = await chromium.launch().catch((error) => {
    if (!error.message.includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium to check Git questions')
  })
  if (!browser) return
  t.after(() => browser.close())
  const bundle = await workspaceBundle({ production: true, fonts: true })
  await t.test(
    'a reversed selection includes both sides and excludes nearby lines and unsent comments',
    async (t) => {
      const { page, git, ask, options, task, field, click, assign, assigned, select, calls } = await fixture(
        t,
        browser,
        bundle,
        1366,
      )
      await click('Comment on removed line 2')
      await git.getByLabel('Review comment').fill('Private note')
      await select(true)
      await ask.click()
      await options.getByRole('alert').waitFor()
      await click('Cancel question')
      await select()
      await ask.click()
      await options.getByText(/2 lines/).waitFor()
      await click('Explain', options)
      const evidence = await field('evidence').inputValue()
      assert.match(evidence, /-2  "  closeAll\(\)"/)
      assert.match(evidence, /\+2  "  restoreFocus\(\)"/)
      assert.match(evidence, /Checkout "\/fixture\/garden"/)
      assert.ok(evidence.includes(revision))
      assert.doesNotMatch(evidence, /Private note|cancelPending|function closeDialog|oldCall|newCall/)
      assert.equal(await field('title').inputValue(), 'Explain this Git change')
      assert.equal(await field('context').inputValue(), '')
      const who = task.getByLabel('Assign to')
      assert.equal(await who.locator('option').count(), 2)
      await who.selectOption('Bo')
      await field('title').fill('Explain focus restoration')
      assert.ok(await task.getByRole('button', { name: 'Assign task' }).isDisabled())
      await click('Back', task)
      assert.equal(await git.getByLabel('Review comment').inputValue(), 'Private note')
      await click('Explain', options)
      assert.equal(await field('title').inputValue(), 'Explain focus restoration')
      assert.equal(await who.inputValue(), 'Bo')
      assert.equal(assigned().length, 0)
      await field('confirmScope').check()
      await assign()
      await task.waitFor({ state: 'hidden' })
      assert.equal(assigned().length, 1)
      const [sent] = assigned()
      assert.equal(sent.worker, 'Bo')
      assert.deepEqual(sent.evidence, { kind: 'review', text: evidence, edited: false })
      assert.equal(sent.files, path)
      assert.doesNotMatch(JSON.stringify(sent), /Private note|checkoutId|verifyDiff/)
      assert.ok(calls.filter((x) => x.type === 'readFile').every((x) => x.checkoutId === checkoutId))
    },
  )
  await t.test('keyboard, touch and mobile layout support the whole change', async (t) => {
    const { page, ask, options, task, field, assigned } = await fixture(t, browser, bundle, 320)
    await ask.press('Enter')
    await options.getByRole('button', { name: 'Review' }).and(page.locator(':focus')).waitFor()
    await page.keyboard.press('Escape')
    await ask.and(page.locator(':focus')).waitFor()
    await ask.tap()
    await options.getByText(/5 lines/).waitFor()
    assert.ok(
      await options.evaluate(
        (el) => el.getBoundingClientRect().right <= innerWidth && el.scrollWidth <= el.clientWidth + 1,
      ),
    )
    await options.getByRole('button', { name: 'Review' }).tap()
    assert.equal(await field('title').inputValue(), 'Review this Git change')
    const text = await field('evidence').inputValue()
    assert.match(text, /cancelPending/)
    assert.doesNotMatch(text, /newCall/)
    await page.keyboard.press('Escape')
    await task.waitFor({ state: 'hidden' })
    assert.equal(assigned().length, 0)
  })
  await t.test('stale or discarded requests cannot open a task after refresh', async (t) => {
    const { page, git, ask, options, task, field, click, live, assigned } = await fixture(
      t,
      browser,
      bundle,
      1150,
    )
    await ask.click()
    live.diff = diff.replace('closeAll', 'closeOne')
    await click('Review', options)
    await git
      .getByRole('alert')
      .filter({ hasText: /Refresh Changes/ })
      .waitFor()
    assert.equal(await task.count(), 0)
    await click('Refresh changes')
    await git.getByText('closeOne()', { exact: true }).waitFor()
    await ask.click()
    live.hold = Promise.withResolvers()
    const lookup = page.waitForRequest(
      (r) => r.url().endsWith('/api/action') && r.postDataJSON().type === 'listFiles',
    )
    await click('Review', options)
    await lookup
    await click('Refresh changes')
    await ask.waitFor()
    live.hold.resolve()
    await (await lookup).response()
    await ask.click()
    await click('Explain', options)
    assert.equal(await field('title').inputValue(), 'Explain this Git change')
    assert.match(await field('evidence').inputValue(), /closeOne/)
    assert.equal(assigned().length, 0)
  })
  await t.test(
    'the final submit rechecks removed lines, HEAD, source and checkout identity without a Keep override',
    async (t) => {
      const { ask, options, task, field, click, assign, assigned, live } = await fixture(
        t,
        browser,
        bundle,
        1280,
      )
      await ask.click()
      await click('Review', options)
      await field('confirmScope').check()
      for (const [key, value] of [
        ['diff', diff.replace('closeAll', 'closeOne')],
        ['revision', 'b'.repeat(40)],
        ['source', source.replace('cancelPending', 'cancelOther')],
        ['checkoutId', 'f'.repeat(43)],
      ]) {
        const saved = live[key]
        live[key] = value
        await assign()
        await task
          .getByRole('alert')
          .filter({ hasText: /Review Git change/ })
          .waitFor()
        assert.equal(assigned().length, 0)
        assert.equal(await task.getByRole('button', { name: /Keep current|Use refreshed/ }).count(), 0)
        await click('Back to editing', task)
        live[key] = saved
      }
      await click('Back', task)
      live.truncated = true
      await click('Refresh changes')
      await ask.waitFor({ state: 'hidden' })
      assert.equal(assigned().length, 0)
    },
  )
})
