import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

const api = { id: 'api', revision: 2 }
const ui = { id: 'ui', revision: 1 }
const extra = { id: 'qa', revision: 1 }
const contract = { ...api, decision: true, text: 'Keep the API stable.' }
const layout = { id: ui.id, decision: true, text: 'Support mobile layouts.' }
const revised = { ...contract, revision: 3, text: 'Change the API.', history: [contract] }
const run = { task: 'release', key: 'initial', turn: 'turn' }
const lead = { id: 'lead', name: 'Ari', role: 'Lead', lead: true, skin: 0, chat: [], run }
const peer = { id: 'peer', name: 'Bea', role: 'Engineer', skin: 1, chat: [] }
const decisionRefs = [api, ui]
const task = {
  id: run.task,
  title: 'Prepare release',
  worker: lead.id,
  status: 'working',
  at: 1,
  deps: [],
  decisionRefs,
  attempts: [{ id: run.key, worker: lead.id, startedAt: 2, status: 'working', decisionRefs }],
}
const project = {
  id: 'paper',
  name: 'Paper',
  cwd: '/fixture',
  branch: 'main',
  workers: [lead, peer],
  tasks: [task],
  notes: [contract, layout, { ...extra, decision: true, text: 'Run checks.' }],
  messages: [],
  issues: [],
  events: [],
}

