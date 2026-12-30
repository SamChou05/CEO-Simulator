// A disposable desktop Chromium profile, a real Relay host, and scripted provider replies.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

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
const refined = { ...plan, accent: 'rose' }
const request = 'Reorder and rename the client update fields.'
const refinement = 'Keep the new fields and use a rose accent.'
const followup = '  Add an approvals summary.\nKeep the budget mapping.  '
const laterRequest = 'Change the opening paragraph later.'
const entryTitle = 'Weekly client draft'
const inputValues = {
  'Client and project': 'Previous client details',
  'Progress this week': 'Previous progress update',
  'Decisions needed': 'Previous approval amounts',
}

const button = (root, name) => root.getByRole('button', { name, exact: typeof name === 'string' })
const click = (root, name) => button(root, name).click()
const field = (root, name) => root.getByRole('textbox', { name, exact: true })
const region = (root, name) => root.getByRole('region', { name, exact: true })
const designer = (page) => region(page, 'Change routine')
const drafts = (page) => region(page, 'Saved designer drafts')
const source = (page, name) =>
  designer(page).getByRole('combobox', { name: `Source for ${name}`, exact: true })
const ask = (page) => field(designer(page), 'Tell Relay what to change')

async function fixture(t, replies) {
  const relay = relayServer('proposal-recovery', { built: !process.argv.includes('--dev') })
  const profile = await mkdtemp(join(tmpdir(), 'relay-proposal-recovery-'))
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
  const changes = []
  const errors = []

  async function launch(initial = false) {
    context = await chromium.launchPersistentContext(profile, { viewport: { width: 1320, height: 900 } })
    context.setDefaultTimeout(12000)
    await context.route(url + '/api/desks/routine-assist', (route) => {
      const body = route.request().postDataJSON()
      const reply = replies[requests.length]
      requests.push(body)
      if (reply && body.mode === 'revise' && body.prompt === reply.prompt) {
        return route.fulfill({ json: { result: reply.plan } })
      }
      return route.abort()
    })
    await context.route(url + '/api/workspace-design', (route) => {
      requests.push(route.request().postDataJSON())
      return route.abort()
    })
    context.on('request', (request) => {
      if (request.method() !== 'POST' || request.url() !== url + '/api/desks/routines') return
      const body = request.postDataJSON()
      if (body.action === 'revise' || body.action === 'restore') changes.push(body)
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

  return { page: await launch(true), restart, requests, changes, errors }
}

async function startProposal(page) {
  await click(page, 'Writing routine')
  await click(page, /^Client update/)
  await click(page, 'Create workspace')
  for (const [name, value] of Object.entries(inputValues)) await field(page, name).fill(value)
  await field(page, 'Entry title').fill(entryTitle)
  await click(page, 'Talk to Relay')
  await ask(page).fill(request)
  await click(designer(page), 'Suggest changes')
  await source(page, 'Budget').waitFor()
  assert.equal(await source(page, 'Budget').inputValue(), '-1')
}

async function awaitSaved(page) {
  await drafts(page).getByText('Saved on this device', { exact: true }).waitFor()
}

async function openProposal(page) {
  await click(page, 'Talk to Relay')
  assert.equal(await source(page, 'Budget').count(), 0)
  await click(drafts(page), 'Open proposal')
  await source(page, 'Budget').waitFor()
}

async function reopenEntryDraft(page) {
  await click(region(page, 'Draft recovery'), `Review draft: ${entryTitle}`)
  const review = page.getByRole('dialog', { name: 'Review browser draft', exact: true })
  assert.equal(await field(review, 'Decisions needed').inputValue(), inputValues['Decisions needed'])
  await click(review, 'Reopen draft')
  await page.getByText('Browser draft reopened.', { exact: true }).waitFor()
}

test('routine proposal, manual mapping and unsent follow-up recover independently after quitting', async (t) => {
  const { page, restart, requests, changes, errors } = await fixture(t, [
    { prompt: request, plan },
    { prompt: refinement, plan: refined },
  ])
  await startProposal(page)
  await ask(page).fill(refinement)
  await click(designer(page), 'Refine proposal')
  await designer(page).getByText(/Rose/).waitFor()
  assert.deepEqual(requests[1].previous, plan)
  await source(page, 'Budget').selectOption('2')
  await ask(page).fill(followup)
  await awaitSaved(page)
  assert.deepEqual(changes, [])

  const reopened = await restart()
  await openProposal(reopened)
  assert.equal(await source(reopened, 'Budget').inputValue(), '2')
  await designer(reopened).getByText(request, { exact: true }).waitFor()
  await designer(reopened).getByText(refinement, { exact: true }).waitFor()
  await designer(reopened).getByText(/Rose/).waitFor()
  assert.equal(await ask(reopened).inputValue(), '')
  assert.equal(requests.length, 2)
  assert.deepEqual(changes, [])

  await click(drafts(reopened), 'Reopen request')
  assert.equal(await ask(reopened).inputValue(), followup)
  assert.equal(await button(designer(reopened), 'Apply changes').isDisabled(), true)
  await ask(reopened).fill('')
  await click(designer(reopened), 'Apply changes')
  await field(reopened, 'Budget').waitFor()
  assert.equal(changes.length, 1)
  assert.equal(changes[0].action, 'revise')
  assert.deepEqual(changes[0].plan, { ...refined, sources: [1, 0, 2] })
  await reopenEntryDraft(reopened)
  assert.equal(await field(reopened, 'Budget').inputValue(), inputValues['Decisions needed'])
  assert.equal(await field(reopened, 'Customer').inputValue(), inputValues['Client and project'])
  assert.equal(await field(reopened, 'Highlights').inputValue(), inputValues['Progress this week'])

  // Leave a separate request so the draft list has a visible signal that recovery finished loading.
  await ask(reopened).fill(laterRequest)
  await awaitSaved(reopened)
  const afterApply = await restart()
  await reopenEntryDraft(afterApply)
  assert.equal(await field(afterApply, 'Budget').inputValue(), inputValues['Decisions needed'])
  await click(afterApply, 'Talk to Relay')
  await button(drafts(afterApply), 'Reopen request').waitFor()
  assert.equal(await button(drafts(afterApply), 'Open proposal').count(), 0)
  assert.equal(await source(afterApply, 'Budget').count(), 0)
  await click(drafts(afterApply), 'Reopen request')
  assert.equal(await ask(afterApply).inputValue(), laterRequest)
  assert.deepEqual(
    requests.map(({ prompt }) => prompt),
    [request, refinement],
  )
  for (const value of Object.values(inputValues)) assert.ok(!JSON.stringify(requests).includes(value))
  assert.equal(changes.length, 1)
  assert.deepEqual(errors, [])
})

test('a recovered duplicate mapping stays blocked until the user corrects it', async (t) => {
  const { page, restart, requests, changes, errors } = await fixture(t, [{ prompt: request, plan }])
  await startProposal(page)
  await source(page, 'Budget').selectOption('1')
  await designer(page).getByRole('alert').filter({ hasText: 'Use each existing field only once.' }).waitFor()
  await awaitSaved(page)

  const reopened = await restart()
  await openProposal(reopened)
  assert.equal(await source(reopened, 'Budget').inputValue(), '1')
  await designer(reopened)
    .getByRole('alert')
    .filter({ hasText: 'Use each existing field only once.' })
    .waitFor()
  assert.equal(await button(designer(reopened), 'Apply changes').isDisabled(), true)
  assert.deepEqual(changes, [])

  await source(reopened, 'Budget').selectOption('2')
  await click(designer(reopened), 'Apply changes')
  await reopenEntryDraft(reopened)
  assert.equal(await field(reopened, 'Budget').inputValue(), inputValues['Decisions needed'])
  assert.equal(requests.length, 1)
  assert.equal(changes.length, 1)
  assert.deepEqual(changes[0].plan.sources, [1, 0, 2])
  assert.deepEqual(errors, [])
})
