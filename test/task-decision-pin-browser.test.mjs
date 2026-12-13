import assert from 'node:assert/strict'
import test from 'node:test'
import { briefReceipt } from '../server/project-brief.mjs'
import { detailsPage } from './helpers/details-page.mjs'

const selected = { id: 'offset', revision: 3, decision: true, text: 'Keep timestamps in UTC.', at: 1 }
const revised = { ...selected, revision: 4, text: 'Display the local timezone.', history: [selected] }
const recent = Array.from({ length: 10 }, (_, i) => ({
  id: 'new-' + i,
  decision: true,
  text: 'Recent rule ' + i,
  at: 20 - i,
}))
const project = {
  id: 'calendar',
  name: 'Calendar',
  cwd: '/fixture',
  branch: 'main',
  brief: { goals: '', conventions: '', constraints: '' },
  workers: [{ id: 'writer', name: 'Ari', role: 'Developer', skin: 1, chat: [] }],
  notes: [...recent, selected],
  tasks: [],
  issues: [],
  messages: [],
  events: [],
}
const other = {
  ...project,
  id: 'another-calendar',
  cwd: '/other',
  notes: [{ ...selected, text: 'Private decision from another project.' }],
}
const panel = {
  kind: 'task',
  decisionPin: { project: project.id, id: selected.id, revision: selected.revision },
}
const title = 'Implement the calendar'

test('new task from a project decision keeps the exact reviewed pin', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 680 })
  await page.locator('.shade').evaluate((el) => (el.className = 'shade panel-task'))
  const show = (p = project, route = panel) =>
    page.evaluate(
      ([p, route, sibling]) =>
        window.show([p, route, { projects: [sibling, p], online: true, signedIn: true }]),
      [p, route, p.id === other.id ? project : other],
    )
  const events = () => page.evaluate(() => window.events.splice(0))
  const goal = page.locator('[name=title]')
  const assign = page.getByRole('button', { name: 'Assign task', exact: true })
  const chooser = page.locator('summary').filter({ hasText: 'Require decisions' }).locator('..')
  async function start(p = project, route = panel) {
    await show(project, { kind: 'brief' })
    await show(p, route)
    assert.deepEqual(await events(), [])
    assert.doesNotMatch(await page.locator('.rd-body').textContent(), /Private decision from another project/)
  }
  async function submit(revision) {
    assert.equal(await goal.inputValue(), title)
    assert.deepEqual(await events(), [])
    await assign.press('Enter')
    const sent = await events()
    assert.deepEqual(
      sent.map((e) => e.type),
      ['task'],
    )
    const { data } = sent[0]
    assert.equal(data.title, title)
    assert.equal(data.worker, 'writer')
    assert.deepEqual(data.decisionRefs, [{ id: selected.id, revision }])
    assert.equal(data.decisionPin, undefined)
    assert.doesNotMatch(JSON.stringify(data), /Keep timestamps|Display the local timezone/)
  }
  async function blocked() {
    assert.ok(await assign.isDisabled())
    await goal.evaluate((el) => el.form.requestSubmit())
    assert.deepEqual(await events(), [])
    assert.equal(await goal.inputValue(), title)
  }

  await t.test(
    'refresh preserves one required decision outside the shared ten without copying text',
    async () => {
      const { decisions } = briefReceipt(project)
      assert.equal(decisions.length, 10)
      assert.ok(!decisions.some((d) => d.id === selected.id))
      await show(project, { kind: 'brief' })
      const card = page.locator('.rd-box').filter({ has: page.getByText(selected.text, { exact: true }) })
      const button = card.getByRole('button', { name: 'Create task with decision' })
      await button.press('Enter')
      const links = await events()
      assert.deepEqual(links, [panel])
      await show(project, { ...links[0], project: project.id, frameId: 'new-task' })
      for (const field of ['title', 'context', 'expected', 'files'])
        assert.equal(await page.locator('[name=' + field + ']').inputValue(), '')
      const checked = chooser.locator('input:checked')
      assert.equal(await checked.count(), 1)
      assert.ok(await chooser.getByRole('checkbox', { name: /Keep timestamps.*v3/ }).isChecked())
      await goal.fill(title)
      await show()
      await show()
      assert.equal(await checked.count(), 1)
      await submit(3)
    },
  )

  await t.test('a legacy decision without a stored revision still sends an explicit v1', async () => {
    const legacy = { ...selected, revision: undefined }
    await start(
      { ...project, notes: [...recent, legacy] },
      { ...panel, decisionPin: { ...panel.decisionPin, revision: 1 } },
    )
    await goal.fill(title)
    await submit(1)
  })

  for (const [reason, changes] of Object.entries({
    'demo project': { demo: true },
    'wrong project': other,
    'stale project snapshot': { activityStale: true },
    'duplicate ID': { notes: [...project.notes, { ...selected }] },
    'missing decision': { notes: recent },
    'ordinary finding': { notes: [...recent, { ...selected, decision: false }] },
    'withdrawn decision': { notes: [...recent, { ...selected, withdrawn: true }] },
    'stale revision': { notes: [...recent, revised] },
  })) {
    await t.test(reason + ' cannot silently become an ordinary assignment', async () => {
      await start({ ...project, ...changes })
      assert.match(await page.getByRole('alert').innerText(), /decision/i)
      assert.equal(await assign.count(), 0)
      assert.equal(await goal.count(), 0)
    })
  }

  await t.test('another project cannot inherit the draft or submit a matching ID', async () => {
    await start()
    await goal.fill(title)
    await show(other)
    assert.equal(await goal.count(), 0)
    assert.equal(await assign.count(), 0)
    assert.doesNotMatch(await page.locator('.rd-body').textContent(), /Private decision|Keep timestamps/)
    assert.deepEqual(await events(), [])
  })

  await t.test('removed, ambiguous or withdrawn pins cannot be submitted from an open draft', async () => {
    await start()
    await goal.fill(title)
    await show({ ...project, storageHold: { id: 'hold', since: 1 } })
    await blocked()
    await show({ ...project, activityStale: true })
    await blocked()
    for (const notes of [
      recent,
      [...project.notes, selected],
      [...recent, { ...selected, withdrawn: true }],
    ]) {
      await show({ ...project, notes })
      await blocked()
    }
  })

  await t.test('an update while editing requires review before sending the preserved goal', async () => {
    await start()
    await goal.fill(title)
    const changed = { ...project, notes: [...recent, revised] }
    await assign.focus()
    await page.keyboard.down('Space')
    await show(changed)
    await page.keyboard.up('Space')
    await blocked()
    assert.ok((await page.locator('.rd-body').innerText()).includes(revised.text))
    const old = chooser.getByRole('checkbox', { name: /Keep timestamps/ })
    assert.ok(await old.isChecked())
    await old.press('Space')
    if (!(await chooser.evaluate((el) => el.open))) await chooser.locator('summary').press('Enter')
    const current = chooser.getByRole('checkbox', { name: /Display the local timezone.*v4/ })
    assert.ok(!(await current.isChecked()))
    assert.ok(await current.evaluate((el) => el === document.activeElement))
    await current.press('Space')
    await show(changed)
    await submit(4)
  })
  assert.deepEqual(errors, [])
})
