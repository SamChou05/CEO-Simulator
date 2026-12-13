import assert from 'node:assert/strict'
import test from 'node:test'
import { assignmentVersion } from '../server/assignment-version.mjs'
import { missionVersion } from '../server/missions/authority.mjs'
import { detailsPage } from './helpers/details-page.mjs'

const order = [
  { id: 'work', name: 'Work' },
  { id: 'default', name: 'Default' },
]
const settings = { model: 'Atlas', effort: 'medium' }
const catalog = {
  online: true,
  signedIn: true,
  models: [{ id: 'Atlas', efforts: ['medium'] }],
  defaultModel: 'Atlas',
}

async function setup(t, status) {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  t.after(() => assert.deepEqual(errors, []))
  await page.setViewportSize({ width: 320, height: 640 })
  await page.locator('.shade').evaluate((el) => (el.className = 'shade panel-task'))
  const task = {
    id: 'guide',
    title: 'Publish guide',
    files: 'docs/guide.md',
    at: 1,
    worker: 'source',
    status,
    deps: [],
    attempts:
      status === 'failed'
        ? [
            {
              id: 'attempt',
              worker: 'source',
              turn: 'native',
              status,
              startedAt: 2,
              endedAt: 3,
              cwd: '/docs',
            },
          ]
        : [],
  }
  task.assignmentVersion = assignmentVersion(task)
  const workers = ['source', 'backup', 'editor'].map((id, skin) => ({
    id,
    name: skin ? 'Sky' : 'Ada',
    role: 'Engineer',
    skin,
    chat: [],
    accountId: skin ? 'default' : 'work',
    nextSettings: settings,
    queuePaused: id === 'backup',
    cwd: skin ? '/trees/' + id : undefined,
    branch: skin ? 'docs/' + id : undefined,
  }))
  const p = {
    id: 'docs',
    name: 'Docs',
    cwd: '/docs',
    branch: 'main',
    ...settings,
    workers,
    tasks: [task],
    notes: [],
    messages: [],
    issues: [],
    events: [],
    usage: {
      limits: { concurrent: 2 },
      workers: workers.map((w) => ({ worker: w.id, active: false })),
      waits: [],
    },
  }
  const snapshot = {
    ...catalog,
    accounts: order.map((a) => ({ ...catalog, ...a, online: a.id !== 'work' })),
    projects: [p],
  }
  const show = async () => {
    for (const w of workers) w.missionVersion = missionVersion(p, w, snapshot)
    await page.evaluate((s) => window.show([s.projects[0], { kind: 'task', id: 'guide' }, s]), snapshot)
  }
  const button = (name) => page.getByRole('button', { name, exact: typeof name === 'string' })
  const picker = page.getByRole('combobox', { name: 'Reassign to' })
  const summary = page.locator('summary').filter({ hasText: 'Compare agents on approved accounts' })
  const suggest = button('Review with Sky (editor)')
  const events = () => page.evaluate(() => window.events)
  return { page, task, p, snapshot, show, button, picker, summary, suggest, events }
}

test('approved account advice opens the ordinary move review and sends only the chosen reassignment', async (t) => {
  const ui = await setup(t, 'failed')
  if (!ui) return
  const { page, task, p, show, button, picker, summary, suggest, events } = ui
  await show()
  await button('Reassign').press('Enter')
  assert.equal(await summary.count(), 0)
  await picker.selectOption('backup')
  assert.ok(await button('Reassign task').isEnabled())
  await button('Keep assignee').click()
  p.accountRecommendations = { revision: 1, order }
  await show()
  await button('Reassign').press('Enter')
  await summary.press('Enter')
  const details = summary.locator('..')
  const text = await details.innerText()
  assert.match(text, /Work\s+Offline\s+Default\s+Idle worker/i)
  assert.match(text, /Sky \(editor\) · Default/)
  assert.match(text, /Atlas · medium reasoning.*Quota unchecked.*permissions unknown/i)
  assert.match(text, /docs\/editor · \/trees\/editor/)
  assert.equal(await details.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true)
  assert.equal(await picker.inputValue(), 'source')
  await suggest.press('Enter')
  assert.equal(await picker.inputValue(), 'editor')
  assert.ok(await picker.evaluate((el) => el === document.activeElement))
  assert.equal(await suggest.count(), 0)
  const review = page.getByRole('region', { name: 'Reassignment review' })
  assert.match(
    await review.innerText(),
    /Different accounts.*Different checkouts.*Work.*Default.*\/trees\/editor/s,
  )
  assert.deepEqual(await events(), [])
  // Hold the action open while a second keyboard activation is attempted.
  await page.evaluate(() => {
    window.events.push = function (event) {
      Array.prototype.push.call(this, event)
      return new Promise((resolve) => {
        window.finish = resolve
      })
    }
  })
  const submit = button('Reassign task')
  await submit.press('Enter')
  assert.ok(await submit.isDisabled())
  await page.keyboard.press('Enter')
  await page.evaluate(() => window.finish())
  assert.deepEqual(await events(), [
    {
      type: 'reassign',
      data: {
        id: task.id,
        worker: 'editor',
        expectedWorker: 'source',
        expectedStatus: 'failed',
        expectedTurnId: null,
        expectedAssignmentVersion: task.assignmentVersion,
        expectedOwner: p.workers[2].missionVersion,
      },
    },
  ])
})

