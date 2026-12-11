import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { chromium } from 'playwright'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const parentTitle = 'Migration rollout'

async function fixture(t, browser, output, parentStatus) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const seed = makeProject('Catalog', '/fixture/catalog', 'main')
  seed.paused = !parentStatus
  seed.workers = ['June', 'Vega'].map((name, skin) => ({
    id: name,
    name,
    role: 'Developer',
    skin,
    lead: skin === 0,
    chat: [],
  }))
  seed.workers[0].chat.push({
    id: 'reply',
    role: 'agent',
    at: 1,
    completedReply: true,
    text: 'The contract is ready to review.',
  })
  store.save(seed)
  const turns = []
  const errors = []
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  client.rpc = async (method, data) => {
    if (method === 'thread/name/set' || method === 'turn/interrupt') return {}
    if (method !== 'turn/start') {
      errors.push(method)
      throw new Error('Unexpected RPC ' + method)
    }
    turns.push(data.threadId)
    return { turn: { id: id() } }
  }
  const relay = new Coordinator(store, client, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  relay.bind = async (_, worker) => {
    worker.codex = 'fake-' + worker.id
  }
  const [project] = relay.projects
  const act = (type, fields) => relay.action({ project: project.id, key: id(), type, ...fields })
  const finish = async (status) => {
    await flush()
    const june = project.workers[0]
    assert.ok(june.run?.turn)
    await relay.finish(project, june, { id: june.run.turn, status })
    await flush()
  }
  if (parentStatus) {
    await act('task', { title: parentTitle, worker: 'June' })
    await flush()
    if (parentStatus === 'interrupted') await finish('interrupted')
    assert.equal(project.tasks[0].status, parentStatus)
  }

  const page = await browser.newPage({ offline: true, viewport: { width: 1366, height: 768 } })
  t.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })
  page.setDefaultTimeout(5000)
  page.on('pageerror', (error) => errors.push(error.message))
  const actions = []
  let drop = false
  await page.route('**/*', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
    if (path === '/relay.svg') return route.fulfill({ status: 204 })
    if (path === '/api/state') return route.fulfill({ json: relay.snapshot() })
    const action = path === '/api/action' && req.postDataJSON()
    if (
      !['task', 'worker', 'resume'].includes(action.type) ||
      action.isolated ||
      action.fork ||
      action.importId
    ) {
      errors.push(action || path)
      return route.abort()
    }
    actions.push(action)
    let result
    try {
      result = await relay.action(action)
    } catch (error) {
      return route.fulfill({ status: 400, json: { error: error.message } })
    }
    // Lose only the receipt. The original action and its result have already been saved.
    if (drop) {
      drop = false
      return route.abort()
    }
    return route.fulfill({ json: { result } })
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate((initial) => {
    window.EventSource = class {
      set onmessage(handler) {
        window.publish = (snapshot) => handler({ data: JSON.stringify(snapshot) })
        window.publish(initial)
      }
      close() {}
    }
  }, relay.snapshot())
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  await page.locator('header h1').waitFor()
  const dialog = page.getByRole('dialog')
  const button = (name) => dialog.getByRole('button', { name, exact: true })
  const field = (name) => dialog.locator('[name=' + name + ']')
  const quick = async (name) => {
    await page.keyboard.press('ControlOrMeta+k')
    await page.getByRole('combobox', { name: 'Search workspace' }).fill(name)
    await page
      .getByRole('option', { name: new RegExp(name) })
      .first()
      .click()
    await dialog.locator('h2').waitFor()
  }
  const lose = async (name) => {
    drop = true
    await button(name).click()
    await page.getByText('Failed to fetch', { exact: true }).waitFor()
    assert.equal(drop, false)
  }
  const submit = async (name, status = 200) => {
    const [response] = await Promise.all([page.waitForResponse('**/api/action'), button(name).click()])
    assert.equal(response.status(), status)
    if (!response.ok()) {
      const { error } = await response.json()
      await page.getByText(error, { exact: true }).waitFor()
    }
  }
  const publish = () => page.evaluate((snapshot) => window.publish(snapshot), relay.snapshot())
  return {
    page,
    dialog,
    button,
    field,
    quick,
    lose,
    submit,
    publish,
    actions,
    turns,
    act,
    finish,
    saved: () => store.load()[0],
    snapshot: () => structuredClone(relay.snapshot().projects[0]),
  }
}

// The POST is committed. Hold only the refresh awaited by the real app so
// the developer can navigate before the submitting panel gets its receipt.
async function delayAssignment({ page, button }, title) {
  const gate = Promise.withResolvers()
  await page.route(
    '**/api/state',
    async (route) => {
      await gate.promise
      await route.fallback()
    },
    { times: 1 },
  )
  await Promise.all([page.waitForRequest('**/api/state'), button('Assign task').click()])
  return async () => {
    gate.resolve()
    await page.locator('main').getByText(title, { exact: true }).first().waitFor({ state: 'attached' })
  }
}

