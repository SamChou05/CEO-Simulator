import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { chromium } from 'playwright'
import { isolated } from './helpers/codex-loopback.mjs'
import { button, poll } from './helpers/loopback-host.mjs'
import { relayServer } from './helpers/relay-server.mjs'
import { fresh } from './helpers/weekly-report.mjs'

const north = 'Juniper North'
const south = 'Cedar South'
const card = (page, id) => page.getByRole('article').and(page.locator('[data-job="' + id + '"]'))
const heading = (page, id) => card(page, id).getByRole('heading', { level: 3 })
const history = (page) => page.getByRole('region', { name: 'Run history', exact: true })

async function fixture(t) {
  const relay = relayServer('automation-target', { built: true })
  let browser
  t.after(() => relay.cleanup(browser))
  const { root, c, requests } = await isolated(t, () => assert.fail('A future schedule ran during review'))
  const stopped = once(c.proc, 'exit')
  c.close()
  await stopped
  Object.assign(relay.env, { CODEX_BIN: 'codex', CODEX_HOME: root })
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'OPENAI_BASE_URL'])
    relay.env[key] = process.env[key]
  const url = await relay.start()
  await poll(async () => (await relay.state()).signedIn, 'loopback account')
  browser = await chromium.launch()
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  context.setDefaultTimeout(7500)
  await context.route('**/*', (route) =>
    route
      .request()
      .url()
      .startsWith(url + '/')
      ? route.continue()
      : route.abort(),
  )
  t.after(() => assert.equal(requests.length, 0))
  const receipt = (page, action) =>
    page.waitForResponse(
      (r) => r.url() === url + '/api/desks/automations' && r.request().postDataJSON().action === action,
    )
  async function prepare(client, first = false) {
    const page = await context.newPage()
    await page.goto(url + (first ? '/#start' : '/'))
    if (first) {
      await button(page, 'Writing routine').click()
      await page.getByRole('button', { name: /^Client update/ }).click()
      await button(page, 'Create workspace').click()
    }
    await button(page, 'Automations').click()
    const values = [client, ...fresh.slice(1)]
    for (const [i, value] of values.entries())
      await page.locator('.automation-fresh textarea').nth(i).fill(value)
    await page.getByLabel('Next run', { exact: true }).fill('2099-02-09T10:00')
    return page
  }
  async function approve(page) {
    const [response] = await Promise.all([
      receipt(page, 'schedule'),
      button(page, 'Approve weekly schedule').click(),
    ])
    assert.equal(response.status(), 200)
    const { id } = response.request().postDataJSON()
    await card(page, id).waitFor()
    return id
  }
  const a = await prepare(north, true)
  const first = await approve(a)
  const b = await prepare(south)
  await card(b, first).waitFor()
  async function approvePeer() {
    const second = await approve(b)
    assert.notEqual(first, second)
    // Observe the real two-second poll in the original window.
    await card(a, second).waitFor()
    return second
  }
  return { a, first, approvePeer, receipt }
}

test('a peer approval cannot redirect Disable under a stationary pointer', async (t) => {
  const { a, first, approvePeer, receipt } = await fixture(t)
  await button(a, 'Run history').click()
  await card(a, first).scrollIntoViewIfNeeded()
  const disable = button(card(a, first), 'Disable')
  await disable.hover()
  const { x, y, width, height } = await disable.boundingBox()
  const point = [x + width / 2, y + height / 2]
  const hovered = () =>
    a.evaluate(([x, y]) => {
      const button = document.elementFromPoint(x, y)?.closest('button')
      return { label: button?.innerText, id: button?.closest('article')?.dataset.job }
    }, point)
  const intended = { label: 'Disable', id: first }
  assert.deepEqual(await hovered(), intended)
  const second = await approvePeer()
  const after = await hovered()
  assert.equal(after.label, 'Disable', 'Polling moved the hovered control')
  // A locator click would follow the moved button and conceal the regression.
  const [response] = await Promise.all([receipt(a, 'disable'), a.mouse.click(...point)])
  assert.equal(response.status(), 200)
  const { jobs } = (await response.json()).result
  const job = (id) => jobs.find((entry) => entry.id === id)
  assert.deepEqual(
    {
      hovered: after,
      disabled: response.request().postDataJSON().id,
      first: job(first).status,
      second: job(second).status,
    },
    { hovered: intended, disabled: first, first: 'disabled', second: 'scheduled' },
  )
  assert.deepEqual(job(first).plan.inputs, [])
  assert.deepEqual(job(second).plan.inputs, [south, ...fresh.slice(1)])
  await card(a, first).getByText('Disabled', { exact: true }).waitFor()
  await card(a, second).getByText('Scheduled', { exact: true }).waitFor()
})

test('same-time schedules have stable, distinct article names and private pending inputs', async (t) => {
  const { a, first, approvePeer } = await fixture(t)
  const original = await heading(a, first).innerText()
  const second = await approvePeer()
  const labels = await Promise.all([first, second].map((id) => heading(a, id).innerText()))
  await t.test('visible short references identify the same jobs after polling and reload', async () => {
    assert.equal(labels[0], original)
    assert.notEqual(labels[0], labels[1])
    for (const [i, id] of [first, second].entries()) {
      const label = labels[i]
      assert.ok(
        label.match(/[a-f0-9]{4,12}/gi)?.some((part) => id.includes(part.toLowerCase())),
        label,
      )
      assert.ok(!label.includes(id))
      assert.equal(
        await history(a).getByRole('article', { name: label, exact: true }).getAttribute('data-job'),
        id,
      )
    }
    await a.reload()
    await button(a, 'Automations').click()
    assert.deepEqual(await Promise.all([first, second].map((id) => heading(a, id).innerText())), labels)
  })
  await t.test('each disclosure reveals only its own approved inputs', async () => {
    const hidden = async () => {
      assert.doesNotMatch(await history(a).innerText(), /Juniper North|Cedar South|82 proofs/)
      assert.doesNotMatch(await history(a).ariaSnapshot(), /Juniper North|Cedar South|82 proofs/)
    }
    await hidden()
    for (const [id, client, excluded] of [
      [first, north, south],
      [second, south, north],
    ]) {
      const details = card(a, id)
        .locator('details')
        .filter({ has: a.locator('summary', { hasText: /^Approved inputs$/ }) })
      assert.equal(await details.count(), 1)
      assert.equal(await details.getAttribute('open'), null)
      await details.locator('summary').click()
      for (const value of [client, ...fresh.slice(1)])
        await details.getByText(value, { exact: true }).waitFor()
      assert.ok(!(await history(a).innerText()).includes(excluded))
      await details.locator('summary').click()
      await hidden()
    }
  })
})
