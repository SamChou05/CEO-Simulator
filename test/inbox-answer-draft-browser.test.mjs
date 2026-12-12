import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const question = 'Choose release window'
// Both projects deliberately reuse the same issue, owner and task IDs.
function project(name) {
  const requests = [
    { kind: 'question', title: question, worker: 'Docs' },
    {
      kind: 'input',
      title: 'Tool options',
      worker: 'Tools',
      questions: [
        { id: 'region', header: 'Region', question: 'Which region?' },
        { id: 'secret', question: 'Synthetic secret', isSecret: true },
      ],
    },
    { kind: 'review', title: 'Inspect result', worker: 'QA', reviewChanges: [{ id: 'pin', revision: 2 }] },
    { kind: 'permission', title: 'Request access', worker: 'Ops' },
  ]
  const issues = requests.map((r) => ({ ...r, id: r.kind, task: 'task-' + r.kind, at: 1000, reason: 'Ship' }))
  const workers = issues.map(({ worker: id }, skin) => ({ id, name: id, role: 'Engineer', skin, chat: [] }))
  const tasks = issues.map(({ task, worker }) => ({
    id: task,
    title: 'Prepare ' + worker,
    worker,
    status: 'blocked',
    assignmentVersion: 'v1',
    deps: [],
    context: '',
    expected: '',
    at: 100,
  }))
  const repo = { branch: 'main', cwd: '/fixture/' + name, notes: [], events: [], messages: [] }
  return { ...repo, id: name, name, workers, issues, tasks }
}

