import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { chromium } from 'playwright'
import { Coordinator } from '../server/coordinator.mjs'
import { makeProject, Store } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

function seed() {
  const p = makeProject('Forms', '/fixture/forms', 'main')
  p.workers = ['Ada', 'Bo', 'Kay'].map((name, skin) => ({
    id: name,
    name,
    role: 'Developer',
    skin,
    lead: !skin,
    chat: [],
  }))
  const proposal = {
    id: 'proposal',
    worker: 'Ada',
    attempt: 'turn',
    at: 1,
    goal: 'Test form',
    steps: [
      {
        id: 'audit',
        title: 'Check keyboard navigation',
        worker: 'Bo',
        context: 'Check validation errors',
        expected: 'Test report',
        files: 'form.ts',
        review: true,
        deps: [],
        codeDeps: [],
      },
    ],
    specialist: {
      stage: 'audit',
      name: 'Lina',
      role: 'Tester',
      reason: 'Accessibility review',
      instructions: 'Check focus.',
    },
  }
  p.tasks.push({
    id: 'plan',
    worker: 'Ada',
    title: 'Plan new form',
    planOnly: true,
    status: 'blocked',
    review: true,
    deps: [],
    attempts: [{ id: 'turn', worker: 'Ada', status: 'completed', turn: 'planned', planning: true }],
    proposal,
  })
  p.issues.push({
    id: 'review',
    task: 'plan',
    worker: 'Ada',
    kind: 'review',
    title: 'Review form proposal',
    proposalId: proposal.id,
  })
  return p
}

