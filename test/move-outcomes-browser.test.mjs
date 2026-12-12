import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { moveEvidenceOptions } from '../server/move-evidence.mjs'
import { Store, id, makeProject } from '../server/store.mjs'
import { moveOutcomes } from '../server/move-outcomes.mjs'
import { detailsPage } from './helpers/details-page.mjs'

const workers = ['Ada', 'Ben', 'Cam'].map((name, i) => ({
  name,
  id: name,
  missionVersion: String(i).repeat(64),
  chat: [],
  role: 'Developer',
  skin: 1,
}))
const command = 'prior command ' + 'z'.repeat(100)
function project(event) {
  const attempt = {
    id: 'a',
    worker: 'Ada',
    turn: 'turn',
    cwd: '/guide',
    status: 'interrupted',
    startedAt: 1,
    endedAt: 5,
    unconfirmed: [
      { kind: 'command', at: 2, event },
      { kind: 'file', at: 3, approval: 'allowed' },
    ],
  }
  const task = {
    id: 'task',
    title: 'Publish guide',
    worker: 'Ada',
    status: 'interrupted',
    at: 1,
    deps: [],
    context: '',
    expected: '',
    assignmentVersion: 'v1',
    attempts: [attempt],
  }
  return {
    id: 'p',
    name: 'Guide',
    cwd: '/guide',
    branch: 'main',
    workers,
    tasks: [task],
    notes: [],
    messages: [],
    issues: [
      {
        id: 'allowed',
        task: task.id,
        worker: 'Ada',
        kind: 'permission',
        closed: 'Allow once',
        at: 3,
        reason: 'Edit guide.md',
      },
    ],
    events: [
      {
        id: 'result',
        kind: 'command',
        worker: 'Ada',
        text: 'Command finished',
        at: 4,
        detail: 'secret output',
      },
      { id: 'start', kind: 'command', worker: 'Ada', text: 'Running command', at: 2, detail: command },
    ],
  }
}

for (const type of ['reassign', 'editTask']) {
  test(
    type + ' requires fresh keyboard confirmation for the exact actions and agent in a shared checkout',
    async (t) => {
      const ui = await detailsPage(t)
      if (!ui) return
      const { page, errors } = ui
      const edit = type === 'editTask'
      await page.setViewportSize({ width: 320, height: 568 })
      await page.locator('.shade').evaluate((el) => (el.className = 'shade panel-task'))
      const show = (p) =>
        page.evaluate(
          (args) => window.show(args),
          [p, { kind: 'task', id: 'task' }, { online: true, signedIn: true, projects: [p] }],
        )
      const button = (name) => page.getByRole('button', { name, exact: true })
      const submit = button(edit ? 'Save changes' : 'Reassign task')
      const chooser = page.getByRole('combobox', { name: edit ? /^Assign to/ : 'Reassign to' })
      const panel = page.getByRole('region', { name: 'Unconfirmed actions' })
      const checkbox = panel.getByRole('checkbox')
      await show(project('start'))
      await button(edit ? 'Edit' : 'Reassign').press('Enter')
      await chooser.selectOption('Ben')
      assert.equal(await submit.isDisabled(), true)
      assert.match(await panel.innerText(), /Attempt 1 · Command started/)
      assert.match(await panel.innerText(), /File change allowed once/)
      await panel.locator('summary').first().press('Enter')
      assert.ok((await panel.innerText()).includes(command))
      assert.equal(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth), true)
      await checkbox.press('Space')
      assert.equal(await submit.isEnabled(), true)
      await chooser.selectOption('Cam')
      assert.equal(await checkbox.isChecked(), false)
      await checkbox.press('Space')
      const text = edit ? page.locator('[name=title]') : page.getByRole('textbox', { name: 'Remaining work' })
      if (!edit) await page.getByText('Add continuation note', { exact: true }).click()
      await text.fill('Examine draft')
      // Same count and timestamp, different event. Never substitute the output
      // from another command for a missing start.
      const latest = project('result')
      await show(latest)
      assert.equal(await text.inputValue(), 'Examine draft')
      assert.equal(await checkbox.isChecked(), false)
      assert.equal(await submit.isDisabled(), true)
      assert.doesNotMatch(await panel.textContent(), /secret output|prior command/)
      assert.deepEqual(await page.evaluate(() => window.events), [])
      await checkbox.press('Space')
      await submit.press('Enter')
      const calls = await page.evaluate(() => window.events)
      assert.equal(calls.length, 1)
      assert.equal(calls[0].type, type)
      const { data } = calls[0]
      assert.equal(data.worker, 'Cam')
      assert.equal(
        data.reviewedOutcomes,
        moveOutcomes(latest, latest.tasks[0], 'Cam', workers[2].missionVersion, type).review,
      )
      assert.equal(edit ? data.title : data.moveNote.remaining, 'Examine draft')
      assert.doesNotMatch(JSON.stringify(data), /secret output|prior command|Edit guide/)
      assert.deepEqual(errors, [])
    },
  )
}

