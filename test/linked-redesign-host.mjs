// Production Relay and a disposable Chromium profile. Linked replies are scripted offline.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const projectName = 'Lantern launch'
const planTitle = 'Launch Lantern Desk'
const taskTitle = 'Prepare the announcement'
const updateTitle = 'Lantern Desk client update'
const draft = 'Private note in another window\nKeep the wording here for review.'
const savedDate = '2027-03-12'
const firstPrompt = 'Give me a launch schedule, announcement board and client messages view.'
const nextPrompt =
  'Add an announcement checklist and rename Owner to Contact in Client messages. Keep the other views and records.'

const firstViews = [
  {
    name: 'Launch schedule',
    kinds: ['plan', 'task', 'update'],
    layout: 'timeline',
    labels: { date: 'Milestone' },
  },
  { name: 'Announcement board', kinds: ['task'], layout: 'board' },
  { name: 'Client messages', kinds: ['update'], layout: 'list', labels: { body: 'Draft copy' } },
]
const nextViews = [
  firstViews[0],
  firstViews[1],
  { ...firstViews[2], labels: { ...firstViews[2].labels, owner: 'Contact' } },
  { name: 'Announcement checklist', kinds: ['task'], layout: 'list' },
]

const button = (root, name) => root.getByRole('button', { name, exact: true })
const click = (root, name) => button(root, name).click()
const workspace = (page) => page.getByRole('dialog', { name: projectName, exact: true })
const record = (page) => page.getByRole('dialog', { name: 'Record details', exact: true })
const conversation = (page) => workspace(page).getByRole('region', { name: 'Workspace conversation' })
const canvas = (page) => workspace(page).getByRole('region', { name: 'Workspace records' })
const nav = (page) => canvas(page).getByRole('navigation', { name: 'Views', exact: true })
const include = (page, title) =>
  conversation(page).getByRole('checkbox', { name: 'Include ' + title, exact: true })
const replace = (page) =>
  conversation(page).getByRole('checkbox', { name: 'Replace current views', exact: true })
const apply = (page) => button(conversation(page), 'Apply selected')
const copy = (page) => record(page).getByRole('textbox', { name: 'Draft copy', exact: true })

async function fixture(t) {
  const relay = relayServer('linked-redesign', { built: true })
  const requests = []
  const errors = []
  let context
  t.after(() => relay.cleanup(context))
  const url = await relay.start()

  async function launch() {
    context = await chromium.launchPersistentContext(join(relay.home, 'profile'), {
      viewport: { width: 1320, height: 900 },
    })
    context.setDefaultTimeout(12_000)
    context.on('weberror', (error) => errors.push(error.error().message))
    await context.route(url + '/api/desks/linked-assist', (route) => {
      const body = route.request().postDataJSON()
      requests.push(body)
      const initial = requests.length === 1 && body.prompt === firstPrompt
      const followup = requests.length === 2 && body.prompt === nextPrompt
      if (!initial && !followup) return route.abort()
      const task = body.items.find(({ title }) => title === taskTitle)
      return route.fulfill({
        json: {
          result: {
            answer: initial
              ? 'Here are three views of the launch.'
              : 'The checklist fits alongside the existing launch views.',
            citations: task ? [{ id: task.id, revision: task.revision, quote: task.body }] : [],
            changes: [],
            views: initial ? firstViews : nextViews,
          },
        },
      })
    })
    for (const path of ['/api/desks/routine-assist', '/api/workspace-design']) {
      await context.route(url + path, (route) => {
        requests.push(route.request().postDataJSON())
        return route.abort()
      })
    }
    const page = context.pages()[0] ?? (await context.newPage())
    await page.goto(url + '/#start')
    await button(page, 'Import a plan').waitFor()
    return page
  }

  async function restart() {
    await context.close()
    context = undefined
    await relay.stop()
    assert.equal(await relay.start(), url)
    return launch()
  }

  return { page: await launch(), restart, requests, errors }
}

