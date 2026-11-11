// Production companion UI on loopback, simulated status, notification and decision responses.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { companion } from './helpers/phone.mjs'

test('phone groups checked results across projects, alerts focus only and skipping retires the old ticket', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const { origin } = await companion(t, { projects: [] })
  const page = await browser.newPage({ viewport: { width: 320, height: 600 }, hasTouch: true })
  page.setDefaultTimeout(4500)
  const errors = []
  page.on('pageerror', (err) => errors.push(err.message))
  await page.addInitScript(() => {
    window.Notification = class {
      static permission = 'granted'
      constructor(title, { body }) {
        window.notice = this
        window.banner = [title, body]
      }
      close() {
        window.dismissed = true
      }
    }
  })
  const project = (name, reviews) => ({ name, reviews, active: 1, attention: reviews.length, paused: false })
  const projects = [project('Shop', ['a']), project('Docs', [])]
  const requests = []
  const views = []
  await page.route('**/*', (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== origin) return route.abort()
    if (request.method() === 'GET') return route.continue()
    if (url.pathname === '/pair')
      return route.fulfill({ json: { token: 'fixture', expires: Date.now() + 900000 } })
    if (url.pathname === '/status') return route.fulfill({ json: { projects } })
    if (url.pathname === '/disconnect') return route.fulfill({ json: {} })
    const body = request.postDataJSON()
    requests.push([url.pathname, body])
    if (url.pathname === '/inspect') {
      const owner = projects.find((p) => p.reviews.includes(body.id))
      if (!owner) return route.fulfill({ status: 409 })
      views.push(body.id)
      return route.fulfill({
        json: {
          ticket: 'ticket-' + body.id,
          card: {
            kind: 'review',
            project: owner.name,
            task: 'Same title',
            worker: 'Sam',
            result: 'Report ' + body.id,
            check: 'Local check',
            checkedAt: 1,
            branch: 'main',
            revision: 'a'.repeat(40),
          },
        },
      })
    }
    if (url.pathname === '/confirm') {
      projects[1].reviews = []
      return route.fulfill({ json: {} })
    }
    return route.abort()
  })
  const tap = (name) => page.getByRole('button', { name, exact: true }).tap()
  const refresh = async () => {
    await tap('Refresh')
    await page.waitForFunction(() => !document.querySelector('#refresh').disabled)
  }
  await page.goto(origin)
  await page.getByLabel('One-time code').fill('fixture')
  await tap('Pair for 15 minutes')
  await tap('Enable alerts')
  projects[1] = project('Docs', ['b'])
  await refresh()
  await page.getByText('2 of 2 unopened this session').waitFor()
  assert.deepEqual(await page.evaluate(() => window.banner), ['Relay', 'Review pending work in Relay.'])
  await page.evaluate(() => window.notice.onclick())
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-description')), 'Docs')
  assert.deepEqual(requests, [])
  await page.locator('#results button').first().tap()
  await page.getByText('Report a').waitFor()
  await page.evaluate(() => window.notice.onclick())
  await tap('Next unopened result · Docs')
  await page.getByText('Report b').waitFor()
  assert.deepEqual(views, ['a', 'b'])
  assert.deepEqual(
    requests.map(([path]) => path),
    ['/inspect', '/inspect'],
  )
  await tap('Accept checked result')
  await page.getByText('0 of 1 unopened this session').waitFor()
  assert.deepEqual(requests.at(-1), ['/confirm', { ticket: 'ticket-b' }])
  assert.equal(await page.locator('#details').innerText(), '')
  projects[0] = project('Shop', ['replacement', 'stale'])
  await refresh()
  await page.getByText('2 of 2 unopened this session').waitFor()
  assert.equal(await page.evaluate(() => document.body.scrollWidth), 320)
  await tap('Review result 1')
  await page.getByText('Report replacement').waitFor()
  projects[0].reviews.pop()
  await tap('Next unopened result 2 · Shop')
  await page.getByText(/Review unavailable/).waitFor()
  assert.equal(await page.locator('#details').innerText(), '')
  assert.equal(await page.locator('#confirm').isVisible(), false)
  assert.equal(requests.filter(([path]) => path === '/confirm').length, 1)
  await tap('Disconnect')
  await page.getByRole('heading', { name: 'Pair this device' }).waitFor()
  assert.equal(await page.locator('#results button').count(), 0)
  assert.equal(await page.evaluate(() => window.notice.onclick), null)
  assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0)
  assert.deepEqual(errors, [])
})