test('releasing Space cannot choose a replacement agent with the same name', async (t) => {
  const ui = await setup(t, 'waiting')
  if (!ui) return
  const { page, p, show, button, picker, summary, suggest, events } = ui
  p.accountRecommendations = { revision: 1, order }
  await show()
  await button('Reassign').press('Enter')
  await summary.press('Enter')
  await suggest.focus()
  await page.keyboard.down('Space')
  p.workers[2].queuePaused = true
  p.workers[1].queuePaused = false
  await show()
  await page.keyboard.up('Space')
  assert.equal(await suggest.count(), 0)
  const replacement = button('Review with Sky (backup)')
  await replacement.waitFor()
  assert.equal(await picker.inputValue(), 'source')
  assert.ok(await button('Reassign task').isDisabled())
  // A deliberate choice is still bound to the selected profile through normal review.
  await replacement.press('Enter')
  assert.equal(await picker.inputValue(), 'backup')
  p.workers[1].instructions = 'Updated profile'
  await show()
  assert.equal(await picker.inputValue(), '')
  assert.ok(await button('Reassign task').isDisabled())
  assert.equal(await summary.count(), 0)
  assert.deepEqual(await events(), [])
})

async function alternatives(t) {
  const ui = await setup(t, 'queued')
  if (!ui) return
  const { p, snapshot, page, show, button, summary } = ui
  // Work is first in project order, but Default is preferred for this role.
  snapshot.accounts[0].online = true
  p.accountRecommendations = { revision: 1, order, rolePreferences: { worker: 'default' } }
  const add = (id, accountId) => {
    const worker = { ...p.workers[2], id, accountId, cwd: '/trees/' + id, branch: 'docs/' + id }
    p.workers.push(worker)
    p.usage.workers.push({ worker: id, active: false })
    return worker
  }
  add('peer', 'default')
  const other = add('other', 'work')
  await show()
  await button('Reassign').press('Enter')
  await summary.press('Enter')
  const more = page.locator('summary').filter({ hasText: 'Other matching agents' })
  assert.equal(await more.count(), 1)
  await more.press('Enter')
  const list = more.locator('..').getByRole('list')
  await list.waitFor()
  return { ...ui, other, list }
}

test('other matches distinguish same-name agents, explain paused queues and preserve manual selection', async (t) => {
  const ui = await alternatives(t)
  if (!ui) return
  const { page, list, button, picker, suggest, events } = ui
  assert.ok(await suggest.isVisible())
  const rows = list.getByRole('listitem')
  assert.equal(await rows.count(), 3)
  const paused = rows.filter({ hasText: 'Sky (backup)' })
  assert.match(await paused.innerText(), /paused/i)
  assert.equal(await paused.getByRole('button').count(), 0)
  for (const [id, account] of [
    ['peer', 'Default'],
    ['other', 'Work'],
  ]) {
    const row = rows.filter({ has: button('Review with Sky (' + id + ')') })
    const text = await row.innerText()
    assert.ok(text.includes('Sky (' + id + ') · ' + account))
    assert.match(text, /Engineer/)
    assert.ok(text.includes('docs/' + id + ' · /trees/' + id))
  }
  assert.equal(await list.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true)
  assert.equal(await picker.inputValue(), 'source')
  await button('Review with Sky (peer)').press('Enter')
  assert.equal(await picker.inputValue(), 'peer')
  assert.ok(
    await picker.evaluate(
      (el) =>
        el === document.activeElement &&
        el.getBoundingClientRect().top >= document.querySelector('.rd-head').getBoundingClientRect().bottom,
    ),
  )
  const review = page.getByRole('region', { name: 'Reassignment review' })
  assert.match(await review.innerText(), /Sky \(peer\) · Default.*\/trees\/peer/s)
  // An advisory wait is not a restriction on the ordinary Reassign picker.
  await picker.selectOption('backup')
  assert.equal(await picker.inputValue(), 'backup')
  assert.ok(await button('Reassign task').isEnabled())
  assert.deepEqual(await events(), [])
})