async function readSaved(page) {
  return page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open('relay-linked', 1)
        open.onerror = () => reject(open.error)
        open.onsuccess = () => {
          const database = open.result
          const tx = database.transaction('projects', 'readonly')
          const rows = tx.objectStore('projects').getAll()
          tx.onabort = () => {
            database.close()
            reject(tx.error)
          }
          tx.oncomplete = () => {
            database.close()
            if (rows.result.length === 1) resolve(rows.result[0])
            else reject(Error('The test expected one saved project.'))
          }
        }
      }),
  )
}

async function openProject(page) {
  await page
    .getByRole('combobox', { name: 'Open linked workspace', exact: true })
    .selectOption({ label: projectName })
  await workspace(page).waitFor()
}

async function ask(page, question) {
  await conversation(page)
    .getByRole('textbox', { name: 'Ask about this workspace', exact: true })
    .fill(question)
  await click(conversation(page), 'Ask Relay')
  await conversation(page).getByText(question, { exact: true }).waitFor()
  await replace(page).waitFor()
  assert.equal(await replace(page).isChecked(), false)
  assert.equal(await apply(page).isDisabled(), true)
}

async function assertViews(page, views) {
  const expected = views.map(({ name }) => name)
  await button(nav(page), expected.at(-1)).waitFor()
  assert.deepEqual(await nav(page).getByRole('button').allTextContents(), expected)
}

function scoped(items, titles) {
  const selected = items.filter(({ title }) => titles.includes(title))
  return selected.map(({ source, links, ...item }) => ({
    ...item,
    links: links.filter((id) => selected.some((peer) => peer.id === id)),
  }))
}

