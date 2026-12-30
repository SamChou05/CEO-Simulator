// Desktop Chromium, a disposable persistent profile, and real local workspace creation.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const routine = {
  prompt: 'Create a weekly summary of the client rollout.',
  name: 'Friday client briefing',
  field: 'Release exceptions',
  instructions: 'Lead with rollout decisions.\nList outstanding approvals separately.',
}
const app = {
  name: 'Handoff planner',
  description: 'Track upcoming handoffs and the owner of each decision.',
}
const routineLabel = `Routine setup · ${routine.name}`
const appLabel = `App setup · ${app.name}`

const button = (root, name) => root.getByRole('button', { name, exact: typeof name === 'string' })
const click = (root, name) => button(root, name).click()
const field = (page, name) => page.getByRole('textbox', { name, exact: true })
const today = (page) => page.getByRole('region', { name: 'Continue working', exact: true })

async function fixture(t) {
  const relay = relayServer('setup-recovery', { built: !process.argv.includes('--dev') })
  const profile = await mkdtemp(join(tmpdir(), 'relay-setup-recovery-'))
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
  const creates = []
  const errors = []

  async function launch() {
    context = await chromium.launchPersistentContext(profile, { viewport: { width: 1320, height: 900 } })
    context.setDefaultTimeout(12000)
    context.on('request', (request) => {
      if (request.method() !== 'POST') return
      if (request.url() === url + '/api/desks/routine-assist') requests.push(request.postDataJSON())
      if (request.url() === url + '/api/workspace-design') requests.push(request.postDataJSON())
      if (request.url() === url + '/api/desks/spaces') creates.push(request.postDataJSON())
      if (request.url() === url + '/api/desks/routines') {
        const body = request.postDataJSON()
        if (body.action === 'create') creates.push(body)
      }
    })
    await context.route(url + '/api/desks/routine-assist', (route) => route.abort())
    await context.route(url + '/api/workspace-design', (route) => route.abort())
    const page = context.pages()[0] ?? (await context.newPage())
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(url + '/#start')
    await field(page, 'Message Relay').waitFor()
    return page
  }

  async function restart() {
    await context.close()
    context = undefined
    await relay.stop()
    assert.equal(await relay.start(), url)
    return launch()
  }

  return { page: await launch(), relay, restart, requests, creates, errors }
}

async function edit(page, name, text) {
  await field(page, name).fill(text)
  await page.getByText('Saved on this device', { exact: true }).waitFor()
}

test('pressing Enter in draft search resumes typing at the end of the selected setup after restart', async (t) => {
  const { page, restart, requests, creates, errors } = await fixture(t)
  await page.setViewportSize({ width: 840, height: 560 })
  await button(page, 'Writing routine').press('Enter')
  const prompt = 'Prepare a board summary for 桜 Circle'
  const description = 'Describe your routine'
  await field(page, description).waitFor()
  await page.keyboard.insertText(prompt)
  assert.equal(await field(page, description).inputValue(), prompt)
  await page.getByText('Saved on this device', { exact: true }).waitFor()
  const next = await restart()
  await next.setViewportSize({ width: 840, height: 560 })
  await button(next, 'Drafts').press('Enter')
  const search = next.getByRole('combobox', { name: 'Search drafts' })
  await search.fill('桜 Circle')
  await search.press('Enter')
  const resumed = field(next, description)
  await resumed.waitFor()
  await next.keyboard.type(' on Thursday')
  assert.equal(await resumed.inputValue(), prompt + ' on Thursday')
  await resumed.press('Home')
  await next.keyboard.insertText('Please ')
  await next.getByText('Saved on this device', { exact: true }).waitFor()
  assert.equal(await resumed.evaluate((el) => el.selectionStart), 7)
  assert.deepEqual({ requests, creates, errors }, { requests: [], creates: [], errors: [] })
})

async function prepareSetups(page) {
  await click(page, 'Writing routine')
  await edit(page, 'Describe your routine', routine.prompt)
  await click(page, /^Client update/)
  await edit(page, 'Workspace name', routine.name)
  await edit(page, 'Field 1', routine.field)
  await edit(page, 'Draft instructions', routine.instructions)
  await click(page, 'Back to chat')
  await click(page, 'Custom app')
  await edit(page, 'App name', app.name)
  await edit(page, 'Describe your app', app.description)
}

