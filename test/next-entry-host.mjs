// Fresh desktop Chromium and a disposable production host, with scripted provider responses.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const original = {
  title: 'Client A report',
  fields: {
    'Client and project': 'Client A rollout',
    'Progress this week': 'Private attendance totals',
    'Decisions needed': 'Confidential allocation amount',
    'Next steps': 'Review launch milestones',
  },
  output: 'Private original report text',
}
const other = {
  title: 'Client B draft',
  fields: {
    'Client and project': 'Separate customer in progress',
    'Progress this week': 'Separate progress note',
    'Decisions needed': 'Separate pending decision',
    'Next steps': 'Separate follow-up task',
  },
  output: 'Separate output in progress',
}
const nextTitle = 'Client A next report'
const nextOutput = 'New report after the milestone review.'
const revisePrompt = 'Reorder the fields and rename the client field.'
const plan = {
  routine: {
    name: 'Friday notes',
    instructions: 'Write a short project summary.',
    fields: ['Highlights', 'Customer', 'Budget'],
  },
  layout: 'stacked',
  accent: 'teal',
  sources: [1, 0, -1],
}
const suggested = { title: 'Draft suggestion', output: 'Suggested summary for review.' }

const button = (root, name) => root.getByRole('button', { name, exact: typeof name === 'string' })
const click = (root, name) => button(root, name).click()
const field = (root, name) => root.getByRole('textbox', { name, exact: true })
const dialog = (root, name) => root.getByRole('dialog', { name, exact: true })
const region = (root, name) => root.getByRole('region', { name, exact: true })
const reuse = (panel, label) => panel.getByRole('checkbox', { name: `Reuse ${label}`, exact: true })
const destination = (panel, label) =>
  panel.getByRole('combobox', { name: `Destination for ${label}`, exact: true })

async function fixture(t) {
  const relay = relayServer('next-entry', { built: !process.argv.includes('--dev') })
  const profile = await mkdtemp(join(tmpdir(), 'relay-next-entry-'))
  let context
  t.after(async () => {
    try {
      await relay.cleanup(context)
    } finally {
      await rm(profile, { recursive: true, force: true, maxRetries: 3 })
    }
  })
  const url = await relay.start()
  const requests = []
  const mutations = []
  const errors = []

  async function launch(initial = false) {
    context = await chromium.launchPersistentContext(profile, { viewport: { width: 1320, height: 900 } })
    context.setDefaultTimeout(12000)
    await context.route(url + '/api/desks/routine-assist', (route) => {
      const body = route.request().postDataJSON()
      requests.push(body)
      if (body.mode === 'revise' && body.prompt === revisePrompt)
        return route.fulfill({ json: { result: plan } })
      if (body.mode === 'draft') return route.fulfill({ json: { result: suggested } })
      return route.abort()
    })
    await context.route(url + '/api/workspace-design', (route) => {
      requests.push(route.request().postDataJSON())
      return route.abort()
    })
    context.on('request', (request) => {
      if (request.method() !== 'POST' || request.url() !== url + '/api/desks/routines') return
      const body = request.postDataJSON()
      if (body.action !== 'inspect') mutations.push(body.action)
    })
    const page = context.pages()[0] ?? (await context.newPage())
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(url + (initial ? '/#start' : '/'))
    if (initial) await field(page, 'Message Relay').waitFor()
    return page
  }

  async function restart() {
    await context.close()
    context = undefined
    await relay.stop()
    assert.equal(await relay.start(), url)
    return launch()
  }

  return { page: await launch(true), restart, requests, mutations, errors }
}

async function fillEntry(page, entry) {
  for (const [name, value] of Object.entries(entry.fields)) await field(page, name).fill(value)
  await field(page, 'Entry title').fill(entry.title)
  await field(page, 'Output').fill(entry.output)
}

async function setUpHistory(page) {
  await click(page, 'Writing routine')
  await click(page, /^Client update/)
  await click(page, 'Create workspace')
  await fillEntry(page, original)
  await click(page, 'Save entry')
  await button(page, `Open ${original.title}`).waitFor()
  await click(page, 'Clear for next')
  await fillEntry(page, other)

  await click(page, 'Talk to Relay')
  await field(page, 'Tell Relay what to change').fill(revisePrompt)
  await click(page, 'Suggest changes')
  await click(page, 'Apply changes')
  await field(page, 'Customer').waitFor()
  assert.equal(await field(page, 'Customer').inputValue(), other.fields['Client and project'])
  await click(page, 'Close designer')
}

