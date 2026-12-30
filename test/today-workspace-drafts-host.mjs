// Persistent desktop Chromium and a disposable production Relay host, with one scripted reply.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const workspace = 'Client update'
const entryTitle = 'Weekly client draft'
const privateInput = 'Sensitive approval amounts for Project Bluejay'
const proposalPrompt = 'Reorder the fields for the weekly review.'
const routinePrompt = '  Add an approvals summary for Project Bluejay.\nKeep the budget mapping.  '
const operationsPrompt = 'Show the ownership matrix for Project Cypress.'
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

const button = (root, name) => root.getByRole('button', { name, exact: typeof name === 'string' })
const click = (root, name) => button(root, name).click()
const field = (root, name) => root.getByRole('textbox', { name, exact: true })
const region = (root, name) => root.getByRole('region', { name, exact: true })
const dialog = (root, name) => root.getByRole('dialog', { name, exact: true })
const workspaceList = (page) => page.getByRole('group', { name: 'Workspaces', exact: true })
const recent = (page) => region(page, 'Continue working')
const designer = (page) => region(page, 'Change routine')
const routineRequest = (page) => field(designer(page), 'Tell Relay what to change')
const fullRequest = (page) => field(region(page, 'Build a full workspace'), 'Describe your workspace')
const source = (page) => designer(page).getByRole('combobox', { name: 'Source for Budget', exact: true })
const awaitSaved = (page) =>
  region(page, 'Saved designer drafts').getByText('Saved on this device', { exact: true }).waitFor()