async function openReplyDraft({ quick, button, field }, title) {
  await quick('June')
  await button('New task from reply').click()
  await field('title').fill(title)
}

test('task and agent submissions survive lost receipts and navigation', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for task replay tests')
  }
  t.after(() => browser.close())
  const output = await workspaceBundle()
  const setup = (t, status) => fixture(t, browser, output, status)

  await t.test('Back and reopen preserves a lost assignment receipt key only for that draft', async (t) => {
    const f = await setup(t)
    const title = 'Check the contract'
    await openReplyDraft(f, title)
    await f.lose('Assign task')
    await f.publish()
    await f.button('Back').click()
    await f.button('New task from reply').click()
    assert.equal(await f.field('title').inputValue(), title)
    await f.submit('Assign task')
    await f.dialog.waitFor({ state: 'hidden' })
    assert.deepEqual(f.actions[1], f.actions[0])
    assert.equal(f.saved().tasks.length, 1)

    await openReplyDraft(f, title)
    await f.submit('Assign task')
    await f.dialog.waitFor({ state: 'hidden' })
    assert.notEqual(f.actions[2].key, f.actions[0].key)
    assert.equal(f.saved().tasks.length, 2)
  })

  await t.test('late success retires only the submitting form and its source draft', async (t) => {
    const f = await setup(t)
    const title = 'Check the contract'
    await openReplyDraft(f, title)
    const finish = await delayAssignment(f, title)
    await f.button('Open original reply').click()
    await f.button('New task from reply').click()
    await f.field('title').fill('Unsent follow-up')
    await finish()
    assert.equal(await f.field('title').inputValue(), 'Unsent follow-up')
    await f.button('Back').click()
    await f.button('Back').click()
    await f.button('New task from reply').click()
    assert.equal(await f.field('title').inputValue(), '')
    assert.equal(f.saved().tasks.length, 1)
  })

  await t.test('a newer edit to the same source survives an unmounted form’s success', async (t) => {
    const f = await setup(t)
    const title = 'Check the contract'
    await openReplyDraft(f, title)
    const finish = await delayAssignment(f, title)
    await f.button('Back').click()
    await f.button('New task from reply').click()
    await f.field('title').fill('Inspect the migration')
    await finish()
    await f.button('Back').click()
    await f.button('New task from reply').click()
    assert.equal(await f.field('title').inputValue(), 'Inspect the migration')
    await f.submit('Assign task')
    assert.notEqual(f.actions[0].key, f.actions[1].key)
    assert.equal(f.saved().tasks.length, 2)
  })

  async function pendingGitReview(f) {
    const { page, dialog, button, field, quick } = f
    await page.route('**/api/action', (route) => {
      const { type } = route.request().postDataJSON()
      const path = 'src/api.js'
      if (type === 'changes') {
        const files = [
          { path, status: 'untracked', staged: false, unstaged: true, additions: 1, deletions: 0 },
        ]
        return route.fulfill({ json: { result: { cwd: '/fixture/catalog', branch: 'main', files } } })
      }
      if (type === 'diff') {
        const diff = `diff --git a/${path} b/${path}\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,1 @@\n+const api = 1\n`
        return route.fulfill({ json: { result: { diff } } })
      }
      return route.fallback()
    })
    const git = async () => {
      await quick('June')
      await button('Git changes').click()
      await dialog.locator('.git-line.git-add').first().hover()
    }
    const draft = async () => {
      await dialog.getByRole('button', { name: /^Review\s*1$/ }).click()
      await button('Draft task').click()
      await field('confirmScope').check()
    }
    await git()
    await button('Comment on line 1').click()
    await dialog.getByLabel('Review comment').fill('First review')
    await button('Add to review').click()
    await draft()
    const finish = await delayAssignment(f, await field('title').inputValue())
    await button('Back').click()
    return { git, draft, finish }
  }

  await t.test('late Git task success clears unchanged comments on the open board', async (t) => {
    const f = await setup(t)
    const { finish } = await pendingGitReview(f)
    await finish()
    await f.dialog.getByText('No comments yet').waitFor()
    assert.ok(await f.button('Draft task').isDisabled())
  })

  await t.test('late Git task success never tears down an active comment editor', async (t) => {
    const f = await setup(t)
    const { finish, git, draft } = await pendingGitReview(f)
    await f.button('Edit comment').click()
    const comment = f.dialog.getByLabel('Review comment')
    await comment.fill('Still editing the review')
    await finish()
    assert.equal(await comment.inputValue(), 'Still editing the review')
    await f.button('Save comment').click()
    await f.button('Close Git changes').click()
    await git()
    await draft()
    assert.match(await f.field('context').inputValue(), /Still editing the review/)
  })

  await t.test('late Git task success keeps newer notes, normal success clears its own', async (t) => {
    const f = await setup(t)
    const { finish, git, draft } = await pendingGitReview(f)
    const { button, dialog, field } = f
    await button('Edit comment').click()
    await dialog.getByLabel('Review comment').fill('Revised review')
    await button('Save comment').click()
    await finish()
    await button('Close Git changes').click()

    await git()
    await draft()
    assert.match(await field('context').inputValue(), /Revised review/)
    await f.submit('Assign task')
    await dialog.waitFor({ state: 'hidden' })
    await git()
    await button('Review').click()
    await dialog.getByText('No comments yet').waitFor()
    assert.equal(f.saved().tasks.length, 2)
  })

  for (const edit of [false, true]) {
    await t.test(
      edit ? 'a context-only change creates a new task' : 'an unchanged assignment starts only one turn',
      async (t) => {
        const { page, dialog, field, lose, submit, publish, actions, saved, turns, act, finish } =
          await setup(t)
        const title = 'Review API contract'
        await page.getByTitle('New task', { exact: true }).click()
        await field('title').fill(title)
        await lose('Assign task')
        assert.deepEqual(
          saved().tasks.map((task) => task.id),
          [actions[0].key],
        )
        await publish()
        await page.locator('main').getByText(title, { exact: true }).first().waitFor({ state: 'attached' })
        assert.equal(await field('title').inputValue(), title)
        if (edit) await field('context').fill('Include refunds')
        await submit('Assign task')
        await dialog.waitFor({ state: 'hidden' })
        assert.equal(actions.length, 2)
        if (edit) {
          assert.notEqual(actions[0].key, actions[1].key)
          assert.deepEqual(
            saved()
              .tasks.map((task) => task.context)
              .sort(),
            ['', 'Include refunds'],
          )
        } else {
          assert.deepEqual(actions[1], actions[0])
          await act('pause', { paused: false })
          await finish('completed')
          assert.deepEqual(turns, ['fake-June'])
          assert.deepEqual(
            saved().tasks.map((task) => task.status),
            ['completed'],
          )
        }
      },
    )

    await t.test(
      edit
        ? 'renaming after receipt loss creates a different agent'
        : 'a retry opens the saved agent despite the name now being taken',
      async (t) => {
        const { page, dialog, quick, button, field, lose, submit, publish, actions, saved } = await setup(t)
        await quick('Add agent')
        const name = dialog.getByLabel('Agent name')
        await name.fill('Nova')
        await field('role').fill('Review')
        await lose('Create agent')
        assert.equal(saved().workers.find((w) => w.name === 'Nova')?.id, actions[0].key)
        await publish()
        await page
          .locator('main,aside')
          .getByText('Nova', { exact: true })
          .first()
          .waitFor({ state: 'attached' })
        assert.equal(await name.inputValue(), 'Nova')
        if (edit) await name.fill('Sol')
        await submit('Create agent')
        await dialog.getByLabel(edit ? 'Message Sol' : 'Message Nova', { exact: true }).waitFor()
        assert.equal(await button('Back').count(), 0)
        assert.equal(actions.length, 2)
        if (edit) assert.notEqual(actions[0].key, actions[1].key)
        else assert.deepEqual(actions[1], actions[0])
        assert.deepEqual(
          saved().workers.map((w) => w.name),
          edit ? ['June', 'Vega', 'Nova', 'Sol'] : ['June', 'Vega', 'Nova'],
        )
      },
    )
  }

  await t.test('Back from the delegation receipt returns to the original Tasks tab', async (t) => {
    const { dialog, quick, button, field, submit, actions, saved, turns } = await setup(t, 'working')
    const [parent] = saved().tasks
    await quick('June')
    await button('Tasks').click()
    await dialog.getByRole('button', { name: /Migration rollout/ }).click()
    await button('Delegate task').click()
    await field('title').fill('Review schema')
    await submit('Delegate task')
    await dialog.getByRole('button', { name: /Review schema/ }).waitFor()
    await button('Back').click()
    await button('Tasks').waitFor()
    await dialog.getByRole('button', { name: /Migration rollout/ }).waitFor()
    assert.equal(await field('title').count(), 0)
    assert.equal(actions.length, 1)
    assert.equal(actions[0].parent, parent.id)
    assert.equal(actions[0].expectedParentAttempt, parent.attempts.at(-1).id)
    assert.deepEqual(turns, ['fake-June', 'fake-Vega'])
    assert.deepEqual(
      saved()
        .tasks.filter((task) => task.parent === parent.id)
        .map((task) => task.title),
      ['Review schema'],
    )
  })

  await t.test(
    'a resumed lead cannot inherit an open delegation form from the previous attempt',
    async (t) => {
      const { quick, dialog, button, field, act, turns, publish, finish, saved, submit, actions } =
        await setup(t, 'working')
      const [parent] = saved().tasks
      await quick(parentTitle)
      await button('Delegate task').click()
      await field('title').fill('Review schema')
      await act('interrupt', { worker: parent.worker })
      await publish()
      const notice = dialog.getByRole('alert').filter({ hasText: /lead’s turn/ })
      await notice.waitFor()
      assert.ok(await button('Delegate task').isDisabled())
      await finish('interrupted')
      await act('resume', { id: parent.id })
      await flush()
      await publish()
      const [resumed] = saved().tasks
      assert.notEqual(resumed.attempts.at(-1).id, parent.attempts.at(-1).id)
      await notice.waitFor()
      assert.ok(await button('Delegate task').isDisabled())
      assert.equal(await field('title').inputValue(), 'Review schema')
      await button('Back').click()
      await button('Delegate task').click()
      await field('title').fill('Review after restart')
      await submit('Delegate task')
      assert.equal(actions[0].expectedParentAttempt, resumed.attempts.at(-1).id)
      assert.deepEqual(turns, ['fake-June', 'fake-June', 'fake-Vega'])
    },
  )

  await t.test(
    'a stop preceding a live update rejects the stale delegate form and hides delegation',
    async (t) => {
      const { quick, dialog, button, field, act, submit, publish, saved, turns } = await setup(t, 'working')
      const [parent] = saved().tasks
      await quick(parentTitle)
      await button('Delegate task').click()
      await field('title').fill('Review schema')
      await act('cancel', { id: parent.id })
      await submit('Delegate task', 400)
      await publish()
      await dialog
        .getByRole('alert')
        .filter({ hasText: /lead’s turn/ })
        .waitFor()
      await button('Back').click()
      await dialog.getByRole('heading', { name: parentTitle }).waitFor()
      assert.equal(await button('Delegate task').count(), 0)
      assert.equal(saved().tasks.length, 1)
      assert.deepEqual(turns, ['fake-June'])
    },
  )

  await t.test('Resume requires a fresh view after a context-only edit', async (t) => {
    const { page, quick, dialog, button, act, submit, actions, turns, publish, snapshot, saved } =
      await setup(t, 'interrupted')
    const [old] = snapshot().tasks
    await quick(parentTitle)
    const context = 'Include a rollback plan'
    await act('editTask', { id: old.id, worker: old.worker, title: old.title, context })
    assert.notEqual(snapshot().tasks[0].assignmentVersion, old.assignmentVersion)
    await submit('Resume', 400)
    assert.equal(actions[0].expectedAssignmentVersion, old.assignmentVersion)
    assert.equal(saved().tasks[0].status, 'interrupted')
    assert.ok(saved().issues.some((issue) => issue.task === old.id && !issue.closed))
    assert.equal(turns.length, 1)
    await publish()
    await dialog.getByText(context, { exact: true }).waitFor()
    // A retry must be available while the rejection is still on screen,
    // without clicking through the warning or waiting for its timeout.
    const resume = button('Resume')
    for (const viewport of [
      { width: 390, height: 844 },
      { width: 1366, height: 768 },
    ]) {
      await page.setViewportSize(viewport)
      await resume.scrollIntoViewIfNeeded()
      assert.ok(await page.locator('.toast').isVisible())
      assert.ok(
        await resume.evaluate((button) => {
          const { x, y, width, height } = button.getBoundingClientRect()
          return button.contains(document.elementFromPoint(x + width / 2, y + height / 2))
        }),
        'Resume is reachable at ' + viewport.width,
      )
    }
    await submit('Resume')
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(actions[1].expectedAssignmentVersion, snapshot().tasks[0].assignmentVersion)
    assert.equal(turns.length, 2)
  })

  await t.test('a lost Resume receipt cannot resume a newer interrupted attempt', async (t) => {
    const { quick, lose, submit, actions, turns, finish, saved, snapshot } = await setup(t, 'interrupted')
    const [old] = snapshot().tasks
    await quick(parentTitle)
    await lose('Resume')
    await finish('interrupted')
    const [current] = snapshot().tasks
    assert.equal(current.assignmentVersion, old.assignmentVersion)
    assert.notEqual(current.attempts.at(-1).id, old.attempts.at(-1).id)
    await submit('Resume', 400)
    assert.equal(actions[1].expectedAttemptId, old.attempts.at(-1).id)
    assert.equal(saved().tasks[0].status, 'interrupted')
    assert.ok(saved().issues.some((issue) => issue.task === old.id && !issue.closed))
    assert.equal(turns.length, 2)
  })
})