test('single Inbox answer drafts follow the open question in one tab', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for Inbox drafts')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
    entryPoints: ['src/main.tsx'],
    loader: { '.woff2': 'empty' },
    jsx: 'automatic',
    bundle: true,
    minify: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  const html = '<link rel="stylesheet" href="/app.css"><div id="root"></div><script src="/app.js"></script>'

  async function fixture(t) {
    const atlas = project('Atlas')
    const state = { projects: [atlas, project('Harbor')], online: true, signedIn: true }
    const context = await browser.newContext({ offline: true })
    context.setDefaultTimeout(4000)
    const errors = [],
      actions = []
    t.after(async () => {
      await context.close()
      assert.deepEqual(errors, [])
    })
    await context.route('**/*', (route) => {
      const req = route.request()
      const path = new URL(req.url()).pathname
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: html })
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: output('.js') })
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css', body: output('.css') })
      if (path === '/relay.svg') return route.fulfill({ status: 204 })
      if (path === '/api/state') return route.fulfill({ json: state })
      if (path === '/api/action') {
        actions.push(req.postDataJSON())
        if (actions.length === 1) return route.fulfill({ status: 409, json: { error: 'Try again fixture' } })
        // A successful receipt should forget the answer even if our snapshot still looks open.
        return route.fulfill({ json: { result: true } })
      }
      errors.push(path)
      return route.abort()
    })
    await context.addInitScript((initial) => {
      window.writes = []
      const set = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) {
        if (String(key).includes('DRAFT_ONLY') || String(value).includes('DRAFT_ONLY'))
          window.writes.push(key)
        set.call(this, key, value)
      }
      window.EventSource = class {
        set onmessage(handler) {
          window.publish = (snapshot) => handler({ data: JSON.stringify(snapshot) })
          window.publish(initial)
        }
        close() {}
      }
    }, state)
    async function tab() {
      const page = await context.newPage()
      page.on('pageerror', (e) => errors.push(e.message))
      await page.goto('https://relay.invalid/')
      await page.locator('header h1').waitFor()
      const dialog = page.getByRole('dialog')
      const button = (name) => dialog.getByRole('button', { name, exact: true })
      async function quick(project, title = question) {
        await page.keyboard.press('ControlOrMeta+k')
        await page.getByRole('combobox', { name: 'Search workspace' }).fill(project + ' ' + title)
        await page.getByRole('option').filter({ hasText: title }).filter({ hasText: project }).click()
        await dialog.locator('.rd-head').getByText(new RegExp(project)).waitFor()
      }
      const checkStorage = async () => {
        assert.deepEqual(await page.evaluate(() => window.writes), [])
        assert.doesNotMatch(
          await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])),
          /DRAFT_ONLY/,
        )
      }
      return {
        page,
        dialog,
        quick,
        button,
        checkStorage,
        answer: dialog.getByLabel(/Your decision/),
        publish: () => page.evaluate((state) => window.publish(state), state),
      }
    }
    return { ...(await tab()), actions, atlas, tab }
  }

  await t.test('Inbox and Quick Search preserve independent answers through a failed send', async (t) => {
    const { page, dialog, answer, button, quick, actions, checkStorage } = await fixture(t)
    await page
      .locator('nav')
      .getByRole('button', { name: /^Inbox/ })
      .click()
    await page.locator('.decision-row').filter({ hasText: 'Atlas' }).filter({ hasText: question }).click()
    const text = '  DRAFT_ONLY Monday\nKeep the docs in sync.  '
    await answer.fill(text)
    await quick('Harbor')
    assert.equal(await answer.inputValue(), '')
    await answer.fill('DRAFT_ONLY Friday')
    await quick('Atlas')
    assert.equal(await answer.inputValue(), text)
    assert.deepEqual(actions, [])
    await button('Send and resume').click()
    await page.getByText('Try again fixture').waitFor()
    await quick('Harbor')
    assert.equal(await answer.inputValue(), 'DRAFT_ONLY Friday')
    await quick('Atlas')
    assert.equal(await answer.inputValue(), text)
    await button('Send and resume').click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(actions.length, 2)
    for (const { type, project, id, answer } of actions)
      assert.deepEqual([type, project, id, answer], ['resolve', 'Atlas', 'question', text.trim()])
    await quick('Atlas')
    assert.equal(await answer.inputValue(), '')
    await quick('Harbor')
    assert.equal(await answer.inputValue(), 'DRAFT_ONLY Friday')
    await checkStorage()
  })

  await t.test('closing and reopening keeps text in this tab only until reload', async (t) => {
    const { page, quick, answer, button, tab, actions, checkStorage } = await fixture(t)
    await quick('Atlas')
    await answer.fill('DRAFT_ONLY local')
    await button('Close').click()
    const sibling = await tab()
    await sibling.quick('Atlas')
    assert.equal(await sibling.answer.inputValue(), '')
    await quick('Atlas')
    assert.equal(await answer.inputValue(), 'DRAFT_ONLY local')
    await checkStorage()
    await page.reload()
    await page.locator('header h1').waitFor()
    await quick('Atlas')
    assert.equal(await answer.inputValue(), '')
    assert.deepEqual(actions, [])
  })

  await t.test('a live assignment revision or closure invalidates the visible answer', async (t) => {
    const { page, dialog, quick, answer, atlas, publish, actions } = await fixture(t)
    await quick('Atlas')
    await answer.fill('DRAFT_ONLY old assignment')
    atlas.tasks[0].assignmentVersion = 'v2'
    await publish()
    await page.waitForFunction(() => document.querySelector('.rd-issue textarea')?.value === '')
    await answer.fill('DRAFT_ONLY newer assignment')
    atlas.issues[0].closed = 'Answered elsewhere'
    await publish()
    await dialog.getByText('Answered elsewhere').waitFor()
    delete atlas.issues[0].closed
    await publish()
    assert.equal(await answer.inputValue(), '')
    assert.deepEqual(actions, [])
  })

  await t.test(
    'hidden live questions expire on a recipient or request change, even if it reverts',
    async (t) => {
      const { quick, answer, atlas, publish, actions } = await fixture(t)
      const [owner] = atlas.workers
      const [issue] = atlas.issues
      owner.run = { turn: 'first', task: issue.task }
      Object.assign(issue, { method: 'relay', request: 0, op: 'decision' })
      await publish()
      await quick('Atlas')
      await answer.fill('DRAFT_ONLY live')
      await quick('Harbor')
      owner.chat.push({ id: 'event', at: 2000, text: 'Progress', role: 'agent' })
      await publish()
      await quick('Atlas')
      assert.equal(await answer.inputValue(), 'DRAFT_ONLY live')
      for (const [item, key, replacement] of [
        [owner, 'role', 'Lead'],
        [owner.run, 'turn', 'second'],
        [issue, 'request', '0'],
        [issue, 'recommendation', 'Wait until Friday'],
        [issue, 'closed', 'Expired'],
      ]) {
        await answer.fill('DRAFT_ONLY ' + key)
        await quick('Harbor')
        const original = item[key]
        item[key] = replacement
        await publish()
        item[key] = original
        await publish()
        await quick('Atlas')
        assert.equal(await answer.inputValue(), '', key)
      }
      assert.deepEqual(actions, [])
    },
  )

  await t.test('role changes offer a short-lived copy only for the same question', async (t) => {
    const { page, dialog, quick, answer, atlas, publish, button, actions, checkStorage } = await fixture(t)
    await page.clock.install()
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (text) => {
            window.copied = text
          },
        },
      })
    })
    await quick('Atlas')
    await dialog.getByText('Engineer', { exact: true }).waitFor()
    const review = dialog.getByText('Review outdated draft')
    const owner = atlas.workers[0]
    const text = '  DRAFT_ONLY <b>Monday</b>\nCheck the release.  '
    await answer.fill(text)
    owner.role = 'Release reviewer'
    await publish()
    await dialog.getByText(owner.role, { exact: true }).waitFor()
    assert.equal(await answer.inputValue(), '')
    assert.ok(await button('Send and resume').isDisabled())
    assert.ok(await button('Copy draft').isHidden())
    await page.setViewportSize({ width: 320, height: 690 })
    await review.press('Enter')
    await button('Copy draft').press('Enter')
    await dialog.getByText('Copied', { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => window.copied), text)
    assert.equal(await answer.inputValue(), '')
    assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth))
    await quick('Harbor')
    assert.equal(await review.count(), 0)
    await quick('Atlas')
    await review.click()
    await answer.fill('DRAFT_ONLY replacement')
    await button('Discard draft').click()
    assert.equal(await answer.inputValue(), 'DRAFT_ONLY replacement')
    assert.equal(await review.count(), 0)
    owner.role = 'Developer'
    await publish()
    await review.waitFor()
    await page.clock.fastForward(5 * 60 * 1000 + 100)
    await review.waitFor({ state: 'hidden' })
    assert.equal(await answer.inputValue(), '')
    assert.deepEqual(actions, [])
    await checkStorage()
  })

  await t.test('replacement, closure or structured metadata permanently retires the old copy', async (t) => {
    const { quick, dialog, answer, atlas, publish, actions } = await fixture(t)
    const [issue] = atlas.issues
    const [owner] = atlas.workers
    owner.run = { turn: 'first', task: issue.task }
    Object.assign(issue, { method: 'relay', request: 0, op: 'decision' })
    await publish()
    const review = dialog.getByText('Review outdated draft')
    for (const change of [{ request: 'replacement' }, { closed: 'Answered' }, { isSecret: true }]) {
      await quick('Atlas')
      await answer.fill('DRAFT_ONLY original')
      await quick('Harbor')
      owner.role += ' updated'
      await publish()
      await quick('Atlas')
      await review.waitFor()
      await quick('Harbor')
      atlas.issues[0] = { ...issue, ...change }
      await publish()
      atlas.issues[0] = issue
      await publish()
      await quick('Atlas')
      assert.equal(await review.count(), 0)
      assert.equal(await answer.inputValue(), '')
    }
    assert.deepEqual(actions, [])
  })

  async function delayAnswer(page, button) {
    const receipt = Promise.withResolvers()
    await page.route(
      '**/api/action',
      async (route) => {
        await receipt.promise
        await route.fulfill({ json: { result: true } })
      },
      { times: 1 },
    )
    await Promise.all([page.waitForRequest('**/api/action'), button('Send and resume').click()])
    return async () => {
      const refresh = page.waitForResponse('**/api/state')
      receipt.resolve()
      await (await refresh).finished()
    }
  }

  await t.test('late success retires only the submitted draft, even after leaving the panel', async (t) => {
    const { page, quick, answer, button } = await fixture(t)
    const text = 'DRAFT_ONLY late'
    await quick('Atlas')
    for (const edited of [false, true]) {
      await answer.fill(text)
      const release = await delayAnswer(page, button)
      await quick('Harbor')
      if (edited) {
        await quick('Atlas')
        await answer.fill('DRAFT_ONLY replacement')
        await answer.fill(text) // New edit, identical text.
      }
      await release()
      if (edited) await quick('Harbor')
      await quick('Atlas')
      assert.equal(await answer.inputValue(), edited ? text : '')
    }
  })

  await t.test('a late receipt retires a copy only if it belongs to the submitted edit', async (t) => {
    const { page, dialog, answer, atlas, publish, button, quick } = await fixture(t)
    const text = 'DRAFT_ONLY during delivery'
    const review = dialog.getByText('Review outdated draft')
    await quick('Atlas')
    for (const edited of [false, true]) {
      await answer.fill(text)
      const release = await delayAnswer(page, button)
      if (edited) {
        await answer.fill('DRAFT_ONLY changed')
        await answer.fill(text)
      }
      atlas.workers[0].role += ' updated'
      await publish()
      await review.waitFor()
      await release()
      await quick('Harbor')
      await quick('Atlas')
      assert.equal(await review.count(), Number(edited))
      assert.equal(await answer.inputValue(), '')
    }
  })

  await t.test('large answers stay editable and idle drafts expire', async (t) => {
    const { page, quick, dialog, answer, actions, checkStorage } = await fixture(t)
    await page.clock.install()
    await quick('Atlas')
    const large = 'DRAFT_ONLY' + 'x'.repeat(16384)
    await answer.fill('DRAFT_ONLY before paste')
    await answer.fill(large)
    await dialog.getByText(/too long to keep/).waitFor()
    assert.equal(await answer.inputValue(), large)
    await quick('Harbor')
    await answer.fill('DRAFT_ONLY idle')
    await quick('Atlas')
    assert.equal(await answer.inputValue(), '')
    await page.clock.fastForward(31 * 60 * 1000)
    await quick('Harbor')
    assert.equal(await answer.inputValue(), '')
    assert.deepEqual(actions, [])
    await checkStorage()
  })

  await t.test('tool answers, review feedback and consent never follow a search jump', async (t) => {
    const { page, dialog, quick, button, actions, checkStorage, atlas, publish } = await fixture(t)
    const region = dialog.getByLabel('Region')
    const secret = dialog.getByLabel('Synthetic secret')
    const feedback = dialog.getByLabel('Request changes')
    const consent = dialog.getByRole('checkbox', { name: /I reviewed/ })
    await quick('Atlas', 'Tool options')
    await region.fill('DRAFT_ONLY region')
    await secret.fill('DRAFT_ONLY synthetic')
    await quick('Atlas', 'Inspect result')
    await feedback.fill('DRAFT_ONLY feedback')
    await consent.check()
    await quick('Atlas', 'Request access')
    await button('Allow once').focus()
    await quick('Atlas', 'Tool options')
    assert.equal(await region.inputValue(), '')
    assert.equal(await secret.inputValue(), '')
    // A replacement provider request can reuse both the panel and field IDs.
    await secret.fill('DRAFT_ONLY previous request')
    atlas.issues[1].request = 'replacement'
    await publish()
    await page.waitForFunction(() => document.querySelectorAll('.rd-issue textarea')[1]?.value === '')
    await quick('Atlas', 'Inspect result')
    assert.equal(await feedback.inputValue(), '')
    assert.ok(!(await consent.isChecked()))
    assert.ok(await button('Accept result').isDisabled())
    await quick('Atlas', 'Request access')
    assert.equal(await dialog.getByRole('textbox').count(), 0)
    assert.deepEqual(actions, [])
    await checkStorage()
  })
})
