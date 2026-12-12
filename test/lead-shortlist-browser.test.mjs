import assert from 'node:assert/strict'
import test from 'node:test'
import { recipientKey } from '../server/delegation-target.mjs'
import { detailsPage } from './helpers/details-page.mjs'

const lead = { id: 'owner', name: 'Ari', lead: true, role: 'Lead', skin: 0, chat: [] }
const api = { id: 'service', name: 'API', role: 'Developer', skin: 1, chat: [] }
const qa = { ...api, id: 'tester', name: 'QA', role: 'Reviewer', cwd: '/other', branch: 'test' }
const project = {
  id: 'paper',
  name: 'Paper',
  paused: true,
  cwd: '/fixture',
  branch: 'main',
  workerLimit: 8,
  workers: [lead, api, qa],
  tasks: [],
  notes: [],
  messages: [],
  issues: [],
  events: [],
}
const task = {
  id: 'test',
  title: 'Check the build',
  worker: lead.id,
  status: 'queued',
  at: 10,
  deps: [],
  assignmentVersion: 'v1',
  delegation: { mode: 'shortlist', recipients: [api.id, qa.id], limit: 3 },
}

test('automatic delegation shortlist uses reviewed identities', async (t) => {
  const fixture = await detailsPage(t)
  if (!fixture) return
  const { page, errors } = fixture
  const create = { kind: 'task', worker: lead.id }
  const details = { kind: 'task', id: task.id }
  const edit = { ...details, tab: 'edit' }
  const saved = { ...project, tasks: [task] }
  const show = (panel, p = project) => page.evaluate((args) => window.show(args), [p, panel])
  const events = () => page.evaluate(() => window.events.splice(0))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const summary = page.locator('summary').filter({ hasText: /Automatic delegation/ })
  const rules = page.getByLabel('Delegation rules')
  const goal = page.locator('[name="title"]')
  const group = page.getByRole('group', { name: 'Selected agents only' })
  const choice = (name) => group.getByRole('checkbox', { name })
  async function blocked(name = 'Assign task') {
    assert.ok(await button(name).isDisabled())
    await goal.evaluate((el) => el.form.requestSubmit())
    assert.deepEqual(await events(), [])
  }
  async function submit(name = 'Assign task') {
    await button(name).press('Enter')
    const calls = (await events()).filter((x) => x.type)
    assert.equal(calls.length, 1)
    return calls[0].data
  }
  async function openNew(p) {
    await show(create, p)
    await goal.fill(task.title)
    await summary.press('Enter')
    await rules.selectOption('shortlist')
  }

  await t.test('phone keyboard, precise scope and sticky pins across unrelated snapshots', async () => {
    await page.setViewportSize({ width: 340, height: 690 })
    await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
    const workers = [
      lead,
      api,
      qa,
      { ...api, id: 'docs', name: 'Docs', receiveDelegation: false },
      { ...qa, id: 'archived', name: 'Former', archived: true },
      { ...api, id: 'dup-a', name: 'UI' },
      { ...api, id: 'dup-b', name: 'ui' },
    ]
    await openNew({ ...project, workers })
    await blocked()
    assert.equal(await choice(/./).count(), 2)
    await choice(/QA.*Reviewer.*other.*test/).press('Space')
    await choice(/API.*Developer.*fixture.*main/).press('Space')
    await page.getByLabel('Subtask limit').fill('2')
    await show(create, { ...project, workers: [lead, { ...api, queuePaused: true }, qa] })
    assert.ok(await choice(/API/).isChecked())
    assert.ok(await choice(/QA/).isChecked())
    assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    const sent = await submit()
    assert.deepEqual(sent.delegation, { mode: 'shortlist', recipients: [qa.id, api.id], limit: 2 })
    assert.deepEqual(sent.expectedDelegates, [recipientKey(project, qa), recipientKey(project, api)])
    assert.equal(sent.context, '')
  })

  await t.test(
    'changed, renamed, archived and opted-out agents require reselection even after recovery',
    async () => {
      await show(edit, saved)
      await goal.fill('Keep this draft')
      await summary.click()
      for (const change of [
        { role: 'Different' },
        { name: 'New' },
        { cwd: '/moved' },
        { archived: true },
        { receiveDelegation: false },
        { id: 'replacement' },
      ]) {
        await show(edit, { ...saved, workers: [lead, { ...api, ...change }, qa] })
        await blocked('Save changes')
        await show(edit, saved)
        await blocked('Save changes')
        await choice(/API.*Changed or unavailable/).press('Space')
        await choice(/API.*Developer/).check()
        assert.ok(await button('Save changes').isEnabled())
      }
      await show(edit, { ...saved, branch: 'updated' })
      await summary.click()
      assert.match(await page.getByRole('alert').innerText(), /Remove changed/)
      await blocked('Save changes')
      await summary.click()
      await choice(/API.*Changed or unavailable/).press('Space')
      await choice(/API.*updated/).check()
      const sent = await submit('Save changes')
      assert.equal(sent.title, 'Keep this draft')
      assert.equal(sent.expectedAssignmentVersion, 'v1')
      assert.deepEqual(sent.delegation, { mode: 'shortlist', recipients: [qa.id, api.id], limit: 3 })
      assert.deepEqual(sent.expectedDelegates, [
        recipientKey(saved, qa),
        recipientKey({ ...saved, branch: 'updated' }, api),
      ])
    },
  )

  await t.test('receipt, reuse and lead changes never silently widen the selection', async () => {
    await page.setViewportSize({ width: 1050, height: 810 })
    await page.evaluate(() => (document.documentElement.dataset.theme = 'light'))
    await show(details, saved)
    const receipt = await page.locator('.rd-body').innerText()
    assert.match(receipt, /Selected agents only · up to 3/)
    assert.match(receipt, /API, QA · No new agents/)
    await button('Reuse task').click()
    const [copy] = await events()
    await show(copy, saved)
    const sent = await submit()
    assert.deepEqual(sent.delegation, task.delegation)
    assert.deepEqual(sent.expectedDelegates, [recipientKey(project, api), recipientKey(project, qa)])
    await show(copy, { ...saved, workers: [{ ...lead, lead: false }, { ...api, lead: true }, qa] })
    await blocked()
    assert.ok(await button('Remove shortlist and use project rules').isVisible())
    await show(copy, { ...saved, tasks: [{ ...task, assignmentVersion: 'v2', delegation: { mode: 'off' } }] })
    await blocked()
    assert.match(await page.getByRole('alert').innerText(), /original assignment changed/)
  })

  await t.test(
    'missing IDs are removable and plan-only submissions carry no shortlist authority',
    async () => {
      const p = { ...saved, workers: [lead, qa] }
      await show(edit, p)
      await blocked('Save changes')
      await summary.click()
      await choice(/service.*unavailable/).press('Space')
      const sent = await submit('Save changes')
      assert.deepEqual(sent.delegation.recipients, [qa.id])
      assert.deepEqual(sent.expectedDelegates, [recipientKey(p, qa)])
      await openNew(project)
      await choice(/QA/).check()
      await page.getByLabel('Draft a mission for my review').check()
      const plan = await submit('Request plan')
      assert.equal(plan.planOnly, true)
      assert.ok(!Object.hasOwn(plan, 'delegation'))
      assert.ok(!Object.hasOwn(plan, 'expectedDelegates'))
    },
  )
  await t.test('malformed grants cannot open a broad copy or crash receipts', async () => {
    for (const recipients of [undefined, 'service', [api.id, api.id], [api.id, {}], []]) {
      const p = { ...saved, tasks: [{ ...task, delegation: { mode: 'shortlist', recipients } }] }
      await show(details, p)
      assert.match(await page.locator('.rd-body').innerText(), /Invalid selection/)
      await button('Reuse task').click()
      await show((await events())[0], p)
      await blocked()
      await summary.click()
      assert.equal(await rules.inputValue(), 'shortlist')
      await choice(/QA/).check()
      assert.deepEqual((await submit()).delegation, { mode: 'shortlist', recipients: [qa.id] })
    }
  })
  assert.deepEqual(errors, [])
})