test('an additive linked redesign rolls back a failed save, preserves records and drafts, and can be undone after restart', async (t) => {
  const { page, restart, requests, errors } = await fixture(t)
  await click(page, 'Import a plan')
  await click(page, 'Try a sample plan')
  await page.getByText('Import preview', { exact: true }).waitFor()
  await page.getByRole('textbox', { name: 'Workspace name', exact: true }).fill(projectName)
  await click(page, 'Create workspace')
  await workspace(page).waitFor()
  assert.deepEqual(requests, [])

  await click(canvas(page), 'Open ' + taskTitle)
  await record(page).getByLabel('Date', { exact: true }).fill(savedDate)
  await click(record(page), 'Save changes')
  await record(page).waitFor({ state: 'hidden' })
  const baseline = (await readSaved(page)).project
  assert.equal(baseline.items.find(({ title }) => title === taskTitle).date, savedDate)

  await include(page, planTitle).check()
  await include(page, taskTitle).check()
  await ask(page, firstPrompt)
  assert.deepEqual(requests[0].items, scoped(baseline.items, [planTitle, taskTitle]))
  assert.deepEqual(requests[0].views, baseline.views)
  await replace(page).check()
  await apply(page).click()
  await assertViews(page, firstViews)
  const before = await readSaved(page)
  assert.deepEqual(before.project.views, firstViews)
  assert.deepEqual(before.project.items, baseline.items)

  const [other] = await Promise.all([
    page.waitForEvent('popup'),
    page.evaluate(() => {
      window.open(location.origin + '/#start', '_blank', 'popup')
    }),
  ])
  await openProject(other)
  await click(nav(other), 'Client messages')
  await click(canvas(other), 'Open ' + updateTitle)
  await copy(other).fill(draft)
  await record(other).getByText('Draft on this device', { exact: true }).waitFor()
  await workspace(page).locator('.lk-edits button').waitFor()

  await include(page, planTitle).uncheck()
  await include(page, updateTitle).check()
  await ask(page, nextPrompt)
  assert.deepEqual(requests[1].items, scoped(before.project.items, [taskTitle, updateTitle]))
  assert.deepEqual(requests[1].views, firstViews)
  assert.doesNotMatch(
    JSON.stringify(requests),
    /Private note in another window|\(sample\)\.(?:csv|md)|"source"/,
  )
  await conversation(page)
    .getByText(/Owner label.*Contact/)
    .waitFor()
  await page.setViewportSize({ width: 840, height: 560 })

  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    window.failedLinkedWrites = 0
    IDBObjectStore.prototype.put = function (...args) {
      if (this.transaction.db.name === 'relay-linked' && this.name === 'projects') {
        window.failedLinkedWrites++
        throw new DOMException('Injected storage failure', 'QuotaExceededError')
      }
      return put.apply(this, args)
    }
    window.restoreLinkedPut = () => {
      IDBObjectStore.prototype.put = put
    }
  })
  await replace(page).check()
  await apply(page).click()
  const failure = conversation(page)
    .getByRole('alert')
    .filter({ hasText: 'Could not complete the change in local project storage.' })
  await failure.waitFor()
  for (const target of [failure, apply(page)]) {
    assert.ok(
      await target.evaluate((el) => {
        const { x, width, top, bottom } = el.getBoundingClientRect()
        return [top + 2, bottom - 2].every((y) => el.contains(document.elementFromPoint(x + width / 2, y)))
      }),
      'Keep the storage error and retry action in view together',
    )
  }
  assert.ok(await failure.evaluate((el) => el === document.activeElement))
  assert.equal(await page.evaluate(() => window.failedLinkedWrites), 1)
  await assertViews(page, firstViews)
  assert.equal(await button(nav(page), 'Announcement checklist').count(), 0)
  assert.deepEqual(await readSaved(page), before)
  assert.equal(await copy(other).inputValue(), draft)
  assert.equal(await replace(page).isChecked(), true)

  await page.evaluate(() => window.restoreLinkedPut())
  await page.keyboard.press('Tab')
  assert.ok(await apply(page).evaluate((el) => el === document.activeElement))
  await page.keyboard.press('Enter')
  await assertViews(page, nextViews)
  assert.ok(
    await nav(page).evaluate((el) => {
      const bounds = el.getBoundingClientRect()
      return [...el.querySelectorAll('button')].every((button) => {
        const { left, right } = button.getBoundingClientRect()
        return left >= bounds.left && right <= bounds.right && button.scrollWidth <= button.clientWidth
      })
    }),
    'All four view names fit the compact workspace without horizontal scrolling',
  )
  const after = await readSaved(page)
  assert.equal(after.project.revision, before.project.revision + 1)
  assert.deepEqual(after.project.views, nextViews)
  assert.deepEqual(after.project.items, before.project.items)
  assert.deepEqual(after.undo.views, firstViews)
  assert.equal(await copy(other).inputValue(), draft)
  assert.equal(requests.length, 2)

  const reopened = await restart()
  await openProject(reopened)
  await assertViews(reopened, nextViews)
  await click(nav(reopened), 'Announcement checklist')
  assert.equal(await button(canvas(reopened), 'Open ' + planTitle).count(), 0)
  await click(canvas(reopened), 'Open ' + taskTitle)
  assert.equal(await record(reopened).getByLabel('Date', { exact: true }).inputValue(), savedDate)
  assert.match(
    await record(reopened).locator('summary').textContent(),
    /Lantern Desk launch \(sample\)\.csv · Line 3/,
  )
  assert.match(await record(reopened).locator('pre').textContent(), /2027-03-11/)
  await click(record(reopened), 'Close record')
  await click(nav(reopened), 'Client messages')
  await canvas(reopened).getByText('Contact', { exact: true }).waitFor()
  await click(canvas(reopened), 'Open ' + updateTitle)
  assert.equal(await record(reopened).getByLabel('Contact', { exact: true }).inputValue(), 'Mina')
  assert.equal(
    await copy(reopened).inputValue(),
    before.project.items.find(({ title }) => title === updateTitle).body,
  )
  await click(record(reopened), 'Close record')

  await click(workspace(reopened), 'Undo last change')
  await click(workspace(reopened), 'Confirm undo')
  await canvas(reopened).getByText('Last change undone.', { exact: true }).waitFor()
  await assertViews(reopened, firstViews)
  const undone = await readSaved(reopened)
  assert.deepEqual(undone.project.views, firstViews)
  assert.deepEqual(undone.project.items, before.project.items)
  await click(nav(reopened), 'Client messages')
  await workspace(reopened).locator('.lk-edits button').click()
  assert.equal(await copy(reopened).inputValue(), draft)
  await click(record(reopened), 'Close record')
  assert.deepEqual(
    requests.map(({ prompt }) => prompt),
    [firstPrompt, nextPrompt],
  )
  assert.deepEqual(errors, [])
})
