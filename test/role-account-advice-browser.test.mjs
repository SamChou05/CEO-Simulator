import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

test('new agent and role preview compare approved accounts while leaving the chosen profile alone', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 735 })
  await page.evaluate(() => {
    document.querySelector('.shade').className = 'shade panel-worker'
    Object.defineProperty(window, 'localStorage', { value: { getItem: () => null } })
  })
  const profile = (id, name) => ({
    id,
    name,
    provider: 'codex',
    online: true,
    signedIn: true,
    models: [{ id: 'standard', name: 'Standard', efforts: ['medium', 'high'], defaultEffort: 'medium' }],
    defaultModel: 'standard',
  })
  const primary = profile('default', 'Default')
  const work = profile('work', 'Work')
  const alt = profile('other', 'Studio')
  const accounts = [primary, work, alt]
  const p = {
    id: 'app',
    name: 'App',
    branch: 'main',
    cwd: '/fixture',
    workers: [],
    tasks: [],
    messages: [],
    issues: [],
    notes: [],
    events: [],
    model: 'standard',
    effortPolicy: 'medium',
    usage: { workers: [], limits: { concurrent: 2 } },
    accountRecommendations: {
      revision: 1,
      order: [primary, work, alt].map(({ id, name }) => ({ id, name })),
      rolePreferences: { worker: 'work', lead: 'other' },
    },
  }
  const show = async () =>
    page.evaluate(
      (args) => window.show(args),
      [
        p,
        { kind: 'worker' },
        {
          ...primary,
          accounts,
          projects: [p, { id: 'another', workers: [{ id: 'busy', accountId: 'work', run: { turn: '1' } }] }],
          workspaceCapacity: { limit: 2, occupied: 1, connecting: 0, revision: 1 },
        },
      ],
    )
  const account = page.getByLabel('Codex account', { exact: true })
  const advice = page.locator('.rd-account-advice')
  const summary = advice.locator('summary')
  await show()
  assert.equal(await account.inputValue(), 'default')
  assert.match(await summary.innerText(), /Suggested account · Work/)
  await summary.press('Enter')
  assert.match(
    await advice.innerText(),
    /Worker preference.*standard.*medium.*Quota unchecked.*1 active turn/,
  )
  assert.match(await advice.innerText(), /Less active · Default · 0 active turns/)
  assert.match(await advice.innerText(), /2 project slots free · 1 workspace slot free/)
  assert.equal(await advice.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true)
  await account.selectOption('work')
  assert.match(await summary.innerText(), /Selected match · Work/)
  work.accountChanged = true
  await show()
  assert.match(await summary.innerText(), /Suggested account · Default/)
  assert.match(await advice.innerText(), /Sign-in changed/)
  assert.equal(await account.inputValue(), 'work')
  work.accountChanged = false
  await show()
  await page.getByRole('checkbox', { name: 'Team lead' }).check()
  assert.match(await summary.innerText(), /Suggested account · Studio/)
  assert.match(await advice.innerText(), /Lead preference.*high reasoning/)
  await page.getByRole('button', { name: 'Use a role preset' }).press('Enter')
  await page.getByRole('region', { name: 'Role preview' }).waitFor()
  assert.match(await summary.innerText(), /Suggested account · Studio/)
  alt.online = false
  await show()
  assert.match(await summary.innerText(), /Suggested account · Default/)
  await summary.press('Enter')
  assert.match(await advice.innerText(), /Studio · Lead preference · Offline/)
  assert.match(await advice.innerText(), /Choose the account in Add agent/)
  p.accountRecommendations.order = []
  await show()
  assert.equal(await advice.count(), 0)
  assert.deepEqual(await page.evaluate(() => window.events), [])
  assert.deepEqual(errors, [])
})
