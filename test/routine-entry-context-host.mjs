// Production Relay + a persistent Chromium profile. Only the provider is scripted.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const button = (root, name) => root.getByRole('button', { name, exact: typeof name === 'string' })
const field = (page, name) => page.getByRole('textbox', { name, exact: true })
const dialog = (page, name) => page.getByRole('dialog', { name, exact: true })
const report = { title: 'Kite delivery', output: 'Seven crates arrive on Monday.' }
const progress = 'Progress this week'
const corrected = 'Correction — 23 crates on Wednesday.'
const prior = 'Other client in progress'

async function setup(t) {
  const relay = relayServer('entry-context', { built: !process.argv.includes('--dev') })
  let context, provider
  const requests = []
  const errors = []
  t.after(async () => {
    await relay.cleanup(context)
    assert.deepEqual(errors, [])
  })
  const url = await relay.start()
  async function launch() {
    context = await chromium.launchPersistentContext(join(relay.home, 'profile'), {
      viewport: { width: 1152, height: 720 },
    })
    context.setDefaultTimeout(6000)
    context.on('weberror', (event) => errors.push(event.error().message))
    await context.route('**/*', (route) =>
      new URL(route.request().url()).origin === url ? route.continue() : route.abort(),
    )
    await context.route(url + '/api/desks/routine-assist', (route) => {
      const body = route.request().postDataJSON()
      requests.push(body)
      const next = provider
      provider = undefined
      if (!next) return route.abort()
      next.resolve(route)
    })
    return context.pages()[0] ?? (await context.newPage())
  }
  async function request(page) {
    const incoming = Promise.withResolvers()
    provider = incoming
    await button(page, 'Draft with Codex').press('Enter')
    await button(page, 'Cancel draft').waitFor()
    return incoming.promise
  }
  async function restart() {
    await context.close()
    await relay.stop()
    assert.equal(await relay.start(), url)
    const page = await launch()
    await page.goto(url)
    await button(page, 'Review draft: ' + prior).waitFor()
    return page
  }
  const page = await launch()
  await page.goto(url + '/#start')
  await button(page, 'Writing routine').click()
  await button(page, /^Client update/).click()
  await button(page, 'Create workspace').click()
  await field(page, 'Client and project').fill('Kite')
  await field(page, progress).fill('Private earlier shipment')
  await field(page, 'Entry title').fill('First shipment')
  await field(page, 'Output').fill('Original report')
  await button(page, 'Save entry').click()
  await button(page, 'Open First shipment').waitFor()
  await button(page, 'Clear for next').click()
  await field(page, 'Client and project').fill('Other customer')
  await field(page, 'Entry title').fill(prior)
  await field(page, 'Output').fill('Private pricing notes')
  await button(page, 'Start next entry from First shipment').click()
  const start = dialog(page, 'Start next entry')
  await start.getByRole('checkbox', { name: 'Reuse Client and project' }).check()
  await button(start, 'Start draft').click()
  await start.waitFor({ state: 'hidden' })
  assert.equal(await field(page, progress).inputValue(), '')
  await field(page, progress).fill('7 crates Monday')
  return { page, request, restart, requests }
}

async function reopen(page, name) {
  await button(page, 'Review draft: ' + name).click()
  await button(dialog(page, 'Review browser draft'), 'Reopen draft').press('Enter')
}

test('failed and canceled requests do not follow another recovered report', { timeout: 30000 }, async (t) => {
  const { page, request, requests } = await setup(t)
  await field(page, 'Entry title').fill('Kite draft')
  const failed = await request(page)
  await button(page, 'Review draft: ' + prior).click()
  const resume = button(dialog(page, 'Review browser draft'), 'Reopen draft')
  assert.ok(await resume.isDisabled())
  await failed.fulfill({ status: 503, json: { error: 'Draft failed. Try again.' } })
  await page.locator('.routine-assist [role=alert]').waitFor()
  await resume.press('Enter')
  assert.equal(await field(page, 'Output').inputValue(), 'Private pricing notes')
  assert.equal(await page.locator('.routine-assist [role=alert]').count(), 0)

  await reopen(page, 'Kite draft')
  const delayed = await request(page)
  await button(page, 'Cancel draft').click()
  await page.getByText('Draft request canceled.').waitFor()
  await reopen(page, prior)
  await delayed.fulfill({ json: { result: report } })
  assert.equal(await page.getByText('Draft request canceled.').count(), 0)
  assert.equal(await page.getByRole('region', { name: 'Codex draft' }).count(), 0)
  assert.equal(await field(page, 'Entry title').inputValue(), prior)
  assert.equal(await field(page, 'Output').inputValue(), 'Private pricing notes')
  assert.deepEqual(
    requests.map((r) => r.inputs),
    Array(2).fill(['Kite', '7 crates Monday', '', '']),
  )
})