async function reviewOriginal(page) {
  await click(page, `Open ${original.title}`)
  const review = dialog(page, 'Saved entry')
  await review.getByRole('heading', { name: original.title, exact: true }).waitFor()
  for (const [name, value] of Object.entries(original.fields))
    assert.equal(await field(review, name).inputValue(), value)
  assert.equal(await field(review, 'Output').inputValue(), original.output)
  await click(review, 'Close')
  await review.waitFor({ state: 'hidden' })
}

async function reopenDraft(page, title) {
  await click(region(page, 'Draft recovery'), `Review draft: ${title}`)
  const review = dialog(page, 'Review browser draft')
  await review.getByRole('heading', { name: title, exact: true }).waitFor()
  return review
}

test('start the next entry from selected saved inputs and recover both drafts after quitting', async (t) => {
  const { page, restart, requests, mutations, errors } = await fixture(t)
  await setUpHistory(page)
  await click(page, `Start next entry from ${original.title}`)
  const review = dialog(page, 'Start next entry')
  const start = button(review, 'Start draft')
  await start.waitFor()
  for (const label of Object.keys(original.fields))
    assert.equal(await reuse(review, label).isChecked(), false)
  assert.equal(await start.isDisabled(), true)

  await reuse(review, 'Next steps').check()
  const remap = destination(review, 'Next steps')
  assert.equal(await remap.inputValue(), '')
  assert.equal(await start.isDisabled(), true)
  await reuse(review, 'Client and project').check()
  const client = destination(review, 'Client and project')
  assert.equal(await client.inputValue(), 'initial-0')
  assert.equal(await client.locator('option:checked').textContent(), 'Customer')
  assert.equal(await start.isDisabled(), true)
  await remap.selectOption({ label: 'Customer' })
  assert.equal(await start.isDisabled(), true, 'Two sources cannot target the same field')
  await remap.selectOption({ label: 'Highlights' })
  assert.equal(await remap.inputValue(), 'initial-1')
  await start.click()
  await review.waitFor({ state: 'hidden' })

  assert.equal(await field(page, 'Customer').inputValue(), original.fields['Client and project'])
  assert.equal(await field(page, 'Highlights').inputValue(), original.fields['Next steps'])
  assert.equal(await field(page, 'Budget').inputValue(), '')
  assert.equal(await field(page, 'Entry title').inputValue(), '')
  assert.equal(await field(page, 'Output').inputValue(), '')
  assert.deepEqual(
    requests.map(({ mode }) => mode),
    ['revise'],
  )
  assert.deepEqual(mutations, ['create', 'save', 'revise'])

  await click(page, 'Draft with Codex')
  await region(page, 'Codex draft').getByText(suggested.output, { exact: true }).waitFor()
  assert.deepEqual(
    requests.map(({ mode }) => mode),
    ['revise', 'draft'],
  )
  assert.deepEqual(requests[1].routine, plan.routine)
  assert.deepEqual(requests[1].inputs, [
    original.fields['Next steps'],
    original.fields['Client and project'],
    '',
  ])
  for (const value of [
    original.title,
    original.output,
    original.fields['Progress this week'],
    original.fields['Decisions needed'],
    other.title,
    other.output,
    ...Object.values(other.fields),
  ])
    assert.ok(!JSON.stringify(requests).includes(value))
  await click(page, 'Dismiss draft')
  await field(page, 'Entry title').fill(nextTitle)
  await field(page, 'Output').fill(nextOutput)

  const reopened = await restart()
  await reviewOriginal(reopened)
  const preserved = await reopenDraft(reopened, other.title)
  for (const [name, value] of Object.entries(other.fields))
    assert.equal(await field(preserved, name).inputValue(), value)
  assert.equal(await field(preserved, 'Output').inputValue(), other.output)
  await click(preserved, 'Reopen draft')
  assert.equal(await field(reopened, 'Entry title').inputValue(), other.title)
  assert.equal(await field(reopened, 'Customer').inputValue(), other.fields['Client and project'])

  const next = await reopenDraft(reopened, nextTitle)
  assert.equal(await field(next, 'Customer').inputValue(), original.fields['Client and project'])
  assert.equal(await field(next, 'Highlights').inputValue(), original.fields['Next steps'])
  assert.equal(await field(next, 'Output').inputValue(), nextOutput)
  await click(next, 'Reopen draft')
  await click(reopened, 'Save entry')
  await button(reopened, `Open ${nextTitle}`).waitFor()
  await reviewOriginal(reopened)
  await button(region(reopened, 'Draft recovery'), `Review draft: ${other.title}`).waitFor()
  assert.deepEqual(
    requests.map(({ mode }) => mode),
    ['revise', 'draft'],
  )
  assert.deepEqual(mutations, ['create', 'save', 'revise', 'save'])
  assert.deepEqual(errors, [])
})