async function assertApp(page) {
  await field(page, 'App name').waitFor()
  assert.equal(await field(page, 'App name').inputValue(), app.name)
  assert.equal(await field(page, 'Describe your app').inputValue(), app.description)
}

async function assertRoutine(page) {
  await field(page, 'Workspace name').waitFor()
  assert.equal(await field(page, 'Workspace name').inputValue(), routine.name)
  assert.equal(await field(page, 'Field 1').inputValue(), routine.field)
  assert.equal(await field(page, 'Field 2').inputValue(), 'Progress this week')
  assert.equal(await field(page, 'Draft instructions').inputValue(), routine.instructions)
}

test('unfinished routine and app setups survive quitting, are searchable, and can be discarded separately', async (t) => {
  const { page, relay, restart, requests, creates, errors } = await fixture(t)
  await prepareSetups(page)
  assert.deepEqual(creates, [])
  assert.deepEqual(requests, [])

  const reopened = await restart()
  assert.equal(await field(reopened, 'App name').count(), 0)
  assert.equal(await field(reopened, 'Workspace name').count(), 0)
  await button(today(reopened), routineLabel).waitFor()
  await click(today(reopened), appLabel)
  await assertApp(reopened)
  await click(reopened, 'Back to chat')

  await click(today(reopened), 'All drafts')
  const drafts = reopened.getByRole('dialog', { name: 'Drafts', exact: true })
  const search = drafts.getByRole('combobox', { name: 'Search drafts', exact: true })
  const options = drafts.getByRole('option')
  await options.nth(1).waitFor()
  assert.equal(await options.count(), 2)
  for (const query of [routine.field, 'outstanding approvals']) {
    await search.fill('Unmatched draft wording')
    await options.first().waitFor({ state: 'hidden' })
    await search.fill(query)
    const result = drafts.getByRole('option', { name: /Friday client briefing/ })
    await result.waitFor()
    assert.equal(await options.count(), 1)
    assert.match(await result.textContent(), /Routine setup/)
  }
  await search.press('Enter')
  await drafts.waitFor({ state: 'hidden' })
  await assertRoutine(reopened)
  await click(reopened, 'Back')
  assert.equal(await field(reopened, 'Describe your routine').inputValue(), routine.prompt)
  await click(reopened, 'Return to fields')
  await assertRoutine(reopened)
  await click(reopened, 'Back')

  await click(reopened, 'Discard…')
  await click(reopened, 'Discard setup')
  await field(reopened, 'Message Relay').waitFor()
  await button(today(reopened), appLabel).waitFor()
  const routineDrafts = today(reopened).getByRole('button', { name: /^Routine setup/ })
  await routineDrafts.waitFor({ state: 'hidden' })
  await reopened.reload()
  await button(today(reopened), appLabel).waitFor()
  assert.equal(await routineDrafts.count(), 0)
  await click(today(reopened), appLabel)
  await assertApp(reopened)
  assert.deepEqual((await relay.state()).customSpaces, [])
  assert.deepEqual(creates, [])
  assert.deepEqual(requests, [])
  assert.deepEqual(errors, [])
})

test('creating a recovered routine retires only that setup', async (t) => {
  const { page, relay, restart, requests, creates, errors } = await fixture(t)
  await prepareSetups(page)
  const reopened = await restart()
  await click(today(reopened), routineLabel)
  await assertRoutine(reopened)
  await click(reopened, 'Create workspace')
  await field(reopened, routine.field).waitFor()
  assert.deepEqual(
    (await relay.state()).customSpaces.map(({ name }) => name),
    [routine.name],
  )
  assert.equal(creates.length, 1)
  assert.deepEqual(creates[0].routine, {
    name: routine.name,
    fields: [routine.field, 'Progress this week', 'Decisions needed', 'Next steps'],
    instructions: routine.instructions,
  })

  await click(reopened.getByRole('group', { name: 'Workspaces', exact: true }), 'Today')
  await button(today(reopened), appLabel).waitFor()
  assert.equal(await button(today(reopened), routineLabel).count(), 0)
  await click(today(reopened), appLabel)
  await assertApp(reopened)
  assert.deepEqual(requests, [])
  assert.deepEqual(errors, [])
})