test('specialist response races in the mission editor', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (e) {
    if (!e.message.includes("Executable doesn't exist")) throw e
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const output = await workspaceBundle()

  async function fixture(t) {
    const db = new Store(':memory:')
    db.save(seed())
    const rpc = t.mock.fn(() => {
      throw Error('Unexpected request')
    })
    const app = new Coordinator(
      db,
      Object.assign(new EventEmitter(), { online: true, signedIn: true, rpc }),
      undefined,
      {
        observeCheckout: () => ({ branch: 'main', dirty: false }),
        prepareWorktree: async () => {
          throw Error('Cannot prepare /fixture/private/path')
        },
      },
    )
    const page = await browser.newPage({ offline: true, viewport: { width: 1366, height: 900 } })
    const gate = Promise.withResolvers()
    const errors = [],
      posts = []
    t.after(async () => {
      gate.resolve()
      await page.close()
      db.close()
      assert.deepEqual(errors, [])
      assert.equal(rpc.mock.callCount(), 0)
    })
    page.setDefaultTimeout(4000)
    page.on('pageerror', (e) => errors.push(e.message))
    await page.route('https://relay.invalid/**', async (route) => {
      const request = route.request()
      const path = new URL(request.url()).pathname
      if (path === '/')
        return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
      if (path === '/api/state') return route.fulfill({ json: app.snapshot() })
      if (path !== '/api/action') return route.fulfill({ status: 204 })
      const a = request.postDataJSON()
      if (a.type !== 'history') posts.push(a.type)
      if (!['worker', 'history'].includes(a.type)) return route.abort()
      try {
        const result = await app.action(a)
        if (a.type === 'worker') await gate.promise
        return route.fulfill({ json: { result } })
      } catch (error) {
        return route.fulfill({ status: 400, json: { error: error.message } })
      }
    })
    await page.addInitScript(() => {
      window.EventSource = class {
        constructor() {
          window.publish = (s) => this.onmessage({ data: JSON.stringify(s) })
        }
        close() {}
      }
    })
    await page.goto('https://relay.invalid/')
    await page.addStyleTag({ content: output('.css') })
    await page.addScriptTag({ content: output('.js') })
    await page.waitForFunction(() => !!window.publish)
    const publish = () => page.evaluate((s) => window.publish(s), app.snapshot())
    await publish()
    const modal = page.getByRole('dialog')
    const button = (name) => modal.getByRole('button', { name, exact: true })
    await page
      .getByRole('navigation')
      .getByRole('button', { name: /^Inbox/ })
      .click()
    await page.locator('.decision-row').filter({ hasText: 'Review form proposal' }).click()
    await button('Edit and launch…').click()
    await button('Review specialist').click()
    const slot = 'relay:missions:proposal:' + JSON.stringify([app.projects[0].id, 'plan', 'proposal'])
    return {
      page,
      button,
      publish,
      release: gate.resolve,
      posts,
      project: app.projects[0],
      owner: modal.locator('[name=worker]'),
      draft: () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), slot),
      saved: () => db.load()[0],
    }
  }

  await t.test(
    'choosing Kay before Lina’s receipt preserves the exact edited revision and allows explicit recovery',
    async (t) => {
      const { button, owner, page, posts, draft, saved, release } = await fixture(t)
      const posted = page.waitForRequest(
        (r) => r.url().endsWith('/api/action') && r.postDataJSON().type === 'worker',
      )
      await button('Create and select').click()
      await posted
      await owner.selectOption('Kay')
      const edited = await draft()
      assert.equal(edited.steps[0].worker, 'Kay')
      release()
      await page.getByText(/The plan changed.*choose its owner again/).waitFor()
      assert.equal(await owner.inputValue(), 'Kay')
      assert.deepEqual(await draft(), edited)
      const created = saved().workers.find((w) => w.specialistFor)
      assert.equal(created.name, 'Lina')
      await button('Use in draft').click()
      assert.equal((await draft()).steps[0].worker, created.id)
      assert.deepEqual(posts, ['worker'])
      assert.equal(saved().tasks.length, 1)
    },
  )

  await t.test(
    'review follows draft edits without losing the profile or rewriting the proposal',
    async (t) => {
      const { button, page, posts, saved } = await fixture(t)
      const review = page.locator('.ms-specialist')
      await review.getByLabel('Agent name').fill('Kyra')
      const before = saved().tasks[0].proposal.steps[0]
      const fields = {
        title: 'Inspect focus',
        files: 'keyboard.ts',
        expected: 'A tab sequence',
        context: 'Test on mobile',
      }
      for (const [field, value] of Object.entries(fields)) {
        await page.locator('.ms-editor [name=' + field + ']').fill(value)
        assert.ok((await review.locator('dl').innerText()).includes(value))
      }
      assert.equal(await review.getByLabel('Agent name').inputValue(), 'Kyra')
      await button('Skip').click()
      assert.deepEqual(posts, [])
      assert.equal(saved().workers.length, 3)
      assert.deepEqual(saved().tasks[0].proposal.steps[0], before)
    },
  )

  await t.test('an unchanged draft still selects the confirmed ID without launching', async (t) => {
    const { button, page, posts, draft, saved, release } = await fixture(t)
    release()
    await button('Create and select').click()
    await button('Use in draft').waitFor()
    const worker = saved().workers.find((w) => w.specialistFor)
    await page.waitForFunction((id) => document.querySelector('[name=worker]').value === id, worker.id)
    assert.equal((await draft()).steps[0].worker, worker.id)
    assert.deepEqual(posts, ['worker'])
    assert.equal(saved().tasks.length, 1)
  })

  await t.test('the specialist panel keeps private checkout errors out of rejection guidance', async (t) => {
    const { button, page, posts } = await fixture(t)
    const panel = page.locator('.ms-specialist')
    await panel.getByLabel('Checkout', { exact: true }).selectOption('isolated')
    await button('Create and select').click()
    const alert = await panel.getByRole('alert').innerText()
    assert.match(alert, /rejected.*checkout/)
    assert.doesNotMatch(alert, /fixture|private|retry/i)
    assert.doesNotMatch(await page.locator('body').innerText(), /fixture\/private\/path/)
    assert.deepEqual(posts, ['worker'])
  })

  await t.test('an original owner archived on the server gives an actionable rejection', async (t) => {
    const { button, page, project, posts, publish, saved } = await fixture(t)
    project.workers.find((w) => w.id === 'Bo').archived = true
    await button('Create and select').click()
    const alert = page.locator('.ms-specialist [role=alert]')
    assert.match(await alert.innerText(), /original stage owner/)
    assert.doesNotMatch(await alert.innerText(), /retry|not confirmed|wasn’t confirmed/i)
    await publish()
    await page
      .locator('.ms-specialist')
      .getByText(/original stage owner is unavailable/)
      .waitFor()
    assert.ok(await button('Create and select').isDisabled())
    assert.equal(saved().workers.length, 3)
    assert.deepEqual(posts, ['worker'])
  })
})
