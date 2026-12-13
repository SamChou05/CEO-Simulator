import assert from 'node:assert/strict'
import test from 'node:test'
import { prerequisiteReports } from '../server/prerequisite-reports.mjs'
import { detailsPage } from './helpers/details-page.mjs'

function fixture(status = 'failed') {
  const workers = ['Owner', 'Ben', 'Cam'].map((name, skin) => ({
    id: name,
    name,
    role: 'Writer',
    skin,
    chat: [],
    missionVersion: name + '-profile',
    ...(skin === 1 && { accountId: 'studio' }),
  }))
  const task = {
    id: 'docs',
    title: 'Publish guide',
    worker: 'Owner',
    status,
    assignmentVersion: 'v1',
    at: 1,
    deps: ['api', 'ui', 'qa'],
    codeDeps: ['api'],
    attempts: [{ id: 'last', worker: 'Owner', status, startedAt: 1, endedAt: 2 }],
  }
  const deps = task.deps.map((id, i) => ({
    id,
    worker: 'Cam',
    deps: [],
    title: 'Same title',
    at: 3 + i,
    status: 'completed',
    result: 'Report ' + id + ' <test> 🦉',
  }))
  const p = {
    id: 'project',
    name: 'Docs',
    branch: 'main',
    cwd: '/fixture',
    workers,
    tasks: [task, ...deps.slice().reverse()],
    notes: [],
    messages: [],
    issues: [],
    events: [],
  }
  return { p, task, deps }
}

