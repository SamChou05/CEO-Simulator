// Real desktop Chromium profile and Relay host with generation scripted offline.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const appName = 'Library tracker'
const initialRequest = 'Build a list of books to read this spring.'
const followup = '  Group unread books by topic.\nKeep the existing list.  '
const unfinishedSource = 'function Workspace() {\n  return <main'
const unfinishedDefinitions = '[ // add a library lookup here\n'
const generated = {
  name: 'Reading list',
  summary: 'Created a reading list.',
  source: 'function Workspace() { return <h1>Reading list</h1> }',
  apis: [
    {
      id: 'count',
      description: 'Save the count',
      resources: ['store'],
      files: [],
      inputs: [],
      source:
        'function handle({store}) { const count = (store.count || 0) + 1; return {data: {count}, store: {count}} }',
      tests: [{ input: '{}', expect: '{"count":1}' }],
    },
  ],
}

const button = (root, name) => root.getByRole('button', { name, exact: true })
const click = (root, name) => button(root, name).click()
const field = (root, name) => root.getByRole('textbox', { name, exact: true })
const region = (root, name) => root.getByRole('region', { name, exact: true })
const editor = (page) => region(page, 'Build a full workspace')
const saved = (page) => region(page, 'Saved designer drafts')
const surface = (page) => region(page, 'Workspace frontend')
const prompt = (page) => field(editor(page), 'Describe your workspace')

async function fixture(t, { generate = false } = {}) {
  const relay = relayServer('designer-recovery', { built: !process.argv.includes('--dev') })
  const profile = await mkdtemp(join(tmpdir(), 'relay-designer-recovery-'))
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
  const validations = []
  const apiCalls = []
  const errors = []

  async function launch(initial = false) {
    context = await chromium.launchPersistentContext(profile, { viewport: { width: 1320, height: 900 } })
    context.setDefaultTimeout(12000)
    await context.route(url + '/api/workspace-design', async (route) => {
      const body = route.request().postDataJSON()
      requests.push(body)
      if (generate && requests.length === 1 && body.frontend === true && body.request === initialRequest) {
        await route.fulfill({ json: { design: generated } })
      } else {
        await route.abort()
      }
    })
    await context.route(url + '/api/desks/routine-assist', (route) => {
      requests.push(route.request().postDataJSON())
      return route.abort()
    })
    context.on('request', (request) => {
      if (request.method() !== 'POST') return
      if (request.url() === url + '/api/component-api/test') validations.push(request.postDataJSON())
      if (request.url() === url + '/api/component-api') apiCalls.push(request.postDataJSON())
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

  return { page: await launch(true), restart, requests, validations, apiCalls, errors }
}

async function createApp(page) {
  await click(page, 'Custom app')
  await field(page, 'App name').fill(appName)
  await field(page, 'Describe your app').fill(initialRequest)
  await click(page, 'Continue to designer')
  assert.equal(await prompt(page).inputValue(), initialRequest)
}

async function openSavedDrafts(page) {
  await click(page.getByRole('group', { name: 'Workspaces', exact: true }), appName)
  await saved(page).waitFor()
  assert.equal(await editor(page).count(), 0, 'The designer starts in Tools & layout')
  assert.equal(await surface(page).count(), 0, 'Restart leaves the preview inactive')
}

async function awaitSaved(page) {
  await saved(page).getByText('Saved on this device', { exact: true }).waitFor()
}

test('reopening an unsent designer request after quitting never builds or validates it', async (t) => {
  const { page, restart, requests, validations, apiCalls, errors } = await fixture(t)
  await createApp(page)
  await prompt(page).fill(followup)
  await awaitSaved(page)
  assert.deepEqual(requests, [])

  const reopened = await restart()
  await openSavedDrafts(reopened)
  await click(saved(reopened), 'Reopen request')
  assert.equal(await prompt(reopened).inputValue(), followup)
  assert.equal(await button(reopened, 'Full workspace').getAttribute('aria-pressed'), 'true')
  assert.equal(await surface(reopened).count(), 0)
  assert.deepEqual(requests, [])
  assert.deepEqual(validations, [])
  assert.deepEqual(apiCalls, [])
  assert.deepEqual(errors, [])
})

test('a saved design requires explicit validation and retains pending code independently of its request', async (t) => {
  const { page, restart, requests, validations, apiCalls, errors } = await fixture(t, { generate: true })
  await createApp(page)
  await click(editor(page), 'Build preview')
  await button(editor(page), 'View preview').waitFor()
  assert.equal(requests.length, 1)
  assert.deepEqual(validations, [{ api: generated.apis[0] }])

  await click(editor(page), 'Edit code')
  await field(editor(page), 'Workspace.tsx').fill(unfinishedSource)
  await field(editor(page), 'API definitions').fill(unfinishedDefinitions)
  await prompt(page).fill(followup)
  await awaitSaved(page)

  const reopened = await restart()
  await openSavedDrafts(reopened)
  await button(saved(reopened), 'Reopen request').waitFor()
  await click(saved(reopened), 'Open design draft')
  const recovery = region(editor(reopened), 'Unfinished design')
  await button(recovery, 'Resume design draft').waitFor()
  assert.equal(await prompt(reopened).inputValue(), '')
  assert.equal(await surface(reopened).count(), 0)
  assert.equal(validations.length, 1, 'Opening the draft alone leaves it unchecked')
  assert.equal(requests.length, 1)

  await click(recovery, 'Resume design draft')
  await surface(reopened).getByRole('heading', { name: 'Reading list', exact: true }).waitFor()
  assert.deepEqual(validations, [{ api: generated.apis[0] }, { api: generated.apis[0] }])
  assert.equal(await field(editor(reopened), 'Workspace.tsx').inputValue(), unfinishedSource)
  assert.equal(await field(editor(reopened), 'API definitions').inputValue(), unfinishedDefinitions)
  await click(saved(reopened), 'Reopen request')
  assert.equal(await prompt(reopened).inputValue(), followup)
  await click(editor(reopened), 'Preview TSX')
  await editor(reopened)
    .getByRole('alert')
    .filter({ hasText: 'Enter a JSON array of API definitions' })
    .waitFor()
  assert.equal(validations.length, 2, 'Unfinished definitions are never sent for validation')
  assert.equal(requests.length, 1, 'Recovery never resends a request or submits the follow-up')
  assert.deepEqual(apiCalls, [])
  assert.deepEqual(errors, [])
})

test('Today opens a specific design for review without showing source or checking the preview', async (t) => {
  const { page, restart, requests, validations, apiCalls, errors } = await fixture(t, { generate: true })
  await createApp(page)
  await click(editor(page), 'Build preview')
  await button(editor(page), 'View preview').waitFor()
  await click(editor(page), 'Edit code')
  await field(editor(page), 'Workspace.tsx').fill(unfinishedSource)
  await awaitSaved(page)
  await click(page, 'Today')
  await field(page, 'Message Relay').waitFor()
  const reopened = await restart()
  const recent = region(reopened, 'Continue working')
  const card = recent.getByRole('button', { name: /^Design · Reading list/ })
  await card.waitFor()
  assert.doesNotMatch(await recent.innerText(), /function Workspace/)
  await card.click()
  await button(region(editor(reopened), 'Unfinished design'), 'Resume design draft').waitFor()
  assert.equal(await surface(reopened).count(), 0)
  assert.equal(requests.length, 1)
  assert.deepEqual(validations, [{ api: generated.apis[0] }])
  assert.deepEqual(apiCalls, [])
  assert.deepEqual(errors, [])
})
