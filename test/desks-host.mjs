// Build first. Each trial owns a real loopback host, HOME and SQLite database.
// No provider, network interception, seeded records or shared user files.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

async function read(url) {
  const response = await fetch(url + '/api/desks')
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  return response.json()
}

async function write(url, action, status = 200) {
  const response = await fetch(url + '/api/desks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: url },
    body: JSON.stringify(action),
  })
  const data = await response.json()
  assert.equal(response.status, status, data.error)
  if (status !== 200) assert.ok(data.error)
  return data.result
}

async function launch(t) {
  const relay = relayServer('desks-ui', { built: true })
  let browser
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  browser = await chromium.launch()
  const errors = []
  const context = await browser.newContext({
    viewport: { width: 1320, height: 840 },
    reducedMotion: 'reduce',
  })
  context.setDefaultTimeout(7000)
  context.on('weberror', (event) => errors.push(event.error().message))
  return { relay, url, errors, context }
}

test('desk HTTP writes survive restart, reject stale editors and keep item bodies out of coding snapshots', async (t) => {
  const relay = relayServer('desks-http', { built: true })
  t.after(() => relay.cleanup())
  const url = await relay.start()
  const endpoint = url + '/api/desks'
  const empty = { content: [], operations: [], revision: 0 }
  assert.deepEqual(await read(url), empty)
  const item = {
    id: randomUUID(),
    revision: 0,
    stage: 'draft',
    title: 'Draft release notes',
    body: 'Unpublished ' + randomUUID(),
    label: 'Newsletter',
    date: '',
    archived: false,
  }
  const create = { space: 'content', requestId: randomUUID(), item }
  const outside = await fetch(endpoint, {
    method: 'POST',
    headers: { Origin: 'https://other.invalid', 'Content-Type': 'application/json' },
    body: JSON.stringify(create),
  })
  assert.equal(outside.status, 403)
  for (const extra of [
    { document: { title: 'private', body: 'notes' } },
    { previous: 'private' },
    { project: 'demo' },
  ]) {
    const denied = await fetch(endpoint + '/assist', {
      method: 'POST',
      headers: { Origin: url, 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'view', space: 'operations', prompt: 'Make a board', ...extra }),
    })
    assert.equal(denied.status, 400)
    assert.match((await denied.json()).error, /Check the request/)
  }
  const offline = await fetch(endpoint + '/assist', {
    method: 'POST',
    headers: { Origin: url, 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'draft', space: 'content', prompt: 'Suggest release notes' }),
  })
  assert.equal(offline.ok, false)
  assert.match((await offline.json()).error, /Connect the Default Codex account/)
  await write(url, { ...create, item: { ...item, stage: 'scheduled' } }, 400)
  await write(url, { ...create, space: 'operations' }, 400)
  await write(url, { ...create, item: { ...item, body: 'x'.repeat(512 * 1024) } }, 413)
  assert.deepEqual(await read(url), empty)

  const original = await write(url, create)
  assert.equal(original.revision, 1)
  const edit = {
    space: 'content',
    requestId: randomUUID(),
    item: { ...item, revision: original.revision, stage: 'review' },
  }
  const updated = await write(url, edit)
  assert.equal(updated.revision, 2)
  await write(url, { ...edit, requestId: randomUUID() }, 409)
  await write(url, { ...create, item: { ...item, title: 'Unexpected redirect' } }, 409)
  const snapshot = await relay.state()
  assert.equal(snapshot.deskRevision, 2)
  assert.ok(!JSON.stringify(snapshot).includes(item.body))

  await relay.stop()
  assert.equal(await relay.start(), url)
  assert.deepEqual(await write(url, create), original)
  assert.deepEqual(await write(url, edit), updated)
  assert.deepEqual(await read(url), { content: [updated], operations: [], revision: 2 })
})

