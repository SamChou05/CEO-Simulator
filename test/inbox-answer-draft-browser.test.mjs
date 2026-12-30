import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { answerVersion } from '../server/answer-version.mjs'
import { assignmentVersion } from '../server/assignment-version.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

const question = 'Choose release window'
// Both projects deliberately reuse the same issue, owner and task IDs.
function project(name, ordinaryReview) {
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
  if (ordinaryReview) {
    const issue = issues.find((i) => i.kind === 'review')
    delete issue.reviewChanges
    issue.result = 'Added the chart.'
    const task = tasks.find((task) => task.id === issue.task)
    task.result = issue.result
    task.review = true
    task.attempts = [
      {
        id: 'first',
        worker: issue.worker,
        turn: 'turn',
        cwd: '/fixture/' + name,
        startedAt: 200,
        endedAt: 990,
        status: 'completed',
      },
    ]
  }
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
  const output = await workspaceBundle({ production: true })
  const html = '<link rel="stylesheet" href="/app.css"><div id="root"></div><script src="/app.js"></script>'

  async function fixture(t, ordinaryReview = false) {
    const atlas = project('Atlas', ordinaryReview)
    const state = { projects: [atlas, project('Harbor', ordinaryReview)], online: true, signedIn: true }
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
    return { ...(await tab()), actions, atlas, tab, state }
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

  async function peerFixture(t) {
    const ui = await fixture(t)
    const { atlas: p } = ui
    const [task] = p.tasks
    const [issue] = p.issues
    task.status = 'waiting'
    task.assignmentVersion = assignmentVersion(task)
    const message = {
      id: 'peer-question',
      kind: 'question',
      state: 'received',
      task: task.id,
      from: task.worker,
      to: 'Tools',
      text: question,
      at: 600,
      receivedAt: 700,
      attempt: 'review-1',
    }
    p.messages.push(message)
    Object.assign(issue, { peerQuestion: true, message: message.id })
    issue.answerVersion = answerVersion(p, issue)
    const reopen = (page = ui.page) =>
      page.locator('.decision-row').filter({ hasText: 'Atlas' }).filter({ hasText: question }).click()
    async function openInbox({ page, publish } = ui) {
      await publish()
      await page
        .locator('nav')
        .getByRole('button', { name: /^Inbox/ })
        .click()
      await reopen(page)
    }
    await openInbox()
    return { ...ui, issue, task, message, reopen, openInbox }
  }

  await t.test('a versioned peer answer survives inspection and reopening only in its Inbox', async (t) => {
    const { page, dialog, answer, button, issue, reopen, quick, checkStorage, actions } = await peerFixture(t)
    const text = '  DRAFT_ONLY Thursday after testing.\nConfirm with QA.  '
    await answer.fill(text)
    for (const destination of [button('Tools'), dialog.getByRole('button', { name: /Prepare Docs/ })]) {
      await destination.press('Enter')
      await button('Back').click()
      assert.equal(await answer.inputValue(), text)
    }
    await button('Review message').click()
    await button('Answer question').click()
    const separate = dialog.locator('textarea[name=result]')
    assert.equal(await separate.inputValue(), '')
    await separate.fill('DRAFT_ONLY receipt only')
    await button('Back').click()
    assert.equal(await answer.inputValue(), text)
    await button('Close').click()
    await quick('Atlas', 'Inspect result')
    await button('Close').click()
    await reopen()
    assert.equal(await answer.inputValue(), text)
    await quick('Harbor')
    assert.equal(await answer.inputValue(), '')
    await button('Close').click()
    await reopen()
    assert.equal(await answer.inputValue(), text)
    assert.deepEqual(actions, [])
    await button('Send answer').click()
    await page.getByText('Try again fixture').waitFor()
    await button('Close').click()
    await reopen()
    assert.equal(await answer.inputValue(), text)
    await button('Send answer').click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(actions.length, 2)
    for (const { type, project, id, answer, expectedAnswerVersion } of actions)
      assert.deepEqual(
        [type, project, id, answer, expectedAnswerVersion],
        ['resolve', 'Atlas', issue.id, text.trim(), issue.answerVersion],
      )
    // The action succeeded, but this fixture keeps publishing the old open
    // revision. The saved text must be gone and that revision cannot resend.
    await reopen()
    await button('Check saved answer').waitFor()
    assert.equal(await answer.count(), 0)
    assert.equal(await button('Send answer').count(), 0)
    assert.doesNotMatch(await dialog.innerText(), /DRAFT_ONLY/)
    await checkStorage()
  })

  await t.test('a peer answer stays in one tab and never follows a replacement question', async (t) => {
    const ui = await peerFixture(t)
    const { page, atlas, answer, issue, message, dialog, publish, openInbox, tab, checkStorage, actions } = ui
    await answer.fill('DRAFT_ONLY one tab')
    const sibling = await tab()
    await openInbox(sibling)
    assert.equal(await sibling.answer.inputValue(), '')
    assert.equal(await answer.inputValue(), 'DRAFT_ONLY one tab')
    message.text = 'Choose a different window'
    issue.answerVersion = answerVersion(atlas, issue)
    await publish()
    await dialog.getByRole('heading', { name: message.text }).waitFor()
    assert.equal(await answer.inputValue(), '')
    assert.equal(await dialog.getByText('Review outdated draft').count(), 0)
    await answer.fill('DRAFT_ONLY until reload')
    await checkStorage()
    await page.reload()
    await page.locator('header h1').waitFor()
    await openInbox()
    assert.equal(await answer.inputValue(), '')
    assert.deepEqual(actions, [])
  })

  await t.test('peer drafts expire and never become outdated copies on a changed exchange', async (t) => {
    const {
      page,
      dialog,
      answer,
      button,
      atlas,
      issue,
      task,
      message,
      publish,
      reopen,
      checkStorage,
      actions,
    } = await peerFixture(t)
    await page.clock.install()
    const [asker, specialist] = atlas.workers
    await answer.fill('DRAFT_ONLY exact')
    await button('Close').click()
    specialist.chat.push({ role: 'agent', id: 'unrelated', at: 1100, text: 'Separate work' })
    specialist.run = { turn: 'unrelated', task: 'task-input' }
    await publish()
    await reopen()
    assert.equal(await answer.inputValue(), 'DRAFT_ONLY exact')
    for (const [record, field, value] of [
      [asker, 'accountId', 'work'],
      [specialist, 'role', 'Designer'],
      [specialist, 'codex', 'different'],
      [message, 'to', 'QA'],
      [message, 'attempt', 'other'],
      [task, 'assignmentVersion', 'f'.repeat(32)],
      [issue, 'answerVersion', 'e'.repeat(64)],
      [issue, 'closed', 'Answered'],
      [issue, 'questions', []],
    ]) {
      await answer.fill('DRAFT_ONLY ' + field)
      await button('Close').click()
      const before = record[field]
      record[field] = value
      await publish()
      record[field] = before
      await publish()
      await reopen()
      assert.equal(await answer.inputValue(), '', field)
      assert.equal(await dialog.getByText('Review outdated draft').count(), 0, field)
    }
    await answer.fill('DRAFT_ONLY idle')
    await button('Close').click()
    await page.clock.fastForward(31 * 60 * 1000)
    await reopen()
    assert.equal(await answer.inputValue(), '')
    delete issue.answerVersion
    await publish()
    await answer.fill('DRAFT_ONLY unversioned')
    await button('Close').click()
    await reopen()
    assert.equal(await answer.inputValue(), '')
    await checkStorage()
    assert.deepEqual(actions, [])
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

  async function delayAnswer(page, button, action = 'Send and resume') {
    const receipt = Promise.withResolvers()
    await page.route(
      '**/api/action',
      async (route) => {
        await receipt.promise
        await route.fulfill({ json: { result: true } })
      },
      { times: 1 },
    )
    await Promise.all([page.waitForRequest('**/api/action'), button(action).click()])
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

  async function reviewFixture(t) {
    const fixtureData = await fixture(t, true)
    const { atlas, dialog, quick } = fixtureData
    return {
      ...fixtureData,
      issue: atlas.issues.find((i) => i.kind === 'review'),
      task: atlas.tasks.find((task) => task.worker === 'QA'),
      feedback: dialog.getByLabel('Request changes'),
      review: (project = 'Atlas') => quick(project, 'Inspect result'),
    }
  }

  async function savedFeedback(page) {
    return page.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const open = indexedDB.open('relay-review-feedback')
        open.onsuccess = () => resolve(open.result)
        open.onerror = () => reject(open.error)
      })
      try {
        return await new Promise((resolve, reject) => {
          const read = db.transaction('feedback').objectStore('feedback').getAll()
          read.onsuccess = () => resolve(read.result)
          read.onerror = () => reject(read.error)
        })
      } finally {
        db.close()
      }
    })
  }

  async function waitForRetirement(page) {
    for (let i = 0; i < 100; i++) {
      if (!(await savedFeedback(page)).length) return
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    assert.deepEqual(await savedFeedback(page), [])
  }

  async function closedFeedback(t) {
    const ui = await reviewFixture(t)
    const { page, feedback, dialog, review, button } = ui
    const text = 'DRAFT_ONLY Inspect the March totals.'
    const saved = dialog.getByText(/Feedback saved on this device/)
    const restore = button('Restore feedback')
    await review()
    await feedback.fill(text)
    await saved.waitFor()
    await page.reload()
    await page.locator('header h1').waitFor()
    await review()
    await restore.waitFor()
    return { ...ui, text, saved, restore }
  }

  await t.test('typing before restore keeps both copies reachable after a project switch', async (t) => {
    const { page, review, feedback, button, restore, saved, text, actions } = await closedFeedback(t)
    const newer = 'DRAFT_ONLY Inspect the April totals too.'
    const other = 'DRAFT_ONLY Harbor feedback'
    await feedback.fill(newer)
    await saved.waitFor()
    await review('Harbor')
    await feedback.fill(other)
    await saved.waitFor()
    await review()
    assert.equal(await feedback.inputValue(), newer)
    await button('Choose another draft').press('Enter')
    await restore.nth(1).waitFor()
    assert.equal(await feedback.inputValue(), '')
    await restore.last().press('Enter')
    await saved.waitFor()
    assert.equal(await feedback.inputValue(), text)
    assert.deepEqual((await savedFeedback(page)).map((row) => row.text).sort(), [text, newer, other].sort())
    assert.deepEqual(actions, [])
    await button('Send back').press('Enter')
    await page.getByText('Try again fixture').waitFor()
    assert.equal(actions.length, 1)
    const { project, id, answer, revise } = actions[0]
    assert.deepEqual([project, id, answer, revise], ['Atlas', 'review', text, true])
    await review('Harbor')
    assert.equal(await feedback.inputValue(), other)
  })

  // Hold only delivery of the restore read. The real transaction finishes,
  // so newer edits can commit and the original copy stays locked.
  async function delayRestore({ page, restore, feedback }) {
    await page.evaluate(() => {
      const get = IDBObjectStore.prototype.get
      IDBObjectStore.prototype.get = function (...args) {
        const tx = this.transaction
        if (this.name === 'feedback' && tx.mode === 'readonly') {
          IDBObjectStore.prototype.get = get
          const complete = tx.oncomplete
          tx.oncomplete = (event) => {
            window.finishRestore = () => complete.call(tx, event)
          }
        }
        return get.apply(this, args)
      }
    })
    await restore.press('Enter')
    await page.waitForFunction(() => !!window.finishRestore)
    assert.equal(await feedback.inputValue(), '')
    return () =>
      page.evaluate(async () => {
        // An alert can be announced even if a later render immediately removes it.
        const alerts = []
        const observer = new MutationObserver((records) => {
          for (const record of records)
            for (const node of record.addedNodes)
              if (node instanceof Element && node.matches('[role="alert"]')) alerts.push(node.textContent)
        })
        observer.observe(document.body, { childList: true, subtree: true })
        window.finishRestore()
        delete window.finishRestore
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        observer.disconnect()
        return alerts
      })
  }

  for (const clear of [false, true]) {
    await t.test(
      'a delayed feedback restore respects a newer ' + (clear ? 'edit cleared back to empty' : 'edit'),
      async (t) => {
        const ui = await closedFeedback(t)
        const { page, feedback, dialog, text, saved, actions, checkStorage } = ui
        const release = await delayRestore(ui)
        const newer = 'DRAFT_ONLY Keep the original chart.\nReview the newer figures.'
        await feedback.fill(newer)
        await saved.waitFor()
        if (clear) {
          await feedback.fill('')
          await page.waitForFunction(() =>
            window.dispatchEvent(new Event('relay:can-quit', { cancelable: true })),
          )
        }
        const alerts = await release()
        assert.equal(await feedback.inputValue(), clear ? '' : newer)
        assert.deepEqual(alerts, [])
        assert.equal(await dialog.getByRole('alert').count(), 0)
        assert.deepEqual(
          (await savedFeedback(page)).map((row) => row.text).sort(),
          clear ? [text] : [text, newer].sort(),
        )
        if (clear) {
          await ui.restore.waitFor()
          assert.equal(await feedback.inputValue(), '')
          await ui.restore.press('Enter')
          await saved.waitFor()
          assert.equal(await feedback.inputValue(), text)
        }
        assert.deepEqual(actions, [])
        await checkStorage()
      },
    )
  }

  await t.test('two tabs cannot restore the same feedback while a read is pending', async (t) => {
    const ui = await closedFeedback(t)
    const sibling = await ui.tab()
    await sibling.quick('Atlas', 'Inspect result')
    const restore = sibling.button('Restore feedback')
    const field = sibling.dialog.getByLabel('Request changes')
    await restore.waitFor()
    const release = await delayRestore(ui)
    await restore.press('Enter')
    await sibling.dialog
      .getByRole('alert')
      .filter({ hasText: /open in another window/ })
      .waitFor()
    assert.equal(await field.inputValue(), '')
    assert.ok(await sibling.button('Send back').isDisabled())
    await release()
    await ui.saved.waitFor()
    assert.equal(await ui.feedback.inputValue(), ui.text)
    await ui.page.close()
    await sibling.button('Retry').click()
    await restore.click()
    await sibling.dialog.getByText(/Feedback saved on this device/).waitFor()
    assert.equal(await field.inputValue(), ui.text)
    assert.deepEqual(ui.actions, [])
    await sibling.checkStorage()
  })

  await t.test(
    'reopening requires explicit restore and a changed recipient retires closed feedback even across reversal',
    async (t) => {
      const { page, feedback, dialog, review, actions, atlas, publish, checkStorage, issue, button } =
        await reviewFixture(t)
      const text = 'DRAFT_ONLY Check the totals for March.'
      const saved = dialog.getByText(/Feedback saved on this device/)
      const restore = button('Restore feedback')
      await review()
      await feedback.fill(text)
      await saved.waitFor()
      const rows = await savedFeedback(page)
      assert.deepEqual(
        rows.map((row) => row.text),
        [text],
      )
      assert.ok(!JSON.stringify(rows).includes(issue.result))
      await checkStorage()
      await page.reload()
      await page.locator('header h1').waitFor()
      await review()
      await restore.waitFor()
      assert.equal(await feedback.inputValue(), '')
      assert.ok(await button('Send back').isDisabled())
      await restore.press('Enter')
      await saved.waitFor()
      assert.equal(await feedback.inputValue(), text)
      assert.ok(await feedback.evaluate((el) => el === document.activeElement))
      await page.reload()
      await page.locator('header h1').waitFor()
      await review()
      await restore.waitFor()
      await button('Close').click()
      const worker = atlas.workers.find((w) => w.id === issue.worker)
      worker.accountId = 'other-account'
      await publish()
      delete worker.accountId
      await publish()
      await waitForRetirement(page)
      await review()
      assert.equal(await feedback.inputValue(), '')
      assert.equal(await restore.count(), 0)
      assert.deepEqual(actions, [])
    },
  )

  await t.test(
    'a sign-in hold on the same worker prevents recovery even after the hold clears',
    async (t) => {
      const { state, review, feedback, dialog, publish, page, actions } = await reviewFixture(t)
      await review()
      await feedback.fill('DRAFT_ONLY Recheck with original reviewer.')
      await dialog.getByText(/Feedback saved on this device/).waitFor()
      state.accountChanged = true
      await publish()
      await waitForRetirement(page)
      await feedback.fill('DRAFT_ONLY While held')
      await dialog.getByText(/open panel only/).waitFor()
      delete state.accountChanged
      await publish()
      await dialog.getByText(/open panel only/).waitFor({ state: 'hidden' })
      assert.equal(await feedback.inputValue(), '')
      assert.deepEqual(await savedFeedback(page), [])
      assert.deepEqual(actions, [])
    },
  )

  await t.test('a missing storage key API cannot swallow the first feedback edit', async (t) => {
    const { page, review, feedback, dialog, actions } = await reviewFixture(t)
    await review()
    await page.evaluate(() => {
      Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true })
    })
    const text = 'DRAFT_ONLY Keep the last paragraph.'
    await feedback.fill(text)
    const warning = dialog.getByRole('alert').filter({ hasText: /Could not save/ })
    await warning.waitFor()
    assert.equal(await feedback.inputValue(), text)
    await page.evaluate(() => delete crypto.randomUUID)
    await warning.getByRole('button', { name: 'Retry' }).click()
    await dialog.getByText(/Feedback saved on this device/).waitFor()
    assert.deepEqual(
      (await savedFeedback(page)).map((row) => row.text),
      [text],
    )
    assert.deepEqual(actions, [])
  })

  await t.test(
    'clearing a draft never saved to disk releases quit protection during a storage outage',
    async (t) => {
      const { page, review, feedback, dialog } = await reviewFixture(t)
      await review()
      await page.evaluate(() => {
        const original = IDBFactory.prototype.open
        IDBFactory.prototype.open = function (name, ...args) {
          if (name === 'relay-review-feedback') throw new DOMException('Unavailable', 'SecurityError')
          return original.call(this, name, ...args)
        }
      })
      const canQuit = () =>
        page.evaluate(() => window.dispatchEvent(new Event('relay:can-quit', { cancelable: true })))
      await feedback.fill('DRAFT_ONLY storage unavailable')
      await dialog.getByText(/Could not save feedback/).waitFor()
      assert.equal(await canQuit(), false)
      await feedback.fill('')
      await dialog.getByText(/Could not save feedback/).waitFor({ state: 'hidden' })
      assert.equal(await canQuit(), true)
    },
  )

  await t.test(
    'failed writes and erasures guard quit, retry never submits, sensitive replacement stays out of storage',
    async (t) => {
      const { page, feedback, dialog, review, actions, checkStorage } = await reviewFixture(t)
      const canQuit = () =>
        page.evaluate(() => window.dispatchEvent(new Event('relay:can-quit', { cancelable: true })))
      await review()
      await page.evaluate(() => {
        for (const method of ['put', 'delete']) {
          const original = IDBObjectStore.prototype[method]
          let fail = true
          IDBObjectStore.prototype[method] = function (...args) {
            if (fail && this.name === 'feedback') {
              fail = false
              throw new DOMException('Storage failure', 'QuotaExceededError')
            }
            return original.apply(this, args)
          }
        }
      })
      const text = 'DRAFT_ONLY Restore my chart.'
      await feedback.fill(text)
      const warning = dialog.getByRole('alert').filter({ hasText: /Could not (save|remove)/ })
      await warning.waitFor()
      assert.equal(await canQuit(), false)
      assert.equal(await feedback.inputValue(), text)
      assert.deepEqual(await savedFeedback(page), [])
      await warning.getByRole('button', { name: 'Retry' }).click()
      await dialog.getByText(/Feedback saved on this device/).waitFor()
      assert.equal(await canQuit(), true)
      await feedback.fill('DRAFT_ONLY password is example')
      await dialog.getByText(/open panel only/).waitFor()
      await warning.waitFor()
      assert.equal(await canQuit(), false)
      assert.deepEqual(
        (await savedFeedback(page)).map((row) => row.text),
        [text],
      )
      await warning.getByRole('button', { name: 'Retry' }).click()
      await warning.waitFor({ state: 'hidden' })
      await waitForRetirement(page)
      assert.equal(await canQuit(), true)
      await checkStorage()
      assert.deepEqual(actions, [])
    },
  )

  await t.test(
    'revision feedback survives inspection, search and a failed keyboard send in one tab',
    async (t) => {
      const { page, dialog, button, feedback, review, actions, tab, checkStorage } = await reviewFixture(t)
      await page.setViewportSize({ width: 360, height: 690 })
      await review()
      const text = 'DRAFT_ONLY Correct the rounding.\nKeep the chart.'
      await feedback.fill(text)
      await dialog.getByRole('button', { name: /Prepare QA/ }).press('Enter')
      await button('Back').press('Enter')
      assert.equal(await feedback.inputValue(), text)
      await review('Harbor')
      assert.equal(await feedback.inputValue(), '')
      await feedback.fill('DRAFT_ONLY Harbor')
      await review()
      assert.equal(await feedback.inputValue(), text)
      assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth))
      await feedback.press('Tab')
      assert.ok(await button('Send back').evaluate((el) => document.activeElement === el))
      await page.keyboard.press('Enter')
      await page.getByText('Try again fixture').waitFor()
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'hidden' })
      const sibling = await tab()
      await sibling.quick('Atlas', 'Inspect result')
      assert.equal(await sibling.dialog.getByLabel('Request changes').inputValue(), '')
      await review()
      assert.equal(await feedback.inputValue(), text)
      await button('Send back').press('Space')
      await dialog.waitFor({ state: 'hidden' })
      assert.equal(actions.length, 2)
      for (const { type, project, id, revise, answer } of actions)
        assert.deepEqual([type, project, id, revise, answer], ['resolve', 'Atlas', 'review', true, text])
      await review()
      assert.equal(await feedback.inputValue(), '')
      await review('Harbor')
      assert.equal(await feedback.inputValue(), 'DRAFT_ONLY Harbor')
      await checkStorage()
      await page.reload()
      await page.locator('header h1').waitFor()
      await review('Harbor')
      assert.equal(await feedback.inputValue(), '')
    },
  )

  await t.test(
    'a changed result, reassignment or interrupted review purges text even across reversals',
    async (t) => {
      const { review, feedback, task, issue, atlas, publish, quick, dialog, actions, button } =
        await reviewFixture(t)
      await review()
      await feedback.fill('DRAFT_ONLY first')
      task.result = issue.result = 'Updated the chart.'
      await publish()
      await dialog.getByText(issue.result, { exact: true }).waitFor()
      assert.equal(await feedback.inputValue(), '')
      assert.ok(await button('Send back').isDisabled())
      for (const [item, field, next] of [
        [issue, 'closed', 'Done'],
        [issue, 'reason', 'Changed request'],
        [task, 'assignmentVersion', 'v2'],
        [task.attempts[0], 'id', 'retry'],
        [task.attempts[0], 'recoveredAt', 999],
        [issue, 'isSecret', true],
        [issue, 'reviewChanges', [{ id: 'pin', revision: 2 }]],
        [task, 'planOnly', true],
      ]) {
        await feedback.fill('DRAFT_ONLY ' + field)
        await quick('Harbor')
        const old = item[field]
        item[field] = next
        await publish()
        item[field] = old
        await publish()
        await review()
        assert.equal(await feedback.inputValue(), '', field)
      }
      atlas.issues.push({
        id: 'hold',
        kind: 'interrupted',
        worker: issue.worker,
        task: issue.task,
        closed: 'Recovered for review',
        at: 980,
        title: 'Interrupted',
        recoveredReview: issue.id,
      })
      await publish()
      const consent = dialog.getByRole('checkbox', { name: /checked the recovered/ })
      await consent.check()
      await feedback.fill('DRAFT_ONLY recovered')
      task.attempts[0].turn = 'different-turn'
      await publish()
      await dialog.getByText(/open panel only/).waitFor({ state: 'hidden' })
      assert.equal(await feedback.inputValue(), '')
      assert.ok(!(await consent.isChecked()))
      await consent.check()
      await feedback.fill('DRAFT_ONLY recovered again')
      await quick('Harbor')
      await review()
      assert.equal(await feedback.inputValue(), '')
      assert.ok(!(await consent.isChecked()))
      assert.ok(await button('Accept result').isDisabled())
      assert.deepEqual(actions, [])
    },
  )

  for (const change of ['account hold', 'different attempt', 'expiry']) {
    await t.test('a resolved feedback copy disappears on ' + change, async (t) => {
      const { page, review, feedback, dialog, state, issue, task, publish, button, actions } =
        await reviewFixture(t)
      if (change === 'expiry') await page.clock.install()
      await review()
      const text = 'DRAFT_ONLY Keep the original axis labels.'
      await feedback.fill(text)
      await dialog.getByText(/Feedback saved on this device/).waitFor()
      issue.closed = 'Accept result'
      issue.acceptance = { at: issue.at + 50, attempt: task.attempts[0].id, decisions: [] }
      task.status = 'completed'
      await publish()
      await button('View feedback').click()
      const copy = dialog.getByRole('region', { name: 'Local feedback' })
      assert.ok((await copy.innerText()).includes(text))
      if (change === 'expiry') await page.clock.fastForward(31 * 60 * 1000)
      else {
        if (change === 'account hold') state.accountChanged = true
        else {
          task.attempts.push({ ...task.attempts[0], id: 'second' })
          issue.acceptance.attempt = 'second'
        }
        await publish()
        delete state.accountChanged
        issue.acceptance.attempt = 'first'
        await publish()
      }
      await copy.waitFor({ state: 'hidden' })
      await waitForRetirement(page)
      assert.ok(!(await dialog.innerText()).includes(text))
      assert.deepEqual(actions, [])
    })
  }

  await t.test('a settled snapshot can arrive before the send receipt', async (t) => {
    const { page, review, feedback, button, issue, publish, dialog } = await reviewFixture(t)
    await review()
    await feedback.fill('Check the axis')
    const release = await delayAnswer(page, button, 'Send back')
    assert.ok(!(await feedback.isEditable()))
    await feedback.press('End')
    await page.keyboard.type(' unsent edit')
    assert.equal(await feedback.inputValue(), 'Check the axis')
    issue.closed = 'Check the axis'
    await publish()
    await feedback.waitFor({ state: 'hidden' })
    await release()
    await dialog.waitFor({ state: 'hidden' })
    delete issue.closed
    await publish()
    await review()
    assert.equal(await feedback.inputValue(), '')
  })

  await t.test('a delayed rejection unlocks the exact feedback for editing and retry', async (t) => {
    const { page, review, feedback, button, dialog, actions, checkStorage } = await reviewFixture(t)
    const gate = Promise.withResolvers()
    await page.route(
      '**/api/action',
      async (route) => {
        actions.push(route.request().postDataJSON())
        await gate.promise
        await route.fulfill({ status: 409, json: { error: 'Try again fixture' } })
      },
      { times: 1 },
    )
    await review()
    const text = '  DRAFT_ONLY Correct the total.\nKeep the rounding.  '
    await feedback.fill(text)
    await Promise.all([page.waitForRequest('**/api/action'), button('Send back').press('Enter')])
    try {
      assert.ok(!(await feedback.isEditable()))
      assert.equal(await feedback.inputValue(), text)
      await dialog.getByRole('status').filter({ hasText: 'Feedback is read-only' }).waitFor()
      assert.ok(await button('Send back').isDisabled())
      assert.ok(await button('Accept result').isDisabled())
    } finally {
      gate.resolve()
    }
    await page.getByText('Try again fixture').click()
    assert.ok(await feedback.isEditable())
    assert.equal(await feedback.inputValue(), text)
    const revised = text + '\nCover zero quantities too.'
    await feedback.fill(revised)
    await button('Send back').click()
    await dialog.waitFor({ state: 'hidden' })
    assert.deepEqual(
      actions.map((a) => a.answer),
      [text, revised],
    )
    await checkStorage()
  })

  await t.test(
    'an unconfirmed review leaves the text and retry controls available without a second send',
    async (t) => {
      const { page, review, feedback, button, dialog } = await reviewFixture(t)
      await page.setViewportSize({ width: 1024, height: 640 })
      const attempts = []
      await page.route('**/api/action', async (route) => {
        const action = route.request().postDataJSON()
        attempts.push(action)
        if (attempts.length === 1) return route.abort()
        return route.fulfill({ json: { result: null } })
      })
      await review()
      const text = 'Check the rounding for fractional quantities.'
      await feedback.fill(text)
      const retry = button('Send back')
      await retry.click()
      const warning = page.getByRole('alert').filter({ hasText: 'could not confirm this action' })
      await warning.waitFor()
      assert.equal(await feedback.inputValue(), text)
      assert.ok(await feedback.isEditable())
      assert.deepEqual(
        attempts.map((a) => a.type),
        ['resolve', 'readReviewReceipt'],
      )
      assert.deepEqual(attempts[1].original, attempts[0])
      for (const [width, height] of [
        [1024, 640],
        [900, 650],
        [1440, 900],
        [1024, 768],
      ]) {
        await page.setViewportSize({ width, height })
        const panel = await dialog.boundingBox()
        const message = await warning.boundingBox()
        assert.ok(panel.y + panel.height <= message.y + 1)
        assert.ok(message.y + message.height <= height)
        await retry.click({ trial: true, timeout: 1200 })
      }
      await retry.click({ timeout: 1500 })
      await dialog.waitFor({ state: 'hidden' })
      assert.equal(await warning.count(), 0)
      assert.deepEqual(
        attempts.map((a) => a.type),
        ['resolve', 'readReviewReceipt', 'resolve'],
      )
    },
  )

  await t.test('a live replacement retires the editor while a delayed request is pending', async (t) => {
    const { page, review, feedback, button, task, publish, dialog, issue } = await reviewFixture(t)
    await review()
    await feedback.fill('DRAFT_ONLY sent')
    const release = await delayAnswer(page, button, 'Send back')
    task.assignmentVersion = 'v2'
    await publish()
    await page.waitForFunction(() => document.querySelector('.rd-issue textarea')?.value === '')
    await feedback.fill('DRAFT_ONLY v2')
    task.result = issue.result = 'A different result.'
    await publish()
    await dialog.getByText(issue.result, { exact: true }).waitFor()
    assert.equal(await feedback.inputValue(), '')
    await feedback.fill('DRAFT_ONLY latest')
    await release()
    await button('Send back').focus()
    assert.equal(await feedback.inputValue(), 'DRAFT_ONLY latest')
    await review('Harbor')
    await review()
    assert.equal(await feedback.inputValue(), 'DRAFT_ONLY latest')
  })

  await t.test(
    'a delayed receipt locks only the submitted feedback and leaves a reopened panel in place',
    async (t) => {
      const { page, review, feedback, button, dialog, actions } = await reviewFixture(t)
      const text = 'DRAFT_ONLY delivered'
      await review()
      for (const reopen of [false, true]) {
        await feedback.fill(text)
        const release = await delayAnswer(page, button, 'Send back')
        await review('Harbor')
        assert.ok(await feedback.isEditable())
        if (reopen) {
          await review()
          assert.ok(await button('Send back').isDisabled())
          assert.ok(await button('Accept result').isDisabled())
          assert.ok(!(await feedback.isEditable()))
          assert.equal(await feedback.inputValue(), text)
        }
        await release()
        assert.ok(await dialog.isVisible())
        if (reopen) await review('Harbor')
        await review()
        assert.ok(await feedback.isEditable())
        assert.equal(await feedback.inputValue(), '')
      }
      await feedback.fill(text)
      await button('Accept result').press('Enter')
      await page.getByText('Try again fixture').waitFor()
      assert.equal(await feedback.inputValue(), text)
      await button('Accept result').press('Enter')
      await dialog.waitFor({ state: 'hidden' })
      assert.equal(actions.length, 2)
      for (const action of actions) {
        assert.equal(action.answer, 'Accept result')
        assert.equal(action.revise, undefined)
        assert.doesNotMatch(JSON.stringify(action), /DRAFT_ONLY/)
      }
      await review()
      assert.equal(await feedback.inputValue(), '')
    },
  )

  await t.test(
    'feedback expires and credential or oversized pastes retire the navigation copy',
    async (t) => {
      const { page, feedback, review, quick, dialog, checkStorage, actions, task, publish } =
        await reviewFixture(t)
      await page.clock.install()
      await review()
      for (const text of ['DRAFT_ONLY token=example', 'DRAFT_ONLY' + 'x'.repeat(16384)]) {
        await feedback.fill('DRAFT_ONLY safe')
        await feedback.fill(text)
        await dialog.getByText(/open panel only/).waitFor()
        assert.equal(await feedback.inputValue(), text)
        await quick('Harbor')
        await review()
        assert.equal(await feedback.inputValue(), '')
      }
      await feedback.fill('DRAFT_ONLY password=example')
      task.assignmentVersion = 'new'
      await publish()
      await dialog.getByText(/open panel only/).waitFor({ state: 'hidden' })
      assert.equal(await feedback.inputValue(), '')
      await feedback.fill('DRAFT_ONLY idle')
      await page.clock.fastForward(31 * 60 * 1000)
      assert.equal(await feedback.inputValue(), 'DRAFT_ONLY idle')
      await quick('Harbor')
      await review()
      assert.equal(await feedback.inputValue(), '')
      assert.deepEqual(actions, [])
      await checkStorage()
    },
  )

  await t.test('tool answers, pinned feedback and consent never follow a search jump', async (t) => {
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