async function fixture(t) {
  const relay = relayServer('today-workspace-drafts', { built: !process.argv.includes('--dev') })
  const profile = await mkdtemp(join(tmpdir(), 'relay-today-workspace-drafts-'))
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

  async function launch() {
    context = await chromium.launchPersistentContext(profile, { viewport: { width: 1320, height: 900 } })
    context.setDefaultTimeout(12000)
    await context.route(url + '/api/desks/routine-assist', (route) => {
      const body = route.request().postDataJSON()
      requests.push(body)
      if (requests.length === 1 && body.mode === 'revise' && body.prompt === proposalPrompt)
        return route.fulfill({ json: { result: plan } })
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

  return { page: await launch(), restart, requests, mutations, errors }
}

async function prepareDrafts(page) {
  await click(page, 'Writing routine')
  await click(page, /^Client update/)
  await click(page, 'Create workspace')
  await field(page, 'Decisions needed').fill(privateInput)
  await field(page, 'Entry title').fill(entryTitle)
  await click(page, 'Talk to Relay')
  await routineRequest(page).fill(proposalPrompt)
  await click(designer(page), 'Suggest changes')
  await source(page).selectOption('2')
  await awaitSaved(page)
  await routineRequest(page).fill(routinePrompt)
  await awaitSaved(page)

  await click(workspaceList(page), 'Operations')
  await click(page, 'Build with Codex')
  await click(page, 'Full workspace')
  await fullRequest(page).fill(operationsPrompt)
  await awaitSaved(page)
  await click(workspaceList(page), 'Today')
  await field(page, 'Message Relay').waitFor()
}

async function searchDrafts(page) {
  await click(recent(page), 'All drafts')
  const list = dialog(page, 'Drafts')
  const search = list.getByRole('combobox', { name: 'Search drafts', exact: true })
  await search.waitFor()
  assert.equal(await search.evaluate((input) => input === document.activeElement), true)
  return { list, search, options: list.getByRole('option') }
}

async function selectDraft(page, query, name) {
  const { list, search, options } = await searchDrafts(page)
  await search.fill(query)
  const match = list.getByRole('option', { name })
  await match.waitFor()
  assert.equal(await options.count(), 1)
  assert.equal(await search.getAttribute('aria-activedescendant'), await match.getAttribute('id'))
  await search.press('Enter')
  await list.waitFor({ state: 'hidden' })
}

async function waitForFocusedRequest(page, label, value) {
  await page.waitForFunction(
    ({ label, value }) =>
      document.activeElement instanceof HTMLTextAreaElement &&
      document.activeElement.getAttribute('aria-label') === label &&
      document.activeElement.value === value,
    { label, value },
  )
}

test('Today distinguishes long report titles and finds their endings after restart', async (t) => {
  const { page, restart, requests, mutations, errors } = await fixture(t)
  const prefix =
    'Weekly steering committee update for the city centre redevelopment programme and supplier readiness review · '
  const first = prefix + 'Limehouse'
  const second = prefix + 'Paddington'
  await click(page, 'Writing routine')
  await click(page, /^Client update/)
  await click(page, 'Create workspace')
  await field(page, 'Entry title').fill(first)
  await field(page, 'Decisions needed').fill(privateInput)
  await click(workspaceList(page), 'Today')
  const other = await page.context().newPage()
  await other.goto(page.url())
  await click(workspaceList(other), workspace)
  await field(other, 'Entry title').fill(second)
  await field(other, 'Decisions needed').fill('Private supplier quote')
  await click(workspaceList(other), 'Today')
  await button(recent(other), /^Entry ·/)
    .nth(1)
    .waitFor()
  const reopened = await restart()
  await reopened.setViewportSize({ width: 840, height: 560 })
  const cards = recent(reopened)
  await button(cards, /^Entry ·/)
    .nth(1)
    .waitFor()
  await reopened.evaluate(() => document.fonts.ready.then(() => undefined))
  for (const title of [first, second]) {
    const card = button(cards, 'Entry · ' + title + ' · ' + workspace)
    assert.equal(await card.count(), 1)
    assert.equal(await card.locator('strong').getAttribute('title'), title)
    assert.ok(
      await card.evaluate((el) => {
        const heading = el.querySelector('strong')
        const walker = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT)
        let last
        while (walker.nextNode()) last = walker.currentNode
        const end = document.createRange()
        end.selectNodeContents(last)
        end.setStart(last, last.length - 1)
        const bounds = heading.getBoundingClientRect()
        const letter = end.getBoundingClientRect()
        return (
          el.scrollWidth <= el.clientWidth && letter.left >= bounds.left && letter.right <= bounds.right + 1
        )
      }),
    )
  }
  assert.doesNotMatch(await cards.ariaSnapshot(), /Bluejay|supplier quote|Earlier|Most recent/)
  const { list, search, options } = await searchDrafts(reopened)
  await search.fill('steering committee')
  assert.equal(await options.count(), 2)
  assert.doesNotMatch(await list.ariaSnapshot(), /Bluejay|supplier quote|Earlier|Most recent/)
  await search.fill('Bluejay')
  await list.getByText('No matching drafts.', { exact: true }).waitFor()
  for (const ending of ['Paddington', 'Limehouse']) {
    await search.fill(ending.toLowerCase())
    assert.equal(await options.count(), 1)
    assert.ok((await options.innerText()).includes(ending))
    assert.equal(await search.getAttribute('aria-activedescendant'), await options.getAttribute('id'))
  }
  await search.press('Enter')
  const review = dialog(reopened, 'Review browser draft')
  await review.getByRole('heading', { name: first, exact: true }).waitFor()
  assert.equal(await field(review, 'Decisions needed').inputValue(), privateInput)
  await click(review, 'Reopen draft')
  await review.waitFor({ state: 'hidden' })
  assert.equal(await field(reopened, 'Entry title').inputValue(), first)
  assert.equal(await field(reopened, 'Decisions needed').inputValue(), privateInput)
  assert.deepEqual(requests, [])
  assert.deepEqual(mutations, ['create'])
  assert.deepEqual(errors, [])
})

test('Today finds drafts across workspaces after a full quit and reveals private text only when opened', async (t) => {
  const { page, restart, requests, mutations, errors } = await fixture(t)
  await prepareDrafts(page)
  const reopened = await restart()

  const cards = recent(reopened).getByRole('button', { name: /^(?!All drafts$).+/ })
  await button(recent(reopened), /Workspace request.*Operations|Operations.*Workspace request/).waitFor()
  assert.equal(await cards.count(), 3)
  const visibleCards = await cards.allTextContents()
  assert.match(visibleCards[0], /Workspace request/)
  assert.match(visibleCards[1], /Routine request/)
  assert.match(visibleCards[2], /Friday notes/)
  assert.doesNotMatch(await recent(reopened).textContent(), /Project Bluejay|Project Cypress/)
  assert.equal(await field(reopened, 'Message Relay').inputValue(), '')

  const { list, search, options } = await searchDrafts(reopened)
  await options.nth(3).waitFor()
  assert.equal(await options.count(), 4)
  assert.doesNotMatch(await list.textContent(), /Project Bluejay|Project Cypress/)
  await search.fill(workspace)
  await list.getByRole('option', { name: /(?=.*Client update)(?=.*Weekly client draft)/ }).waitFor()
  assert.equal(await options.count(), 3)
  assert.equal(await list.getByRole('option', { name: /(?=.*Client update)(?=.*Friday notes)/ }).count(), 1)
  assert.equal(
    await list.getByRole('option', { name: /(?=.*Client update)(?=.*Routine request)/ }).count(),
    1,
  )
  for (const text of [privateInput, 'Project Bluejay', 'Project Cypress']) {
    await search.fill(text)
    await list.getByText('No matching drafts.', { exact: true }).waitFor()
    assert.equal(await options.count(), 0)
  }
  await search.press('Escape')
  await list.waitFor({ state: 'hidden' })

  await click(reopened, 'Search chats')
  const chats = dialog(reopened, 'Search chats')
  const chatSearch = chats.getByRole('combobox', { name: 'Search chats', exact: true })
  for (const text of [entryTitle, privateInput, 'Project Bluejay', 'Project Cypress']) {
    await chatSearch.fill(text)
    assert.equal(await chats.getByRole('option').count(), 0)
  }
  await chatSearch.press('Escape')
  await chats.waitFor({ state: 'hidden' })

  await selectDraft(reopened, entryTitle, /(?=.*Client update)(?=.*Weekly client draft)/)
  const review = dialog(reopened, 'Review browser draft')
  await review.getByRole('heading', { name: entryTitle, exact: true }).waitFor()
  assert.equal(await review.evaluate((panel) => panel.contains(document.activeElement)), true)
  assert.equal(await field(review, 'Decisions needed').inputValue(), privateInput)
  assert.equal(await reopened.getByLabel('Entry title', { exact: true }).inputValue(), '')
  await click(review, 'Reopen draft')
  await review.waitFor({ state: 'hidden' })
  assert.equal(await field(reopened, 'Entry title').inputValue(), entryTitle)
  assert.equal(await field(reopened, 'Decisions needed').inputValue(), privateInput)

  await click(workspaceList(reopened), 'Today')
  await selectDraft(reopened, plan.routine.name, /(?=.*Client update)(?=.*Friday notes)/)
  assert.equal(await source(reopened).inputValue(), '2')
  await designer(reopened).getByText(proposalPrompt, { exact: true }).waitFor()
  assert.equal(await routineRequest(reopened).inputValue(), '')
  assert.equal(await button(workspaceList(reopened), workspace).getAttribute('aria-current'), 'page')

  await click(workspaceList(reopened), 'Today')
  await selectDraft(reopened, 'Routine request', /(?=.*Client update)(?=.*Routine request)/)
  await waitForFocusedRequest(reopened, 'Tell Relay what to change', routinePrompt)
  assert.equal(await button(designer(reopened), 'Apply changes').isDisabled(), true)
  assert.equal(await button(workspaceList(reopened), workspace).getAttribute('aria-current'), 'page')

  await click(workspaceList(reopened), 'Today')
  await selectDraft(reopened, 'Operations', /(?=.*Operations)(?=.*Workspace request)/)
  await waitForFocusedRequest(reopened, 'Describe your workspace', operationsPrompt)
  assert.equal(await button(reopened, 'Full workspace').getAttribute('aria-pressed'), 'true')
  assert.equal(await button(workspaceList(reopened), 'Operations').getAttribute('aria-current'), 'page')
  assert.equal(await region(reopened, 'Workspace frontend').count(), 0)

  assert.deepEqual(
    requests.map(({ mode, prompt }) => [mode, prompt]),
    [['revise', proposalPrompt]],
  )
  assert.doesNotMatch(JSON.stringify(requests), /Project Bluejay|Project Cypress/)
  assert.deepEqual(mutations, ['create'])
  assert.deepEqual(errors, [])
})
