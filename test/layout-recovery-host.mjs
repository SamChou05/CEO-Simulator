// Real desktop Chromium restart with an offline Relay host and scripted generation.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const request = 'Put a session counter in Operations.'
const nextRequest = 'Give the counter a reset button.'
const broken = 'function render({\n  // Add a reset button'
const api = {
  id: 'sample',
  description: 'Return a synthetic sample.',
  inputs: [],
  resources: ['store'],
  files: [],
  source: 'function handle() { return {data:{count:0}} }',
  tests: [{ input: '{}', expect: '{"count":0}' }],
}
const counter = {
  id: 'counter',
  name: 'Session counter',
  location: 'workspace',
  permissions: ['api'],
  apis: [api],
  checks: [{ id: 'sample', value: 'true', operation: 'api', expect: 'Sample: 0' }],
  source: `function render({state,event}) {
    const n = (state.n || 0) + Number(event?.id === 'add');
    const view = {type:'column',children:[
      {type:'button',id:'add',text:'Sessions: '+n},
      {type:'button',id:'sample',text:'Read sample'},
      {type:'text',text:event?.result?.ok ? 'Sample: '+event.result.data.count : 'Sample ready'}
    ]};
    if (event?.id === 'sample' && !event.result)
      return {state,view,request:{kind:'api',id:'sample',input:{}}};
    return {state:{...state,n},view};
  }`,
}
const localChecks = [{ api }, { api, input: {}, store: {} }]
const design = {
  name: 'Session dashboard',
  summary: 'Count work sessions.',
  panels: [],
  rules: [],
  components: [counter],
}
const installed = {
  current: {
    name: 'Intervening layout',
    summary: 'A design installed after the draft was saved.',
    panels: [],
    rules: [{ target: 'workspace', css: 'color:#21313c' }],
  },
  savedAt: 123,
  history: [],
}
const storageKey = 'relay:interface:v1:operations'
const button = (page, name) => page.getByRole('button', { name, exact: true })
const click = (page, name) => button(page, name).click()
const region = (page, name) => page.getByRole('region', { name, exact: true })
const field = (page, name) => page.getByRole('textbox', { name, exact: true })
const prompt = (page) => field(page, 'Describe your workspace')
const shelf = (page) => region(page, 'Saved designer drafts')
const recovery = (page) => region(page, 'Unfinished layout')
const preview = (page) => page.getByRole('group', { name: 'Design preview', exact: true })
const saved = (page) => shelf(page).getByText('Saved on this device', { exact: true }).waitFor()
const canQuit = (page) =>
  page.evaluate(() => dispatchEvent(new Event('relay:can-quit', { cancelable: true })))
const readInstalled = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), storageKey)
const installDifferentLayout = (page) =>
  page.evaluate(({ key, entry }) => localStorage.setItem(key, JSON.stringify(entry)), {
    key: storageKey,
    entry: installed,
  })

async function fixture(t, { coding = false } = {}) {
  const relay = relayServer('layout-recovery', { built: !process.argv.includes('--dev') })
  const profile = await mkdtemp(join(tmpdir(), 'relay-layout-recovery-'))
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
  const liveCalls = []
  const errors = []
  async function launch() {
    context = await chromium.launchPersistentContext(profile, { viewport: { width: 1320, height: 900 } })
    context.setDefaultTimeout(12000)
    await context.route(url + '/api/workspace-design', async (route) => {
      const body = route.request().postDataJSON()
      requests.push(body.request)
      if (requests.length === 1 && body.space === 'operations' && body.request === request)
        await route.fulfill({ json: { design } })
      else await route.abort()
    })
    await context.route(url + '/api/component-api', (route) => {
      liveCalls.push(route.request().postDataJSON())
      return route.abort()
    })
    context.on('request', (http) => {
      if (http.url() === url + '/api/component-api/test') validations.push(http.postDataJSON())
    })
    const page = context.pages()[0] ?? (await context.newPage())
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(url + '/#personal')
    await field(page, 'Message Relay').waitFor()
    if (coding) await click(page, 'Coding')
    else {
      await click(page, 'Operations')
      await click(page, 'Build with Codex')
      await prompt(page).waitFor()
    }
    return page
  }
  async function restart() {
    await context.close()
    context = undefined
    await relay.stop()
    assert.equal(await relay.start(), url)
    return launch()
  }
  return { page: await launch(), restart, requests, validations, liveCalls, errors }
}