test(
  'a delayed reuse check cannot restore a client removed in another window',
  { timeout: 30000 },
  async (t) => {
    const { page, restart, requests, mutations, errors } = await fixture(t)
    await page.setViewportSize({ width: 840, height: 560 })
    await setUpHistory(page)
    const peer = await page.context().newPage()
    await peer.goto(new URL(page.url()).origin)
    const remove = 'Remove ' + original.title
    await button(peer, remove).waitFor()
    await button(page, 'Start next entry from ' + original.title).press('Enter')
    const review = dialog(page, 'Start next entry')
    await reuse(review, 'Client and project').check()

    // The host answered before removal, but the history refresh reaches the editor first.
    const checked = Promise.withResolvers()
    await page.route(
      '**/api/desks/routines',
      async (route) => {
        checked.resolve({ route, response: await route.fetch() })
      },
      { times: 1 },
    )
    await button(review, 'Start draft').press('Enter')
    const { route, response } = await checked.promise
    assert.equal(route.request().postDataJSON().action, 'inspect')
    assert.equal((await response.json()).result.entries[0].title, original.title)
    await click(peer, remove)
    await click(peer, 'Remove entry')
    await page.locator('.routine-history li').waitFor({ state: 'detached' })
    await route.fulfill({ response })
    await review
      .getByRole('alert')
      .filter({ hasText: /removed/ })
      .waitFor()
    assert.ok(await button(review, 'Close').evaluate((el) => el === document.activeElement))
    await page.keyboard.press('Escape')
    await review.waitFor({ state: 'hidden' })
    assert.ok(await field(page, 'Entry title').evaluate((el) => el === document.activeElement))
    assert.equal(await field(page, 'Customer').inputValue(), other.fields['Client and project'])
    assert.equal(await field(page, 'Output').inputValue(), other.output)
    const reopened = await restart()
    const saved = await reopenDraft(reopened, other.title)
    for (const [name, value] of Object.entries(other.fields))
      assert.equal(await field(saved, name).inputValue(), value)
    assert.equal(await field(saved, 'Output').inputValue(), other.output)
    await click(saved, 'Reopen draft')
    assert.equal(await field(reopened, 'Customer').inputValue(), other.fields['Client and project'])
    assert.equal(await region(reopened, 'Draft recovery').count(), 0)
    assert.deepEqual(mutations, ['create', 'save', 'revise', 'remove'])
    assert.deepEqual(
      requests.map(({ mode }) => mode),
      ['revise'],
    )
    assert.deepEqual(errors, [])
  },
)

test('Open entry cannot replace the active client draft after the selected report disappears', async (t) => {
  const { page, requests, errors } = await fixture(t)
  await click(page, 'Writing routine')
  await click(page, /^Client update/)
  await click(page, 'Create workspace')
  await fillEntry(page, original)
  await click(page, 'Save entry')
  await button(page, 'Open ' + original.title).waitFor()
  await click(page, 'Clear for next')
  await fillEntry(page, other)
  const peer = await page.context().newPage()
  await peer.goto(new URL(page.url()).origin)
  await click(page, 'Open ' + original.title)
  const modal = page.getByRole('dialog')
  await button(modal, 'Open entry').waitFor()
  await click(peer, 'Remove ' + original.title)
  await click(peer, 'Remove entry')
  await page.locator('.routine-history li').waitFor({ state: 'detached' })
  assert.equal(await button(modal, 'Open entry').count(), 0)
  await modal
    .getByRole('alert')
    .filter({ hasText: /removed/ })
    .waitFor()
  await button(modal, 'Close').press('Enter')
  assert.equal(await field(page, 'Entry title').inputValue(), other.title)
  assert.equal(await field(page, 'Output').inputValue(), other.output)
  assert.deepEqual(requests, [])
  assert.deepEqual(errors, [])
})