test(
  'earlier inputs require explicit confirmation even with blank writing, and both drafts survive restart',
  { timeout: 30000 },
  async (t) => {
    const { page, request, restart, requests } = await setup(t)
    const delayed = await request(page)
    await field(page, progress).fill(corrected)
    await delayed.fulfill({ json: { result: report } })
    await button(page, 'Use draft').press('Enter')
    const confirm = dialog(page, 'Use earlier draft?')
    await confirm.waitFor()
    assert.match(await confirm.innerText(), /inputs have changed/)
    assert.ok(await button(confirm, 'Cancel').evaluate((el) => el === document.activeElement))
    await page.keyboard.press('Enter')
    assert.equal(await field(page, 'Entry title').inputValue(), '')
    assert.equal(await field(page, 'Output').inputValue(), '')
    assert.equal(await field(page, progress).inputValue(), corrected)
    await button(page, 'Use draft').press('Enter')
    await button(confirm, 'Use earlier draft').press('Enter')
    assert.equal(await field(page, 'Output').inputValue(), report.output)
    assert.equal(await field(page, progress).inputValue(), corrected)
    const again = await restart()
    await reopen(again, report.title)
    assert.equal(await field(again, 'Output').inputValue(), report.output)
    assert.equal(await field(again, progress).inputValue(), corrected)
    await reopen(again, prior)
    assert.equal(await field(again, 'Output').inputValue(), 'Private pricing notes')
    assert.deepEqual(
      requests.map((r) => r.inputs),
      [['Kite', '7 crates Monday', '', '']],
    )
  },
)

test(
  'interruption preserves edits made during a request and retry sends only the recovered inputs',
  { timeout: 30000 },
  async (t) => {
    const { page, request, restart, requests } = await setup(t)
    await field(page, 'Entry title').fill('Kite draft')
    await request(page)
    await field(page, progress).fill(corrected)
    await field(page, 'Output').fill('Awaiting confirmation')
    const again = await restart()
    await reopen(again, 'Kite draft')
    assert.equal(await field(again, progress).inputValue(), corrected)
    assert.equal(await field(again, 'Output').inputValue(), 'Awaiting confirmation')
    assert.equal(requests.length, 1)
    const retry = await request(again)
    await retry.fulfill({ json: { result: { title: 'Kite revision', output: '23 crates on Wednesday.' } } })
    await button(again, 'Use draft').click()
    const replace = dialog(again, 'Replace title and output?')
    assert.doesNotMatch(await replace.innerText(), /inputs have changed/)
    await button(replace, 'Replace with draft').click()
    assert.equal(await field(again, 'Output').inputValue(), '23 crates on Wednesday.')
    assert.deepEqual(
      requests.map((r) => r.inputs),
      [
        ['Kite', '7 crates Monday', '', ''],
        ['Kite', corrected, '', ''],
      ],
    )
  },
)

test(
  'unchanged inputs keep one-click drafting and canceling replacement keeps manual edits',
  { timeout: 30000 },
  async (t) => {
    const { page, request, requests } = await setup(t)
    const current = await request(page)
    await current.fulfill({ json: { result: report } })
    await button(page, 'Use draft').click()
    assert.equal(await field(page, 'Output').inputValue(), report.output)
    await field(page, 'Output').fill('Manual correction')
    const retry = await request(page)
    await retry.fulfill({ json: { result: report } })
    await field(page, progress).fill(corrected)
    await button(page, 'Use draft').click()
    const replace = dialog(page, 'Replace title and output?')
    assert.match(await replace.innerText(), /inputs have changed/)
    await button(replace, 'Cancel').click()
    await button(page, 'Dismiss draft').click()
    assert.equal(await field(page, 'Output').inputValue(), 'Manual correction')
    assert.equal(await field(page, progress).inputValue(), corrected)
    assert.equal(requests.length, 2)
  },
)