test('an alternative requires a fresh keyboard choice when its version changes, then a separate submit', async (t) => {
  const ui = await alternatives(t)
  if (!ui) return
  const { page, task, other, show, button, picker, suggest, events } = ui
  const alternative = button('Review with Sky (other)')
  const submit = button('Reassign task')
  // An idle row can become a read-only wait while Space is down.
  await alternative.focus()
  await page.keyboard.down('Space')
  other.queuePaused = true
  await show()
  await page.keyboard.up('Space')
  assert.equal(await alternative.count(), 0)
  assert.equal(await picker.inputValue(), 'source')
  assert.ok(await suggest.isVisible())
  other.queuePaused = false
  await show()

  // A different profile version keeps the same visible name and account.
  const prior = other.missionVersion
  await alternative.focus()
  await page.keyboard.down('Space')
  other.instructions = 'Revised release checklist'
  await show()
  await page.keyboard.up('Space')
  assert.notEqual(other.missionVersion, prior)
  assert.ok(await suggest.isVisible())
  assert.equal(await picker.inputValue(), 'source')
  assert.ok(await submit.isDisabled())
  await alternative.press('Enter')
  assert.equal(await picker.inputValue(), 'other')
  assert.match(
    await page.getByRole('region', { name: 'Reassignment review' }).innerText(),
    /Sky \(other\) · Work.*\/trees\/other/s,
  )
  assert.deepEqual(await events(), [])
  await submit.press('Enter')
  assert.deepEqual(await events(), [
    {
      type: 'reassign',
      data: {
        id: task.id,
        worker: other.id,
        expectedWorker: task.worker,
        expectedStatus: task.status,
        expectedTurnId: null,
        expectedAssignmentVersion: task.assignmentVersion,
        expectedOwner: other.missionVersion,
      },
    },
  ])
})

test('a shared-checkout alternative stays visible and selected when its account disconnects', async (t) => {
  const ui = await setup(t, 'waiting')
  if (!ui) return
  const { page, task, p, snapshot, show, button, picker, summary, suggest, events } = ui
  p.accountRecommendations = { revision: 1, order }
  for (const w of p.workers) {
    w.accountId = 'default'
    w.queuePaused = false
    delete w.cwd
    delete w.branch
  }
  await show()
  await button('Reassign').press('Enter')
  await summary.press('Enter')
  assert.ok(await button('Review with Sky (backup)').isVisible())
  await page.locator('summary').filter({ hasText: 'Other matching agents' }).press('Enter')
  await suggest.click()

  async function checkPicker() {
    assert.equal(await picker.inputValue(), 'editor')
    assert.ok(
      await picker.evaluate((el) => {
        const { left, width, top, bottom } = el.getBoundingClientRect()
        return (
          document.activeElement === el &&
          top >= document.querySelector('.rd-head').getBoundingClientRect().bottom &&
          [top + 2, bottom - 2].every((y) => document.elementFromPoint(left + width / 2, y) === el)
        )
      }),
    )
    assert.deepEqual(await events(), [])
  }
  await checkPicker()
  const status = page.getByRole('status').filter({ hasText: 'Shared checkout' })
  assert.match(await status.innerText(), /Sky \(editor\).*Default/)
  snapshot.online = false
  for (const account of snapshot.accounts) account.online = false
  await show()
  await status.filter({ hasText: /Default.*offline/i }).waitFor()
  await checkPicker()
  await button('Reassign task').press('Enter')
  assert.deepEqual(await events(), [
    {
      type: 'reassign',
      data: {
        id: task.id,
        worker: 'editor',
        expectedWorker: 'source',
        expectedStatus: 'waiting',
        expectedTurnId: null,
        expectedAssignmentVersion: task.assignmentVersion,
        expectedOwner: p.workers[2].missionVersion,
      },
    },
  ])
})