test('both move forms bind safety confirmation to selected history and recipient without releasing a role hold', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 640 })
  await page.locator('.shade').evaluate((el) => (el.className = 'shade panel-task'))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const confirm = page.getByRole('region', { name: 'Unconfirmed actions' }).getByRole('checkbox')
  const picker = page.locator('summary').filter({ hasText: 'Attach prior checks or revisions' })
  const group = page.getByRole('group', { name: 'Prior checks and revisions' })
  const preview = page.getByRole('region', { name: 'Continuation note preview' })
  for (const edit of [false, true]) {
    const db = new Store(':memory:')
    t.after(() => db.close())
    const p = {
      ...makeProject('Guide', '/guide', 'main'),
      ...project('start'),
      id: id(),
      effortPolicy: 'high',
      model: 'shared',
    }
    const [attempt] = p.tasks[0].attempts
    attempt.after = { branch: 'main', revision: 'a'.repeat(40), dirty: true }
    attempt.before = { ...attempt.after, revision: 'b'.repeat(40) }
    db.save(p)
    const client = Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      accountDefault: 'shared',
      models: [{ id: 'shared', efforts: ['low'] }],
      rpc: t.mock.fn(),
    })
    const c = new Coordinator(db, client)
    const show = async () => {
      const snapshot = c.snapshot()
      await page.evaluate(
        (args) => window.show(args),
        [snapshot.projects[0], { kind: 'task', id: 'task' }, snapshot],
      )
    }
    await show()
    await button(edit ? 'Edit' : 'Reassign').press('Enter')
    const select = page.getByRole('combobox', { name: edit ? /^Assign to/ : 'Reassign to' })
    const submit = button(edit ? 'Save changes' : 'Reassign task')
    await select.selectOption('Ben')
    await confirm.check()
    assert.ok(await submit.isEnabled())
    await picker.press('Enter')
    const revision = group.getByRole('checkbox', { name: /Attempt 1 finish/ })
    await revision.press('Space')
    assert.ok(await submit.isDisabled())
    assert.equal(await confirm.isChecked(), false)
    await confirm.check()
    await select.selectOption('Cam')
    assert.equal(await preview.count(), 0)
    assert.ok(await submit.isDisabled())
    if (!(await revision.isVisible())) await picker.press('Enter')
    await revision.check()
    await confirm.check()
    const [task] = c.projects[0].tasks
    task.attempts[0].after.revision = 'c'.repeat(40)
    await show()
    assert.ok(await submit.isDisabled())
    assert.equal(await confirm.isChecked(), false)
    await button('Clear selected history').click()
    await picker.press('Enter')
    await revision.check()
    assert.match(await preview.innerText(), /c{40}/)
    assert.ok(await submit.isDisabled())
    await confirm.press('Space')
    await submit.press('Enter')
    const calls = await page.evaluate(() => window.events.splice(0))
    assert.equal(calls.length, 1)
    const [{ type, data }] = calls
    assert.equal(type, edit ? 'editTask' : 'reassign')
    const request = { type, project: p.id, key: id(), ...data }
    const [finish, start] = moveEvidenceOptions(task)
    assert.deepEqual(data.moveNote.evidence, [finish])
    await assert.rejects(
      c.action({ ...request, moveNote: { ...data.moveNote, evidence: [start] } }),
      /unconfirmed actions/,
    )
    if (edit)
      await assert.rejects(
        c.action({ ...request, moveNote: { ...data.moveNote, remaining: 'extra' } }),
        /continuation note/,
      )
    await c.action(request)
    if (edit) {
      assert.equal(task.status, 'interrupted')
      await c.action({ type: 'resume', id: task.id, key: id(), project: p.id })
    }
    const saved = db.load()[0].tasks[0]
    assert.equal(saved.worker, 'Cam')
    assert.equal(saved.moveNote.worker, 'Cam')
    assert.deepEqual(saved.moveNote.evidence, [{ kind: finish.kind, id: finish.id, summary: finish.summary }])
    assert.doesNotMatch(JSON.stringify(saved.moveNote), /prior command|secret output|Edit guide/)
    assert.ok(
      c
        .snapshot()
        .projects[0].issues.some((i) => i.kind === 'effort' && i.worker === 'Cam' && i.task === task.id),
    )
    assert.equal(client.rpc.mock.callCount(), 0)
  }
  assert.deepEqual(errors, [])
})