test('choose prerequisite reports in Reassign', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 640 })
  await page.locator('.shade').evaluate((el) => (el.className = 'shade panel-task'))
  const events = () => page.evaluate(() => window.events.splice(0))
  const show = (p) =>
    page.evaluate(
      (args) => window.show(args),
      [p, { kind: 'task', id: 'docs' }, { online: true, signedIn: true, projects: [p] }],
    )
  const button = (name) => page.getByRole('button', { name, exact: true })
  const owner = page.getByRole('combobox', { name: 'Reassign to' })
  const summary = page.locator('summary').filter({ hasText: 'Preview prerequisite results' })
  const reports = page.getByRole('region', { name: 'Prerequisite results' })
  const excerpts = reports.locator('.rd-move-excerpt')
  const include = (id) => reports.getByRole('checkbox', { name: 'Include ' + id + ' excerpt', exact: false })
  const send = button('Reassign task')
  async function start(p, target = 'Ben') {
    await show(p)
    await button('Reassign').click()
    await owner.selectOption(target)
    await summary.press('Enter')
    await reports.waitFor()
  }
  async function submit() {
    assert.deepEqual(await events(), [])
    await send.click()
    const calls = await events()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].type, 'reassign')
    await button('Keep assignee').click()
    return calls[0].data
  }

  await t.test('omission only keeps original R IDs, sources and all dependency requirements', async () => {
    const { p, deps, task } = fixture()
    await start(p)
    assert.deepEqual(
      await excerpts.allTextContents(),
      deps.map((d) => d.result),
    )
    assert.match(await reports.innerText(), /first attempt only.*code checks stay required/s)
    await include('R2').press('Space')
    await include('R1').press('Space')
    assert.deepEqual(await excerpts.allTextContents(), [deps[2].result])
    const rows = reports.getByRole('article')
    assert.match(await rows.nth(0).innerText(), /R1 · Omitted.*Code required.*\(api\)/s)
    assert.match(await rows.nth(1).innerText(), /R2 · Omitted.*\(ui\)/s)
    assert.match(await rows.nth(2).innerText(), /R3 · Accepted result.*Report qa/s)
    assert.ok(await reports.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await summary.press('Space')
    assert.match(await summary.innerText(), /2 omitted/)
    assert.deepEqual(await submit(), {
      id: task.id,
      worker: 'Ben',
      expectedWorker: 'Owner',
      expectedStatus: 'failed',
      expectedTurnId: null,
      expectedAssignmentVersion: 'v1',
      expectedOwner: 'Ben-profile',
      moveNote: { attempt: 'last', omitResults: ['api', 'ui'] },
    })
  })

  await t.test('an interrupted move can combine text and omissions, or restore normal sharing', async () => {
    const { p } = fixture('interrupted')
    await start(p, 'Cam')
    for (const id of ['R1', 'R2', 'R3']) await include(id).uncheck()
    assert.equal(await excerpts.count(), 0)
    await page.getByText('Add continuation note', { exact: true }).click()
    await page.getByLabel('Remaining work').fill('  Verify the release  ')
    assert.deepEqual((await submit()).moveNote, {
      attempt: 'last',
      remaining: 'Verify the release',
      omitResults: ['api', 'ui', 'qa'],
    })
    await start(p, 'Cam')
    await include('R1').uncheck()
    await button('Include all results').click()
    assert.equal(await excerpts.count(), 3)
    assert.equal(Object.hasOwn(await submit(), 'moveNote'), false)
  })

  await t.test('an invalidated choice never silently shares the omitted excerpt', async () => {
    const { p, deps } = fixture()
    await start(p)
    await include('R2').uncheck()
    for (const patch of [
      { activityStale: true },
      { storageHold: { id: 'pending' } },
      { tasks: [...p.tasks, deps[0]] },
    ]) {
      await show({ ...p, ...patch })
      assert.ok(await send.isDisabled())
      assert.equal(await excerpts.count(), 0)
    }
    deps[1].status = 'waiting'
    await show(p)
    assert.ok(await send.isDisabled())
    await button('Include all results').click()
    assert.equal(await include('R2').count(), 0)
    await include('R1').uncheck()
    await owner.selectOption('Cam')
    assert.ok(await send.isDisabled())
    await button('Include all results').click()
    assert.equal(Object.hasOwn(await submit(), 'moveNote'), false)
  })

  await t.test(
    'a pending omission-only move identifies the exact sources without inventing note text',
    async () => {
      const { p, task } = fixture('queued')
      task.worker = 'Ben'
      task.moveNote = { worker: 'Ben', attempt: 'last', omitResults: ['api', 'qa'] }
      await show(p)
      const pending = page.getByRole('region', { name: 'Pending continuation note' })
      assert.match(await pending.innerText(), /omitted on the next attempt.*api, qa/)
      assert.doesNotMatch(await pending.innerText(), /Continuation note from the developer/)
      assert.deepEqual(await events(), [])
    },
  )

  await t.test('a consumed selection warns before resuming in the task or Inbox', async () => {
    const { p, task } = fixture('interrupted')
    task.attempts[0].moveNote = { attempt: 'prior', worker: 'Owner', omitResults: ['api'] }
    const notice = page.getByText('Resume includes prerequisite excerpts', { exact: false })
    await show(p)
    await notice.waitFor()
    await button('Reassign').click()
    await owner.selectOption('Ben')
    assert.equal(await button('Resume').count(), 0)
    await button('Keep assignee').click()
    await button('Resume').waitFor()
    await notice.waitFor()
    const issue = { id: 'i', worker: 'Owner', task: task.id, at: 3, kind: 'failure', title: 'Interrupted' }
    p.issues.push(issue)
    await page.evaluate(
      (args) => window.show(args),
      [p, { kind: 'issue', id: issue.id }, { online: true, signedIn: true, projects: [p] }],
    )
    await notice.waitFor()
    await button('Resume').waitFor()
    task.deps = ['qa']
    await show(p)
    assert.equal(await notice.count(), 0)
    assert.deepEqual(await events(), [])
  })
  await t.test('Edit and other task states keep their existing read-only preview', async () => {
    const { p } = fixture('queued')
    await start(p)
    assert.equal(await reports.getByRole('checkbox').count(), 0)
    await button('Keep assignee').click()
    await show(fixture().p)
    await button('Edit').click()
    await page.getByRole('combobox', { name: /^Assign to/ }).selectOption('Ben')
    await summary.press('Enter')
    await reports.waitFor()
    assert.equal(await reports.getByRole('checkbox').count(), 0)
    assert.deepEqual(await events(), [])
  })
  assert.deepEqual(errors, [])
})