test(
  'desktop workspaces preserve edits, update Today and reopen saved records after a host restart',
  { timeout: 90000 },
  async (t) => {
    const { relay, url, errors, context } = await launch(t)
    const repo = join(relay.home, 'Orchard')
    execFileSync('git', ['init', '--quiet', '-b', 'main', repo], { env: relay.env })
    const page = await context.newPage()
    const button = (name, scope = page) => scope.getByRole('button', { name, exact: true })
    const click = (name, scope) => button(name, scope).click()
    const switchTo = (name) => click(name, page.locator('.desk-side'))
    const field = (name) =>
      name.endsWith(' date')
        ? page.getByLabel(name, { exact: true })
        : page.getByRole(['Stage', 'Date range', 'Saved views'].includes(name) ? 'combobox' : 'textbox', {
            name,
            exact: true,
          })
    const post = 'Release notes for Orchard'
    const task = 'Get final approval'
    await page.goto(url)
    const date = await page.evaluate(() => {
      const now = new Date()
      return [
        now.getFullYear(),
        String(now.getMonth() + 1).padStart(2, '0'),
        String(now.getDate()).padStart(2, '0'),
      ].join('-')
    })

    await click('Open repository', page.locator('.side-bottom'))
    const picker = page.getByRole('dialog', { name: 'Open repository' })
    await picker.getByPlaceholder('~/Projects/my-app').fill(repo)
    await click('Open repository', picker)
    await page.getByRole('heading', { name: 'Orchard' }).waitFor()
    const coding = field('First assignment')
    await coding.fill('Review the release workflow')
    await click('Switch workspace')
    await click('Content')
    await page.getByRole('region', { name: 'Editorial board' }).waitFor()
    assert.equal(await page.locator('.cd-post').count(), 0)
    assert.deepEqual(await read(url), { content: [], operations: [], revision: 0 })
    await click('New post')
    await field('Title').fill(post)
    await field('Channel').fill('Newsletter')
    await field('Publish date').fill(date)
    await field('Stage').selectOption('scheduled')
    await field('Draft').fill('Behind the scenes at Orchard.')
    await field('Ask Codex in Content').fill('Suggest a title for release day')

    await switchTo('Operations')
    await page.getByText('No tasks yet', { exact: true }).waitFor()
    assert.equal(await field('Ask Codex in Operations').inputValue(), '')
    await click('New task')
    await field('Title').fill(task)
    await field('Owner').fill('Editorial')
    await field('Due date').fill(date)
    await field('Stage').selectOption('doing')
    await field('Notes').fill('Review the last paragraph.')
    await switchTo('Content')
    assert.equal(await field('Title').inputValue(), post)
    assert.equal(await field('Draft').inputValue(), 'Behind the scenes at Orchard.')
    assert.equal(await field('Ask Codex in Content').inputValue(), 'Suggest a title for release day')
    assert.equal((await read(url)).revision, 0)
    await click('Save post')
    await page.getByRole('region', { name: 'Scheduled' }).getByText(post, { exact: true }).waitFor()
    await click('Calendar')
    const calendar = page.getByRole('region', { name: 'Publishing week' })
    const entry = calendar.getByRole('region', { name: date }).getByText(post, { exact: true })
    await entry.waitFor()
    await click('Next week', calendar)
    assert.equal(await entry.count(), 0)
    await click('Today', calendar)
    await entry.waitFor()
    await click('Customize')
    await field('View name').fill('Newsletter schedule')
    await field('Channel contains').fill('news')
    await field('Stage').selectOption('scheduled')
    await field('Date range').selectOption('today')
    await click('Save view')
    await entry.waitFor()
    assert.equal(await field('Saved views').inputValue(), 'Newsletter schedule')

    await switchTo('Operations')
    assert.equal(await field('Title').inputValue(), task)
    assert.equal(await field('Notes').inputValue(), 'Review the last paragraph.')
    await click('Save task')
    await button('Mark ' + task + ' done').waitFor()
    assert.equal(await field('Saved views').count(), 0)
    await click('Board')
    await page
      .getByRole('region', { name: 'In progress' })
      .getByRole('button', { name: /^Open task Get final approval/ })
      .waitFor()
    await switchTo('Today')
    await page.getByText(post, { exact: true }).waitFor()
    await page.getByText(task, { exact: true }).waitFor()
    await switchTo('Coding')
    assert.equal(await coding.inputValue(), 'Review the release workflow')
    await click('Switch workspace')
    await click('Content')
    await entry.waitFor()
    await relay.restart(page)
    assert.equal(await field('Saved views').inputValue(), 'Newsletter schedule')
    await entry.click()
    assert.equal(await field('Channel').inputValue(), 'Newsletter')
    assert.equal(await field('Stage').inputValue(), 'scheduled')
    assert.equal(await field('Publish date').inputValue(), date)
    const ask = field('Ask Codex in Content')
    assert.equal(await ask.inputValue(), 'Suggest a title for release day')
    const submitted = page.waitForRequest((req) => req.url() === url + '/api/desks/assist')
    await click('Send to Codex')
    assert.deepEqual((await submitted).postDataJSON(), {
      mode: 'draft',
      space: 'content',
      document: { title: post, body: 'Behind the scenes at Orchard.' },
      prompt: 'Suggest a title for release day',
    })
    await page.getByText(/Connect the Default Codex account/).waitFor()
    assert.equal(await ask.inputValue(), 'Suggest a title for release day')
    assert.equal((await read(url)).revision, 2)
    await click('Cancel')
    await switchTo('Operations')
    await click('Mark ' + task + ' done')
    await button('Reopen ' + task).waitFor()
    await switchTo('Today')
    await page.getByText(post, { exact: true }).waitFor()
    assert.equal(await page.getByText(task, { exact: true }).count(), 0)
    const saved = await read(url)
    assert.equal(saved.content.length, 1)
    assert.equal(saved.operations.length, 1)
    assert.equal(saved.operations[0].stage, 'done')
    assert.equal(saved.operations[0].label, 'Editorial')
    assert.equal(saved.operations[0].date, date)
    assert.equal(saved.content[0].body, 'Behind the scenes at Orchard.')
    assert.equal((await relay.state()).projects.find((p) => p.cwd === repo).tasks.length, 0)
    assert.deepEqual(errors, [])
  },
)

