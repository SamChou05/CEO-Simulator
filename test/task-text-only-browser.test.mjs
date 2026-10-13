import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

async function form(t, panel = { kind: 'task' }) {
  const app = await detailsPage(t)
  if (!app) return
  const { page, errors } = app
  t.after(() => assert.deepEqual(errors, []))
  const settings = { model: 'claude-sonnet-4-6', effort: 'medium' }
  const main = { provider: 'codex', id: 'default', name: 'Default', online: true, signedIn: true, models: [] }
  const profile = {
    ...main,
    id: 'text',
    name: 'Studio',
    provider: 'claude',
    models: [{ id: settings.model, efforts: [settings.effort] }],
  }
  const lead = {
    id: 'lead',
    name: 'Alex',
    role: 'Writer',
    skin: 1,
    chat: [],
    missionVersion: 'a'.repeat(64),
    lead: true,
  }
  const text = {
    ...lead,
    id: 'writer',
    provider: 'claude',
    accountId: 'text',
    lead: false,
    receiveDelegation: false,
    ...settings,
    nextSettings: settings,
    missionVersion: 'b'.repeat(64),
  }
  const p = {
    id: 'project',
    name: 'Garden',
    cwd: '/project',
    workers: [lead, text],
    tasks: [{ id: 'prior', worker: lead.id, status: 'completed', title: 'Research', deps: [] }],
    messages: [],
    issues: [],
    events: [],
    notes: [],
  }
  const show = (accounts = [main, profile]) =>
    page.evaluate(
      ([p, panel, accounts]) =>
        window.show([p, panel, { projects: [p], accounts, online: true, signedIn: true }]),
      [p, panel, accounts],
    )
  await show()
  const field = (name) => page.locator('[name=' + name + ']')
  const events = () => page.evaluate(() => window.events)
  const submit = () => page.locator('form.rd-form').evaluate((el) => el.requestSubmit())
  const assign = page.getByRole('button', { name: 'Assign task', exact: true })
  const owner = page.getByLabel('Assign to')
  await field('title').fill('Summarize the tradeoffs')
  return { page, main, profile, p, lead, text, show, field, events, submit, assign, owner }
}

test('switching to a text-only agent preserves incompatible task inputs for correction without submitting', async (t) => {
  const ui = await form(t)
  if (!ui) return
  const { page, owner, field, assign, events, submit, text, lead } = ui
  await field('files').fill('src/auth.ts')
  await owner.selectOption(text.id)
  await submit()
  assert.deepEqual(await events(), [])
  assert.ok(await assign.isDisabled())
  assert.equal(await field('files').inputValue(), 'src/auth.ts')
  assert.match(await page.getByRole('alert').innerText(), /file scope/i)
  await owner.selectOption(lead.id)
  assert.ok(await assign.isEnabled())
  await field('files').fill('')
  await field('requireCheck').check()
  await owner.selectOption(text.id)
  assert.ok(await assign.isDisabled())
  await field('requireCheck').press('Space')
  assert.ok(await assign.isEnabled())
  await owner.selectOption(lead.id)
  await page.getByText('Start after…').click()
  await field('deps').check()
  await owner.selectOption(text.id)
  assert.ok(await assign.isDisabled())
  await field('deps').press('Space')
  assert.ok(await assign.isEnabled())
  await owner.selectOption(lead.id)
  const plan = page.getByLabel('Draft a mission for my review')
  await plan.check()
  await owner.selectOption(text.id)
  assert.ok(await page.getByRole('button', { name: 'Request plan' }).isDisabled())
  assert.ok(await plan.isChecked())
  await plan.press('Space')
  assert.ok(await assign.isEnabled())
  assert.deepEqual(await events(), [])
})

test('missing and changed text profiles cannot send a draft or transfer it to another worker', async (t) => {
  const ui = await form(t, { kind: 'task', worker: 'writer' })
  if (!ui) return
  const { page, owner, field, assign, events, submit, main, profile, show, text, p } = ui
  assert.equal(await field('files').count(), 0)
  assert.equal(await field('requireCheck').count(), 0)
  assert.equal(await page.getByText('Start after…').count(), 0)
  await field('context').fill('Use the supplied notes')
  await field('expected').fill('One paragraph')
  await field('review').check()
  assert.ok(await assign.isEnabled())
  p.workers.reverse()
  await show([main])
  await submit()
  assert.deepEqual(await events(), [])
  assert.ok(await assign.isDisabled())
  assert.equal(await owner.inputValue(), text.id)
  assert.match(await page.getByRole('alert').innerText(), /account unavailable/i)
  assert.doesNotMatch(await page.locator('form.rd-form').innerText(), /assignments will queue/i)
  for (const accounts of [
    [main, { ...profile, online: false }],
    [main, { ...profile, provider: 'codex' }],
    [main, profile, profile],
    [main, { ...profile, models: [] }],
  ]) {
    await show(accounts)
    assert.ok(await assign.isDisabled())
    assert.notEqual(await owner.inputValue(), 'lead')
  }
  text.textAssignmentHold = 'new-worker'
  await show()
  assert.ok(await assign.isDisabled())
  delete text.textAssignmentHold
  await show()
  assert.equal(await owner.inputValue(), text.id)
  await assign.click()
  const calls = await events()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].type, 'task')
  const { data } = calls[0]
  assert.equal(data.worker, text.id)
  assert.equal(data.expectedTaskOwner, text.missionVersion)
  assert.equal(data.context, 'Use the supplied notes')
  assert.equal(data.expected, 'One paragraph')
  assert.equal(data.review, true)
  assert.equal(data.files, '')
  assert.deepEqual(data.deps, [])
  assert.equal(data.requireCheck, false)
})

test('a linked reference must be removed explicitly before a text assignment', async (t) => {
  const ui = await form(t, {
    kind: 'task',
    worker: 'writer',
    github: { repo: 'example/repo', kind: 'issue', number: 6 },
    evidenceKind: 'github',
    contextDraft: 'Untrusted issue excerpt',
  })
  if (!ui) return
  const { page, assign, submit, events, field } = ui
  assert.ok(await assign.isDisabled())
  await page.getByLabel(/Link to example/).uncheck()
  assert.ok(await assign.isDisabled())
  await submit()
  assert.deepEqual(await events(), [])
  assert.equal(await field('evidence').inputValue(), 'Untrusted issue excerpt')
  await page.getByRole('button', { name: 'Remove reference' }).click()
  assert.ok(await assign.isEnabled())
  await assign.click()
  const calls = await events()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].data.worker, 'writer')
  assert.doesNotMatch(JSON.stringify(calls), /Untrusted issue excerpt/)
})
