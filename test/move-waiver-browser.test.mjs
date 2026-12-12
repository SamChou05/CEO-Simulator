import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'

async function editor(t, page) {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.locator('.shade').evaluate((el) => (el.className = 'shade panel-task'))
  const seed = makeProject('Guide', '/guide', 'main')
  seed.workers = ['Ada', 'Ben', 'Cam'].map((name, skin) => ({
    id: name,
    name,
    role: 'Developer',
    chat: [],
    skin,
    ...(skin > 0 && { cwd: '/work/' + name, branch: name }),
  }))
  seed.tasks.push({
    id: 'docs',
    title: 'Publish guide',
    worker: 'Ben',
    status: 'waiting',
    at: 1,
    deps: [],
    waitReason: 'Missing commit',
    moveCommit: {
      worker: 'Ben',
      attempt: 'prior',
      revision: 'a'.repeat(40),
      base: 'b'.repeat(40),
      branch: 'Ben',
      files: ['index.ts'],
      count: 1,
    },
    attempts: [
      {
        id: 'prior',
        worker: 'Ada',
        status: 'interrupted',
        startedAt: 1,
        endedAt: 3,
        unconfirmed: [{ kind: 'command', at: 2, event: 'start' }],
      },
    ],
  })
  const db = new Store(':memory:')
  t.after(() => db.close())
  db.save(seed)
  const relay = new Coordinator(db, Object.assign(new EventEmitter(), { online: false, signedIn: false }))
  const [project] = relay.projects
  const show = async () => {
    // Publish the simulated remote edit to the store and the open form.
    db.save(project)
    const snapshot = relay.snapshot()
    await page.evaluate(
      (args) => window.show(args),
      [snapshot.projects[0], { kind: 'task', id: 'docs' }, snapshot],
    )
  }
  await show()
  await page.getByRole('button', { name: 'Edit', exact: true }).press('Enter')
  const save = page.getByRole('button', { name: 'Save changes' })
  const submit = async () => {
    await save.press('Enter')
    const calls = await page.evaluate(() => window.events.splice(0))
    assert.equal(calls.length, 1)
    assert.equal(calls[0].type, 'editTask')
    return { type: 'editTask', key: id(), project: project.id, ...calls[0].data }
  }
  return {
    show,
    project,
    save,
    submit,
    apply: (action) => relay.action(action),
    saved: () => db.load()[0].tasks[0],
    agent: page.getByRole('combobox', { name: /^Assign to/ }),
    waive: page.getByRole('checkbox', { name: 'Remove commit requirement' }),
    confirm: page.getByRole('region', { name: 'Unconfirmed actions' }).getByRole('checkbox'),
  }
}

test('a failed destination review cannot waive a missing commit on a title-only edit', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const { show, project, save, submit, apply, saved, agent, waive, confirm } = await editor(t, page)
  const title = page.locator('[name=title]')
  await title.fill('Proofread guide')
  await agent.selectOption('Cam')
  await waive.press('Space')
  await confirm.press('Space')
  assert.ok(await save.isEnabled())

  // Another tab changes the proposed recipient while the assignment is unchanged.
  project.workers[2].role = 'Reviewer'
  await show()
  assert.ok(await save.isDisabled())
  assert.equal(await waive.isChecked(), false)
  assert.ok(await waive.isDisabled())
  await agent.selectOption('Ben')
  assert.equal(await title.inputValue(), 'Proofread guide')
  const edit = await submit()
  assert.equal(edit.removeMoveCommit, undefined)
  await apply(edit)
  const task = saved()
  assert.equal(task.title, 'Proofread guide')
  assert.equal(task.worker, 'Ben')
  assert.equal(task.status, 'waiting')
  assert.equal(task.moveCommit.revision, 'a'.repeat(40))
  assert.deepEqual(errors, [])
})

test('commit removal requires current assignment and owner approval even without moving', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const { show, project, save, submit, apply, saved, agent, waive, confirm } = await editor(t, page)
  await waive.press('Space')
  await agent.selectOption('Cam')
  await confirm.press('Space')
  assert.ok(await save.isDisabled())
  await waive.press('Space')
  assert.ok(await save.isEnabled())
  await agent.selectOption('Ben')
  assert.equal(await waive.isChecked(), false)

  await waive.press('Space')
  project.tasks[0].moveCommit.revision = 'c'.repeat(40)
  await show()
  assert.ok(await waive.isDisabled())
  await page.getByRole('button', { name: 'Reload assignment' }).press('Enter')
  assert.equal(await waive.isChecked(), false)

  await waive.press('Space')
  const edit = await submit()
  assert.equal(edit.removeMoveCommit, true)
  project.workers[1].cwd = '/work/replacement'
  await assert.rejects(apply(edit), /destination agent changed/i)
  assert.equal(saved().moveCommit.revision, 'c'.repeat(40))
  await show()
  assert.equal(await waive.isChecked(), false)
  project.workers[1].cwd = '/work/Ben'
  await show()
  assert.equal(await waive.isChecked(), false)
  await waive.press('Space')
  await show()
  assert.ok(await waive.isChecked())
  await apply(await submit())
  assert.equal(saved().moveCommit, undefined)
  assert.deepEqual(errors, [])
})

test('a fresh waiver can accompany a reviewed move to the selected agent', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const { agent, waive, confirm, save, submit, apply, saved } = await editor(t, page)
  await agent.selectOption('Cam')
  await waive.press('Space')
  assert.ok(await save.isDisabled())
  await confirm.press('Space')
  await apply(await submit())
  const task = saved()
  assert.equal(task.worker, 'Cam')
  assert.equal(task.moveCommit, undefined)
  assert.equal(task.status, 'queued')
  assert.deepEqual(errors, [])
})