test(
  'Operations works without a repository and stays current across separate desktop and narrow windows',
  { timeout: 60000 },
  async (t) => {
    const { relay, url, errors, context } = await launch(t)
    const desktop = await context.newPage()
    await desktop.goto(url)
    const button = (page, name) => page.getByRole('button', { name, exact: true })
    await button(desktop, 'Switch workspace').press('Enter')
    await button(desktop, 'Operations').press('Enter')
    await desktop.getByText('No tasks yet', { exact: true }).waitFor()
    const mobile = await context.newPage()
    await mobile.setViewportSize({ width: 375, height: 720 })
    await mobile.goto(url)
    const empty = mobile.getByText('No tasks yet', { exact: true })
    await empty.waitFor()
    assert.equal((await relay.state()).projects.filter((p) => !p.demo).length, 0)
    const title = 'Confirm all attendees'
    await button(desktop, 'New task').click()
    await desktop.getByLabel('Title', { exact: true }).fill(title)
    await button(desktop, 'Save task').click()
    // The second page has made no local changes. It should receive the new
    // commit via the host stream and fetch the matching revision on its own.
    const mark = 'Mark ' + title + ' done'
    await button(mobile, mark).waitFor()
    const fits = () => mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
    assert.ok(await fits())
    await button(mobile, mark).click()
    await button(desktop, 'Reopen ' + title).waitFor()
    await button(desktop, 'Reopen ' + title).press('Space')
    await button(mobile, mark).waitFor()
    await mobile.getByRole('button', { name: /^Open task Confirm all attendees/ }).click()
    assert.ok(await fits())
    await mobile.getByRole('textbox', { name: 'Notes', exact: true }).fill('Keep this draft across a reload.')
    await mobile.reload()
    assert.equal(
      await mobile.getByRole('textbox', { name: 'Notes', exact: true }).inputValue(),
      'Keep this draft across a reload.',
    )
    assert.equal((await read(url)).operations[0].body, '')
    await button(mobile, 'Save task').click()
    await button(mobile, mark).waitFor()
    const result = await read(url)
    assert.equal(result.operations.length, 1)
    assert.equal(result.operations[0].revision, 4)
    assert.equal(result.operations[0].body, 'Keep this draft across a reload.')

    // An open editor must never silently replace a concurrent revision.
    const open = (page) => page.getByRole('button', { name: /^Open task Confirm all attendees/ }).click()
    await open(mobile)
    const notes = mobile.getByRole('textbox', { name: 'Notes', exact: true })
    await notes.fill('My unfinished local notes.')
    await desktop.reload()
    await open(desktop)
    const otherNotes = desktop.getByRole('textbox', { name: 'Notes', exact: true })
    assert.equal(await otherNotes.inputValue(), result.operations[0].body)
    await otherNotes.fill('Confirmed at the front desk.')
    await button(desktop, 'Save task').click()
    await button(mobile, 'Load saved version').waitFor()
    assert.equal(await notes.inputValue(), 'My unfinished local notes.')
    await button(mobile, 'Save task').click()
    await mobile.getByText(/This item changed/).waitFor()
    assert.equal(await notes.inputValue(), 'My unfinished local notes.')
    await button(mobile, 'Load saved version').click()
    assert.equal(await notes.inputValue(), 'My unfinished local notes.')
    await button(mobile, 'Discard changes and load saved version').click()
    assert.equal(await notes.inputValue(), 'Confirmed at the front desk.')
    await button(mobile, 'Archive').click()
    await desktop.getByText('No tasks yet', { exact: true }).waitFor()
    await button(desktop, 'Archive (1)').click()
    await desktop.getByRole('button', { name: /Confirm all attendees.*Restore/ }).click()
    await button(mobile, mark).waitFor()
    const restored = await read(url)
    assert.equal(restored.operations.length, 1)
    assert.equal(restored.operations[0].archived, false)
    assert.equal(restored.operations[0].revision, 7)
    assert.equal(restored.operations[0].body, 'Confirmed at the front desk.')
    assert.deepEqual(errors, [])
  },
)