async function enterRequest(page) {
  await page.getByRole('checkbox', { name: /Review and repair with Codex/ }).uncheck()
  await prompt(page).fill(request)
  await saved(page)
}

test('a checked layout and unfinished source survive a cold restart and wait for local review', async (t) => {
  const { page, restart, requests, validations, liveCalls, errors } = await fixture(t)
  await enterRequest(page)
  await click(page, 'Generate with Codex')
  await preview(page).getByText(design.name, { exact: true }).waitFor()
  assert.deepEqual(validations, localChecks)
  assert.equal(await readInstalled(page), null)
  await page.locator('.design-code summary').click()
  await field(page, 'Session counter source').fill(broken)
  await field(page, 'Session counter / sample API source').fill('')
  await prompt(page).fill(nextRequest)
  await saved(page)
  assert.equal(await canQuit(page), true)

  await installDifferentLayout(page)
  const reopened = await restart()
  const row = shelf(reopened).locator('.designer-copy').filter({ hasText: design.name })
  await click(row, 'Open layout draft')
  await recovery(reopened)
    .getByText(/installed design changed/)
    .waitFor()
  assert.equal(await preview(reopened).count(), 0)
  assert.equal(await field(reopened, 'Session counter source').count(), 0)
  assert.deepEqual(validations, localChecks)
  assert.equal(requests.length, 1)
  assert.equal(await button(reopened, 'Refine with Codex').isEnabled(), false)
  assert.deepEqual(await readInstalled(reopened), installed)

  await click(recovery(reopened), 'Resume layout draft')
  await preview(reopened)
    .getByText(/Keeping this preview replaces that design/)
    .waitFor()
  assert.deepEqual(validations, [...localChecks, ...localChecks])
  assert.equal(await field(reopened, 'Session counter source').inputValue(), broken)
  assert.equal(await field(reopened, 'Session counter / sample API source').inputValue(), '')
  assert.equal(await button(preview(reopened), 'Keep design').isEnabled(), false)
  assert.deepEqual(await readInstalled(reopened), installed)
  await click(reopened, 'Revert edits')
  await click(preview(reopened), 'Keep design')
  assert.deepEqual((await readInstalled(reopened)).current, design)
  assert.deepEqual((await readInstalled(reopened)).history[0].current, installed.current)
  await shelf(reopened).getByText(nextRequest, { exact: true }).waitFor()
  assert.equal(await shelf(reopened).getByText(design.name, { exact: true }).count(), 0)
  assert.equal(requests.length, 1)
  assert.deepEqual(liveCalls, [])
  assert.deepEqual(errors, [])
})

test('a preview save failure retains the submitted request for recovery', async (t) => {
  const { page, requests, validations, liveCalls, errors } = await fixture(t)
  await enterRequest(page)
  await page.evaluate(() => {
    const open = IDBFactory.prototype.open
    IDBFactory.prototype.open = function (name, ...args) {
      if (name === 'relay-designer') throw new Error('Scripted draft storage failure')
      return open.call(this, name, ...args)
    }
  })
  await click(page, 'Generate with Codex')
  await page
    .getByText('Could not save the layout preview. Your request has been kept.', { exact: true })
    .waitFor()
  assert.equal(await prompt(page).inputValue(), request)
  assert.equal(await preview(page).count(), 0)
  assert.equal(await readInstalled(page), null)
  assert.equal(await canQuit(page), false)
  assert.equal(requests.length, 1)
  assert.deepEqual(validations, localChecks)
  assert.deepEqual(liveCalls, [])
  assert.deepEqual(errors, [])
})