test('manual subtask decisions are a reviewed choice', async (t) => {
  const fixture = await detailsPage(t)
  if (!fixture) return
  const { page, errors } = fixture
  const show = (panel, p = project) => page.evaluate((args) => window.show(args), [p, panel])
  const events = () => page.evaluate(() => window.events.splice(0))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const delegate = button('Delegate task')
  const copy = button('Copy lead decisions')
  const preview = page.locator('.dg-lead')
  const goal = page.locator('[name=title]')
  const choose = (name) => page.getByRole('checkbox', { name })
  const summary = page.locator('summary').filter({ hasText: 'Require decisions' })
  async function start() {
    await show({ kind: 'task', id: task.id })
    await delegate.click()
    const [manual] = await events()
    await show(manual)
    await goal.fill('Review the release')
    return manual
  }
  async function submit() {
    await delegate.press('Enter')
    const [sent] = await events()
    assert.equal(sent.type, 'task')
    assert.equal(sent.data.expectedParentAttempt, run.key)
    assert.equal(sent.data.delegation, undefined)
    return sent.data.decisionRefs
  }
  async function blocked() {
    assert.ok(await delegate.isDisabled())
    await goal.evaluate((el) => el.form.requestSubmit())
    assert.deepEqual(await events(), [])
    assert.equal(await goal.inputValue(), 'Review the release')
  }

  await t.test('no automatic copy, including when the lead has a stale or unavailable pin', async () => {
    await show({ kind: 'task', worker: peer.id })
    assert.equal(await preview.count(), 0)
    await show(
      { kind: 'task', source: task.id, expectedParentAttempt: run.key, worker: peer.id },
      { ...project, tasks: [{ ...task, decisionRefs: [] }] },
    )
    assert.equal(await preview.count(), 0)
    const manual = await start()
    assert.match(await preview.innerText(), /0 of 2 included/)
    assert.deepEqual(await submit(), [])
    for (const [notes, warning] of [
      [[revised, layout], /Current v3/],
      [[{ ...contract, revision: 3, history: [contract], withdrawn: true }, layout], /Withdrawn/],
      [[layout], /Missing/],
    ]) {
      await show(manual, { ...project, notes })
      assert.match(await preview.innerText(), warning)
      assert.ok(await copy.isDisabled())
    }
    assert.deepEqual(await submit(), [])
  })

  await t.test(
    'keyboard copy merges only missing pins and preserves explicit choices on a phone',
    async () => {
      await page.setViewportSize({ width: 340, height: 700 })
      await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
      const manual = await start()
      await summary.press('Enter')
      await choose(/Run checks/).press('Space')
      await choose(/mobile layouts/).press('Space')
      assert.match(await preview.innerText(), /1 of 2 included/)
      await copy.press('Enter')
      // A sibling subtask can legitimately change the parent's version.
      await show(manual, { ...project, tasks: [{ ...task, assignmentVersion: 'new', deps: ['sibling'] }] })
      const text = await preview.innerText()
      assert.match(text, /2 of 2 included/)
      assert.ok(text.includes(contract.text) && text.includes('v2') && text.includes(layout.text))
      assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      assert.deepEqual(await events(), [])
      assert.deepEqual(await submit(), [extra, ui, api])
    },
  )

  await t.test('copied pins stay exact through a live revision and remain removable', async () => {
    const manual = await start()
    await copy.click()
    await show(manual, { ...project, notes: [revised, layout] })
    await blocked()
    assert.match(await preview.innerText(), /Current v3/)
    const original = choose(/Keep the API/)
    if (!(await original.isVisible())) await summary.click()
    assert.ok(await original.isChecked())
    await original.uncheck()
    assert.deepEqual(await submit(), [ui])
  })

  await t.test(
    'an updated attempt or changed lead scope invalidates the draft without clearing it',
    async () => {
      for (const changed of [
        { workers: [{ ...lead, run: { ...run, key: 'retry' } }, peer] },
        { tasks: [{ ...task, decisionRefs: [ui] }] },
        { workers: [{ ...lead, id: 'other' }, peer], tasks: [{ ...task, worker: 'other' }] },
      ]) {
        const manual = await start()
        await copy.click()
        await show(manual, { ...project, ...changed })
        await blocked()
        assert.equal(await copy.count(), 0)
      }
    },
  )

  await t.test('a revision landing during a click cannot authorize a new version', async () => {
    const manual = await start()
    await page.setViewportSize({ width: 1040, height: 820 })
    await page.evaluate(() => (document.documentElement.dataset.theme = 'light'))
    const changed = { ...project, notes: [{ ...revised, text: contract.text }, layout] }
    await copy.hover()
    await page.mouse.down()
    await show(manual, changed)
    await page.mouse.up()
    assert.ok(await copy.isDisabled())
    assert.match(await preview.innerText(), /0 of 2 included/)

    await show(manual)
    await summary.click()
    const choice = choose(/Keep the API/)
    await choice.hover()
    await page.mouse.down()
    await show(manual, changed)
    await page.mouse.up()
    assert.equal(await choice.isChecked(), false)
    await choice.check()
    assert.match(await preview.innerText(), /Subtask uses v3/)
    assert.deepEqual(await submit(), [{ id: api.id, revision: 3 }])
  })

  for (const child of [false, true]) {
    await t.test(
      `Edit on a ${child ? 'child' : 'regular'} task guards new pins without upgrading accepted ones`,
      async () => {
        const entry = {
          id: 'edit',
          title: 'Check release',
          worker: peer.id,
          status: 'queued',
          assignmentVersion: 'v1',
          deps: [],
          decisionRefs: [api],
          ...(child ? { parent: task.id } : {}),
        }
        const p = { ...project, tasks: [task, entry] }
        const panel = { kind: 'task', tab: 'edit', id: entry.id }
        const save = button('Save changes')
        for (const withdrawn of [false, true]) {
          await show({ kind: 'task', id: task.id })
          await show(panel, p)
          await goal.fill('Check release again')
          const added = choose(/Run checks/)
          if (!(await added.isVisible())) await summary.press('Enter')
          await added.press('Space')
          assert.ok(await save.isEnabled())

          const original = project.notes[2]
          const changed = {
            ...original,
            revision: 2,
            text: 'Run full checks.',
            withdrawn,
            history: [original],
          }
          await show(panel, { ...p, notes: [revised, layout, changed] })
          await goal.evaluate((el) => el.form.requestSubmit())
          assert.deepEqual(await events(), [])
          assert.ok(await save.isDisabled())
          assert.equal(await goal.inputValue(), 'Check release again')

          await added.press('Space')
          if (!withdrawn) await choose(/Run full checks/).press('Space')
          assert.ok(await save.isEnabled())
          await save.press('Enter')
          const [sent] = await events()
          assert.equal(sent.type, 'editTask')
          assert.deepEqual(sent.data.expectedDecisionRefs, [api])
          assert.deepEqual(sent.data.decisionRefs, withdrawn ? [api] : [api, { id: extra.id, revision: 2 }])
        }
      },
    )
  }

  await t.test('only differences from the current parent appear on a live child', async () => {
    const child = {
      id: 'review',
      title: 'Review',
      worker: peer.id,
      deps: [],
      status: 'queued',
      parent: task.id,
    }
    const showChild = (fields) =>
      show({ kind: 'task', id: child.id }, { ...project, tasks: [task, { ...child, ...fields }] })
    await showChild({ decisionRefs: [ui] })
    await preview.locator('summary').press('Enter')
    const text = await preview.innerText()
    assert.match(text, /1 of 2 included/)
    assert.ok(text.includes(contract.text) && !text.includes(layout.text))
    assert.equal(await copy.count(), 0)
    await showChild({ decisionRefs })
    assert.equal(await preview.count(), 0)
    await showChild({ status: 'completed' })
    assert.equal(await preview.count(), 0)
  })
  assert.deepEqual(errors, [])
})