test('create a blank workspace from Coding, keep its identity and isolate builder prompts', async (t) => {
  const { relay, url, errors, context } = await launch(t)
  const page = await context.newPage()
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  await page.goto(url)
  await click('Switch workspace')
  await click('New workspace')
  const name = page.getByRole('textbox', { name: 'Workspace name' })
  await name.fill('content')
  await click('Create')
  await page.getByText('This workspace name is already in use.').waitFor()
  await name.fill('Client research')
  await click('Create')
  await page.getByRole('button', { name: 'Client research', exact: true }).waitFor()
  const [{ id }] = (await relay.state()).customSpaces
  assert.match(id, /^custom-/)
  const root = page.locator('.desk-home:not([hidden])')
  assert.equal(await root.getAttribute('data-design-space'), id)
  const prompt = page.getByRole('textbox', { name: 'Describe your workspace' })
  await prompt.fill('/ui Build a reference tracker')
  assert.equal(await prompt.inputValue(), 'Build a reference tracker')
  const generation = page.waitForRequest(url + '/api/workspace-design')
  await click('Generate with Codex')
  const body = (await generation).postDataJSON()
  assert.equal(body.space, id)
  assert.equal(body.request, 'Build a reference tracker')
  assert.ok(!JSON.stringify(body).includes('Client research'))
  await root.getByText('Connect the Default Codex account to continue.').waitFor()
  await click('Today')
  await root.getByRole('heading', { name: 'Today', exact: true }).waitFor()
  await click('Build with Codex')
  assert.equal(await prompt.inputValue(), '')
  await click('Client research')
  assert.equal(await prompt.inputValue(), 'Build a reference tracker')
  await relay.restart(page)
  await page.getByRole('button', { name: 'Client research', exact: true }).waitFor()
  assert.equal(await root.getAttribute('data-design-space'), id)
  const invalid = await fetch(url + '/api/workspace-design', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: url },
    body: JSON.stringify({ space: 'custom-' + randomUUID(), request: 'Create a chart' }),
  })
  assert.equal(invalid.status, 400)
  assert.match((await invalid.json()).error, /Unknown workspace/)
  const second = await context.newPage()
  await second.goto(url)
  await second.getByRole('button', { name: 'Client research', exact: true }).waitFor()
  await click('New workspace')
  await name.fill('Interviews')
  await click('Create')
  await second.getByRole('button', { name: 'Interviews', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Interviews', exact: true }).waitFor()
  assert.equal((await relay.state()).customSpaces.length, 2)
  assert.equal(await second.locator('.desk-home:not([hidden])').getAttribute('data-design-space'), id)
  assert.deepEqual(await read(url), { content: [], operations: [], revision: 0 })
  assert.deepEqual(errors, [])
})
