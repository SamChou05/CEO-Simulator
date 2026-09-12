import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

const primary = {
  id: 'default',
  name: 'Default',
  provider: 'codex',
  online: true,
  signedIn: true,
  defaultModel: 'alpha',
  models: [{ id: 'alpha', efforts: ['high'], defaultEffort: 'high' }],
}
const member = {
  name: 'Ren',
  role: 'Test releases',
  instructions: '',
  lead: false,
  isolated: false,
  skin: 1,
  model: 'beta',
  effort: 'xhigh',
}

test('Studio role preview and collapsed agent settings show the effective effort or hold', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 700 })
  // The offline Details fixture has an opaque origin. Supply only the saved preset.
  await page.evaluate((member) => {
    document.querySelector('.shade').className = 'shade panel-worker'
    const saved = JSON.stringify([{ id: 'qa', name: 'Quality', kind: 'role', members: [member] }])
    Object.defineProperty(window, 'localStorage', {
      value: { getItem: (key) => (key === 'relay:teams:v1' ? saved : null) },
    })
  }, member)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const account = page.getByLabel('Codex account', { exact: true })
  const preview = page.getByRole('region', { name: 'Role preview' })
  const options = page.locator('.rd-agent-options')

  for (const held of [false, true]) {
    await t.test(held ? 'no permitted levels' : 'Extra High limited to Medium', async () => {
      const p = {
        id: held ? 'held' : 'ready',
        name: 'Calendar',
        cwd: '/fixture',
        branch: 'main',
        model: 'alpha',
        effort: 'high',
        effortPolicy: 'medium',
        leadModel: 'beta',
        workerModel: 'worker-only',
        workers: [],
        tasks: [],
        issues: [],
        messages: [],
        notes: [],
        events: [],
      }
      const efforts = held ? ['xhigh', 'ultra'] : ['medium', 'high', 'xhigh', 'ultra']
      const studio = {
        ...primary,
        id: 'studio',
        name: 'Studio',
        defaultModel: 'beta',
        models: [
          { id: 'beta', efforts, defaultEffort: 'ultra' },
          { id: 'worker-only', efforts: ['high'], defaultEffort: 'high' },
        ],
      }
      const snapshot = { ...primary, accounts: [primary, studio], projects: [p] }
      await page.evaluate((args) => window.show(args), [p, { kind: 'worker', tab: p.id }, snapshot])
      await account.selectOption(studio.id)
      await button('Use a role preset').press('Enter')
      assert.match(await preview.innerText(), /Quality · Ren/)
      assert.match(
        await preview.innerText(),
        held ? /Reasoning\s+Next turn on hold\..*Medium or High/ : /Reasoning\s+Role effort policy · medium/,
      )
      await button('Apply role').press('Enter')
      assert.equal(await account.inputValue(), studio.id)
      assert.equal(await options.evaluate((el) => el.open), false)
      const status = held
        ? /Next turn on hold\..*Medium or High/
        : /Project policy · Worker · medium reasoning/
      assert.ok(
        await page.getByRole('status').filter({ hasText: status }).isVisible(),
        'Policy must be visible with settings collapsed',
      )
      assert.equal(await page.getByLabel('Model', { exact: true }).inputValue(), member.model)
      assert.equal(await page.getByLabel('Reasoning effort', { exact: true }).inputValue(), member.effort)
      await options.locator('summary').press('Enter')
      const model = page.getByLabel('Model', { exact: true })
      await model.selectOption('')
      assert.equal(await model.locator('option:checked').innerText(), 'Role default · worker-only')
      const policyStatus = page.getByRole('status').filter({ hasText: 'Project policy' })
      assert.match(await policyStatus.innerText(), /Worker · high reasoning/)
      await page.getByRole('checkbox', { name: 'Team lead' }).check()
      assert.equal(await model.locator('option:checked').innerText(), 'Role default · beta')
      assert.match(await policyStatus.innerText(), /Lead · ultra reasoning/)
      assert.equal(await account.inputValue(), studio.id)
      assert.deepEqual(await page.evaluate(() => window.events), [])
    })
  }
  assert.deepEqual(errors, [])
})
