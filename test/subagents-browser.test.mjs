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
