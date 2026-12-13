import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import test from 'node:test'
import { loginHost } from './helpers/login-host.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

test(
  'A reported login change survives Relay restart until the current profile review is confirmed',
  { timeout: 40000 },
  async (t) => {
    const host = loginHost(t, 'login-review')
    const { boot, call, login, trace, state, waitForTurn } = host
    const { id: accountId } = await boot()
    const project = await call('open', { cwd: temporaryRepository(t) })
    const act = (type, data) => call(type, { project, ...data })
    const current = () => host.projectState(project)
    const worker = await act('worker', { name: 'Reviewer', role: 'Developer', accountId })
    const other = await act('worker', { name: 'Independent', role: 'Developer' })
    await act('pauseWorker', { worker, paused: true, expectedRevision: 0 })
    const task = await act('task', { worker, title: 'Held assignment' })
    login('replacement')
    await call('reconnect')
    const changed = (await state()).accounts[1]
    assert.equal(changed.accountChanged, true)
    assert.equal(changed.loginReview, undefined)
    await act('pauseWorker', { worker, paused: false, expectedRevision: 1 })
    const held = async () => {
      const p = await current()
      assert.equal(trace(), '')
      assert.doesNotMatch(JSON.stringify(p), /loginReview|accountChanged|synthetic\.invalid/)
      assert.equal(p.tasks.find((x) => x.id === task).status, 'queued')
      assert.ok(!p.workers.find((x) => x.id === worker).codex)
    }
    await held()
    const first = await boot()
    await call('reconnect')
    const independent = await act('task', { worker: other, title: 'Independent work' })
    await waitForTurn(project, independent)
    await held()
    assert.equal(first.accountChanged, true)
    assert.ok(typeof first.loginReview === 'string' && first.loginReview.length)
    const second = await boot()
    assert.ok(second.loginReview && second.loginReview !== first.loginReview)
    const confirm = (accountId, expectedLoginReview) =>
      call('confirmLogin', { accountId, expectedLoginReview, project })
    const { url } = host
    const browser = await chromium.launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 1366, height: 900 } })
    page.setDefaultTimeout(5000)
    const errors = [],
      actions = []
    page.on('pageerror', (err) => errors.push(err.message))
    await page.route('**/*', (route) => {
      const req = route.request()
      if (new URL(req.url()).origin !== url) return route.abort()
      if (req.url() === url + '/api/action') actions.push(req.postDataJSON())
      return route.continue()
    })
    const button = (name) => page.getByRole('button', { name, exact: true })
    const settings = async () => {
      await page.locator('.side-bottom').getByText('Settings', { exact: true }).click()
      await button('Connection').click()
    }
    await page.goto(url)
    const reviewAccount = button('Review account')
    await reviewAccount.press('Enter')
    const open = button('Review sign-in for Work')
    await open.click()
    const confirmButton = button('Confirm sign-in')
    assert.ok(await confirmButton.isDisabled())
    await button('Cancel').click()
    login('original')
    const response = (type) =>
      page.waitForResponse((r) => r.url() === url + '/api/action' && r.request().postDataJSON().type === type)
    const refreshed = response('reconnect')
    await button('Refresh all').click()
    assert.equal((await refreshed).status(), 200)
    await assert.rejects(confirm(accountId, first.loginReview))
    await assert.rejects(confirm('default', second.loginReview))
    await held()
    const review = (await state()).accounts[1]
    assert.equal(review.accountChanged, true)
    assert.ok(review.loginReview)
    await open.press('Enter')
    const checkbox = page.getByRole('checkbox', { name: /I checked that Work/ })
    await checkbox.press('Space')
    assert.ok(await checkbox.isChecked())
    await held()
    const submitted = response('confirmLogin')
    await confirmButton.press('Enter')
    const result = await submitted
    assert.equal(result.status(), 200, await result.text())
    await open.waitFor({ state: 'detached' })
    await reviewAccount.waitFor({ state: 'detached' })
    await page.getByRole('heading', { name: 'Connection', exact: true }).waitFor()
    assert.equal(await page.locator('.pref-login-review').count(), 0)
    const posts = actions.filter((x) => x.type === 'confirmLogin')
    assert.equal(posts.length, 1)
    assert.equal(posts[0].accountId, accountId)
    assert.equal(posts[0].expectedLoginReview, review.loginReview)
    assert.ok(posts[0].key)
    assert.equal(posts[0].project, project)
    await waitForTurn(project, task)
    await call('reconnect')
    const restored = (await state()).accounts[1]
    assert.equal(restored.loginReview, undefined)
    assert.equal(restored.accountChanged, undefined)
    assert.deepEqual(
      trace()
        .trim()
        .split('\n')
        .filter((x) => x.endsWith('turn/start')),
      ['original turn/start'],
    )
    assert.doesNotMatch(trace(), /replacement/)
    await page.reload()
    await settings()
    assert.equal(await page.locator('.pref-login-review').count(), 0)
    assert.equal((await current()).tasks.find((x) => x.id === task).attempts.length, 1)
    assert.equal(host.independentTrace().match(/independent turn\/start/g)?.length, 1)
    assert.deepEqual(errors, [])
    const records = JSON.stringify([await current(), await act('history')])
    assert.doesNotMatch(records, /synthetic\.invalid|loginReview|accountChanged/)
    assert.ok(!records.includes(review.loginReview))
  },
)
