import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

test('only reviewed model keys go to the lead, a stale choice blocks submit and receipts show the brief', async (t) => {
  const fixture = await detailsPage(t)
  if (!fixture) return
  const { page, errors } = fixture
  const lead = { id: 'lead', name: 'Captain', role: 'Lead', lead: true, skin: 0, chat: [] }
  const p = {
    id: 'p',
    name: 'Example',
    cwd: '/demo',
    branch: 'main',
    workerLimit: 4,
    workers: [lead],
    tasks: [],
    messages: [],
    events: [],
    issues: [],
    notes: [],
  }
  const provider = 'gemini',
    account = 'personal'
  const low = { provider, account, key: 'low', model: 'helium', label: 'Gemini Helium', effort: 'low' }
  const high = { ...low, key: 'high', effort: 'high' }
  const show = (choices, panel = { kind: 'task', worker: 'lead' }, project = p) =>
    page.evaluate(
      (args) => window.show(args),
      [
        project,
        panel,
        {
          online: true,
          signedIn: true,
          projects: [project],
          subagentAccounts: [
            { provider, account, state: 'Ready', choices },
            {
              provider: 'claude',
              account: 'Subscription · local',
              personal: true,
              state: 'Ready',
              choices: [
                {
                  key: 'local-opus',
                  provider: 'claude',
                  account: 'Subscription · local',
                  model: 'claude-opus-4-6',
                  label: 'claude-opus-4-6',
                },
              ],
            },
          ],
        },
      ],
    )
  await page.setViewportSize({ width: 370, height: 770 })
  await show([low, high])
  await page.locator('[name="title"]').fill('Review math')
  await page.locator('summary').filter({ hasText: 'Subagent models' }).click()
  const group = page.getByRole('group', { name: 'Google · personal' })
  const box = group.getByRole('checkbox', { name: 'Gemini Helium · low' })
  await box.check()
  const send = page.getByRole('button', { name: 'Assign task', exact: true })
  await show([high])
  assert(await send.isDisabled())
  await page.getByRole('button', { name: 'Clear selection' }).click()
  await group.getByRole('checkbox').check()
  const local = page.getByRole('group', { name: 'Claude Code · Subscription · local' })
  await local.getByText(/answer automatically using this Claude subscription/).waitFor()
  const opus = local.getByRole('checkbox', { name: 'claude-opus-4-6' })
  assert.equal(await opus.isChecked(), false)
  await opus.check()
  await send.click()
  const action = await page.evaluate(() => window.events.find((e) => e.type === 'task'))
  assert.deepEqual(action.data.subagentKeys, ['high', 'local-opus'])
  const task = {
    id: 'done',
    worker: 'lead',
    title: 'Review math',
    at: 12,
    status: 'completed',
    deps: [],
    subagentGrant: { worker: 'lead', routes: [high] },
    subagents: [
      {
        ...high,
        id: 'child',
        role: 'Tester',
        name: 'MathCheck',
        status: 'completed',
        goal: 'Multiply two numbers',
        result: 'The result is 703.',
      },
    ],
  }
  await show([high], { kind: 'task', id: 'done' }, { ...p, tasks: [task] })
  await page.locator('summary').filter({ hasText: 'MathCheck' }).click()
  await page.getByText('The result is 703.', { exact: false }).first().waitFor({ timeout: 3000 })
  assert.deepEqual(errors, [])
})

test('Astra takes every ready login in Chat and New task, excluding keys, stale profiles and later logins on retry', async (t) => {
  const fixture = await detailsPage(t)
  if (!fixture) return
  const { page, errors } = fixture
  const lead = {
    id: 'lead',
    name: 'Astra',
    role: 'Engineer',
    lead: true,
    skin: 0,
    chat: [],
    nextSettings: { model: 'gpt-6.3-astra' },
  }
  const p = {
    id: 'shop',
    name: 'Shop',
    cwd: '/demo',
    branch: 'main',
    workerLimit: 4,
    workers: [lead],
    tasks: [],
    messages: [],
    events: [],
    issues: [],
    notes: [],
  }
  const profile = (provider, account, keys, personal = false) => ({
    provider,
    account,
    state: keys.length ? 'Ready' : 'Unavailable',
    personal,
    choices: keys.map((key) => ({ provider, account, key, model: key, label: key })),
  })
  const accounts = [
    profile('codex', 'main', ['astra', 'luna']),
    profile('codex', 'other', ['secondary']),
    profile('gemini', 'google', ['helium-low', 'helium-high']),
    profile('gemini', 'signed-out', []),
    profile('claude', 'Subscription · personal', ['sonnet'], true),
    profile('claude', 'API', ['billed']),
    { ...profile('copilot', 'work', ['reviewer']), managedLabel: 'work' },
    { ...profile('grok', 'home', ['build']), managedLabel: 'home' },
  ]
  const task = { kind: 'task', worker: 'lead' }
  const chat = { kind: 'thread', id: 'lead' }
  const show = (panel) =>
    page.evaluate(
      (args) => window.show(args),
      [
        p,
        panel,
        {
          projects: [p],
          online: true,
          signedIn: true,
          automaticLeadModels: ['gpt-6.3-astra'],
          subagentAccounts: accounts,
        },
      ],
    )
  const box = page.getByRole('checkbox', { name: /All signed-in models/ })
  await show(task)
  assert.ok(await box.isChecked())
  await box.uncheck()
  await show(chat)
  assert.ok(!(await box.isChecked()))
  await box.check()
  await show(task)
  assert.ok(await box.isChecked())
  await page.locator('[name=title]').fill('Delegate a review')
  await page.getByRole('button', { name: 'Assign task', exact: true }).click()
  const sent = () => page.evaluate(() => window.events.filter((e) => e.type === 'task').map((e) => e.data))
  const expected = ['astra', 'luna', 'secondary', 'helium-low', 'helium-high', 'sonnet', 'reviewer', 'build']
  assert.deepEqual((await sent())[0].subagentKeys, expected)
  accounts[2] = profile('gemini', 'google', [])
  await show(chat)
  const input = page.getByLabel('Message Astra')
  await input.fill('Compare the alternatives')
  // Lose the acknowledgement after recording this chat submission.
  await page.evaluate(() => {
    window.responses = {
      get task() {
        delete window.responses
        throw new Error('Disconnected')
      },
    }
  })
  await input.press('Enter')
  const first = (await sent())[1]
  assert.deepEqual(first.subagentKeys, ['astra', 'luna', 'secondary', 'sonnet', 'reviewer', 'build'])
  accounts.push(profile('gemini', 'new', ['neon']))
  await show(chat)
  await page.getByText(/Delivery unconfirmed/).waitFor()
  await input.press('Enter')
  assert.deepEqual((await sent())[2], first)
  await show(task)
  const handoff = page.getByLabel(/Prepare a Claude Code handoff/)
  await handoff.check()
  assert.equal(await box.count(), 0)
  await handoff.uncheck()
  assert.ok(await box.isChecked())
  await page.locator('[name=title]').fill('Compare again')
  await page.getByRole('button', { name: 'Assign task', exact: true }).click()
  assert.deepEqual((await sent()).at(-1).subagentKeys, [...first.subagentKeys, 'neon'])
  assert.deepEqual(errors, [])
})