test('same-owner Edit restores a pending omission by ID before saving', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const { p, task, deps } = fixture('queued')
  task.worker = 'Ben'
  task.attempts[0].status = 'failed'
  p.workers[1].queuePaused = true
  // A prior edit removed ui. The queued note retains the original choices.
  task.deps = ['api', 'qa']
  task.moveNote = { worker: 'Ben', attempt: 'last', omitResults: ['api', 'ui'] }
  deps[1].result = 'New private report after reassignment'
  await page.evaluate((p) => {
    window.original = p.tasks[0]
    window.show([p, { kind: 'task', id: 'docs' }, { online: true, signedIn: true, projects: [p] }])
  }, p)
  const button = (name) => page.getByRole('button', { name, exact: true })
  await button('Edit').click()
  const pending = page.getByRole('region', { name: 'Pending continuation note' })
  const effective = pending.getByText(/omitted on the next attempt/i)
  const choice = page.locator('input[name="deps"][value="ui"]')
  const owner = page.getByRole('combobox', { name: /^Assign to/ })
  const ifRestored = /(?:excluded|omitted).*(?:restored|re-added|added back)/i
  const removed = async () => {
    assert.equal(await choice.isChecked(), false)
    assert.match(await effective.innerText(), /\bapi$/)
    const note = await pending.innerText()
    assert.match(note, ifRestored)
    assert.match(note, /\bui\b/)
  }
  const restored = async () => {
    await choice.check()
    assert.match(await effective.innerText(), /\bapi, ui$/)
    assert.doesNotMatch(await pending.innerText(), ifRestored)
    assert.ok(!(await page.locator('body').textContent()).includes(deps[1].result))
  }
  await removed()
  await restored()
  await choice.uncheck()
  await removed()
  await restored()
  await owner.selectOption('Cam')
  assert.match(await pending.innerText(), /Saving this change will remove this note/i)
  await owner.selectOption('Ben')
  assert.match(await effective.innerText(), /\bapi, ui$/)
  assert.deepEqual(await page.evaluate(() => window.original), task)
  assert.deepEqual(await page.evaluate(() => window.events), [])
  await button('Save changes').click()
  const calls = await page.evaluate(() => window.events)
  assert.deepEqual(
    calls.map((a) => a.type),
    ['editTask'],
  )
  const { data } = calls[0]
  assert.equal(data.worker, 'Ben')
  assert.deepEqual(data.deps, ['api', 'qa', 'ui'])
  assert.deepEqual(data.codeDeps, ['api'])
  assert.equal(Object.hasOwn(data, 'moveNote'), false)
  assert.ok(!JSON.stringify(data).includes(deps[1].result))
  assert.deepEqual(errors, [])
})

test('omitting source rows recalculates the wire byte budget without renumbering the remaining rows', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const { p, task, deps } = fixture()
  const large = Array.from({ length: 12 }, (_, i) => ({
    ...deps[0],
    id: 'part-' + i,
    result: '<'.repeat(3400) + 'tail 🦉 ' + i,
  }))
  task.deps = large.map((d) => d.id)
  task.codeDeps = []
  p.tasks = [task, ...large]
  await page.evaluate(
    (args) => window.show(args),
    [p, { kind: 'task', id: task.id }, { online: true, projects: [p] }],
  )
  await page.getByRole('button', { name: 'Reassign', exact: true }).click()
  await page.getByLabel('Reassign to').selectOption('Ben')
  await page.getByText(/^Preview prerequisite results/).press('Enter')
  const reports = page.getByRole('region', { name: 'Prerequisite results' })
  const list = reports.locator('.rd-move-excerpt')
  await reports.waitFor()
  const omitted = []
  for (const i of [0, 4, 10]) {
    omitted.push(large[i].id)
    await reports.getByRole('checkbox', { name: 'Include R' + (i + 1) + ' excerpt' }).uncheck()
    const expected = prerequisiteReports(large, omitted).filter(
      (r) => !omitted.includes(large[Number(r.id.slice(1)) - 1].id),
    )
    assert.deepEqual(
      await list.allTextContents(),
      expected.map((r) => r.text),
    )
  }
  assert.match(await reports.getByRole('article').last().innerText(), /R12 · Accepted result.*tail 🦉 11/s)
  assert.deepEqual(await page.evaluate(() => window.events), [])
  assert.deepEqual(errors, [])
})