test('raw edits without a preview reopen after the installed components are replaced', async (t) => {
  const { page, restart, requests, validations, liveCalls, errors } = await fixture(t)
  await enterRequest(page)
  await click(page, 'Generate with Codex')
  await click(preview(page), 'Keep design')
  await page.locator('.design-code summary').click()
  await field(page, 'Session counter source').fill(broken)
  await saved(page)
  await installDifferentLayout(page)

  const reopened = await restart()
  await click(shelf(reopened), 'Open layout draft')
  await recovery(reopened)
    .getByText(/installed design changed/)
    .waitFor()
  await click(recovery(reopened), 'Resume layout draft')
  assert.equal(await field(reopened, 'Session counter source').inputValue(), broken)
  assert.equal(await preview(reopened).count(), 0)
  assert.deepEqual(await readInstalled(reopened), installed)
  assert.equal(requests.length, 1)
  assert.deepEqual(validations, localChecks)
  assert.deepEqual(liveCalls, [])
  assert.deepEqual(errors, [])
})

test('Coding keeps raw layout edits isolated between projects sharing an installed design', async (t) => {
  const { page, requests, validations, liveCalls, errors } = await fixture(t, { coding: true })
  const editor = page.locator('.design-code')
  async function create(name) {
    await page.locator('.side-bottom').getByText('New project').click()
    await page.getByRole('dialog').getByLabel('Project name', { exact: true }).fill(name)
    await click(page, 'Create project')
    await page.locator('header h1').filter({ hasText: name }).waitFor()
  }
  async function customize() {
    await page.keyboard.press('ControlOrMeta+,')
    await click(page, 'Workspace')
    await prompt(page).waitFor()
    await editor.locator('summary').click()
  }
  await page.evaluate((current) => {
    const data = { '["project-fixture","counter"]': '{"note":"private component state"}' }
    localStorage.setItem('relay:interface:v1', JSON.stringify({ current, data, history: [] }))
  }, design)
  await create('Layout project A')
  await customize()
  await field(editor, 'Session counter source').fill(broken)
  await saved(page)
  const layoutDraft = await page.evaluate(() => {
    const key = Object.keys(sessionStorage).find((key) => key.startsWith('relay:layout-draft:v1:coding:'))
    return sessionStorage.getItem(key)
  })
  assert.ok(layoutDraft)
  assert.doesNotMatch(layoutDraft, /private component state/)
  await page.keyboard.press('Escape')

  await create('Layout project B')
  await customize()
  assert.equal(await field(editor, 'Session counter source').inputValue(), counter.source)
  assert.equal(await button(shelf(page), 'Open layout draft').count(), 0)
  assert.equal(await recovery(page).count(), 0)
  await page.keyboard.press('Escape')

  await page.getByText('Layout project A', { exact: true }).first().click()
  await page.locator('header h1').filter({ hasText: 'Layout project A' }).waitFor()
  await page.keyboard.press('ControlOrMeta+,')
  await click(page, 'Workspace')
  assert.equal(await field(editor, 'Session counter source').inputValue(), broken)
  assert.deepEqual(requests, [])
  assert.deepEqual(validations, [])
  assert.deepEqual(liveCalls, [])
  assert.deepEqual(errors, [])
})

test('Today opens the saved layout without running its checks or changing the installed design', async (t) => {
  const { page, restart, requests, validations, liveCalls, errors } = await fixture(t)
  await enterRequest(page)
  await click(page, 'Generate with Codex')
  await preview(page).getByText(design.name, { exact: true }).waitFor()
  await saved(page)
  const reopened = await restart()
  await click(reopened, 'Today')
  await region(reopened, 'Continue working')
    .getByRole('button', { name: /^Layout · Session dashboard/ })
    .click()
  await button(recovery(reopened), 'Resume layout draft').waitFor()
  assert.equal(await preview(reopened).count(), 0)
  assert.equal(await readInstalled(reopened), null)
  assert.equal(requests.length, 1)
  assert.deepEqual(validations, localChecks)
  assert.deepEqual(liveCalls, [])
  assert.deepEqual(errors, [])
})
