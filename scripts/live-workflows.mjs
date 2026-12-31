// Opt-in trial using an empty Relay database, two synthetic user requests
// and a separately approved analysis through the linked Default Codex.
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { relayServer } from '../test/helpers/relay-server.mjs'
import { button, poll } from '../test/helpers/loopback-host.mjs'

export async function trial(environment) {
  const relay = relayServer('workflow-live', { built: true })
  Object.assign(relay.env, environment)
  const prompts = [
    'Compare the warehouse manifest to the returns and group discrepancies by reason. Give a short plain text report. Manifest lists six cartons, returns show four cartons and two missing receipts.',
    'Compare the warehouse manifest to the returns and group discrepancies by reason. Give a short plain text report. Manifest lists eight cartons, returns show five cartons and three missing receipts.',
  ]
  let browser
  try {
    const url = await relay.start()
    await poll(async () => {
      const s = await relay.state()
      return s.online && s.signedIn
    }, 'Default Codex')
    browser = await chromium.launch()
    const page = await browser.newPage({ viewport: { width: 1100, height: 760 } })
    page.setDefaultTimeout(11000)
    const click = (name, root = page) => button(root, name).click()
    const dialog = page.getByRole('dialog', { name: 'Workflow learning', exact: true })
    const box = (name) => page.getByRole('checkbox', { name, exact: true })
    const open = async () => {
      await click('Run traces', page.locator('.desk-side'))
      await click('Workflow learning')
      await dialog.waitFor()
    }
    let sent = 0,
      approved = false,
      analysis = 0
    await page.route('**/api/desks/routine-assist', (route) => {
      const { prompt } = route.request().postDataJSON()
      if (prompt !== prompts[sent++]) return route.abort()
      return route.continue()
    })
    await page.route('**/api/desks/workflows', (route) => {
      const { action, account } = route.request().postDataJSON()
      if (action === 'analyze' && (!approved || account !== 'default' || ++analysis > 1)) return route.abort()
      return route.continue()
    })
    await page.goto(url + '/#personal')
    await click('Run traces', page.locator('.desk-side'))
    await box('Record run traces').click()
    await poll(() => box('Record run traces').isChecked(), 'trace opt-in')
    await click('Workflow learning')
    await box('Save workflow examples').click()
    await poll(() => box('Save workflow examples').isChecked(), 'example opt-in')
    await dialog.getByText('No examples yet').waitFor()
    await click('Close workflow learning')
    await click('Close traces')
    for (const prompt of prompts) {
      const field = page.getByRole('textbox', { name: 'Message Relay', exact: true })
      await field.fill(prompt)
      const answer = page.waitForResponse((r) => r.url().endsWith('/api/desks/routine-assist'), {
        timeout: 160000,
      })
      await field.press('Enter')
      const r = await answer
      assert.ok(r.ok(), 'Codex did not complete a synthetic chat turn')
      await page
        .locator('.relay-meta')
        .getByText(/Chats stay/)
        .waitFor()
    }
    assert.equal(sent, 2)
    console.log('Two Today responses completed.')
    await open()
    await dialog.getByText('Examples · 2').waitFor()
    for (const prompt of prompts) {
      const row = dialog.locator('summary').filter({ hasText: prompt.slice(-40) })
      if ((await row.count()) === 1) await row.click()
      else
        await dialog
          .locator('summary')
          .filter({ hasText: 'warehouse manifest' })
          .nth(prompts.indexOf(prompt))
          .click()
      await dialog.getByRole('button', { name: 'Add correction' }).first().click()
      await dialog.getByRole('textbox').fill('Flag missing receipts first.')
      await click('Save correction', dialog)
      await dialog.getByText('Examples · 2').waitFor()
    }
    await click('Select group', dialog)
    await click('Preview examples', dialog)
    const preview = JSON.parse(await dialog.locator('pre').textContent())
    assert.deepEqual(preview.examples.map((e) => e.request).sort(), [...prompts].sort())
    assert.ok(preview.examples.every((e) => e.correction === 'Flag missing receipts first.'))
    assert.equal(analysis, 0)
    console.log('Found a group locally and verified the exact preview before approval.')
    approved = true
    const answer = page.waitForResponse(
      (r) => r.url().endsWith('/api/desks/workflows') && r.request().postDataJSON().action === 'analyze',
      { timeout: 180000 },
    )
    await click('Send to Codex', dialog)
    const response = await (await answer).json()
    if (response.error) throw Error(response.error)
    assert.equal(analysis, 1)
    assert.ok(response.result.workflow)
    await click('Save workflow', dialog)
    await dialog.getByText('Saved workflows · 1').waitFor()
    await page.goto('about:blank')
    await relay.stop()
    await page.goto((await relay.start()) + '/#personal')
    await open()
    await dialog.getByText('Saved workflows · 1').waitFor()
    console.log('Saved a reviewed workflow and reopened it after restart.')
    await click('Forget all examples', dialog)
    await click('Confirm removal', dialog)
    await dialog.getByText('No examples yet').waitFor()
    assert.equal(await dialog.getByText('Saved workflows · 1').count(), 0)
    console.log('Forgetting the evidence removed the dependent workflow.')
  } finally {
    await relay.cleanup(browser)
  }
}
if (process.argv[2] === '--live')
  await trial({
    CODEX_BIN: process.env.CODEX_BIN || 'codex',
    CODEX_HOME: process.env.CODEX_HOME || join(homedir(), '.codex'),
  })
