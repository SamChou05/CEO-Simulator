// Opt-in only. No real workspace records, server tokens or machine state.
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { button, poll } from '../test/helpers/loopback-host.mjs'
import { relayServer } from '../test/helpers/relay-server.mjs'

async function trial() {
  const relay = relayServer('mcp-live', { built: true })
  relay.env.CODEX_BIN = process.env.CODEX_BIN || 'codex'
  relay.env.CODEX_HOME = process.env.CODEX_HOME || join(homedir(), '.codex')
  let browser
  try {
    const url = await relay.start()
    await poll(async () => {
      const s = await relay.state()
      return s.online && s.signedIn
    }, 'Default Codex')
    browser = await chromium.launch()
    const page = await browser.newPage({ viewport: { width: 840, height: 560 } })
    page.setDefaultTimeout(9000)
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    const query = 'Excel Window FreezePanes property'
    const question =
      'What does FreezePanes do in Excel? Cite an exact short phrase from the connected result.'
    let sent = 0
    await page.route('**/api/desks/pane-assist', (route) => {
      const body = route.request().postDataJSON()
      if (
        sent ||
        body.account ||
        body.prompt !== question ||
        body.memory ||
        body.panes.length !== 1 ||
        body.panes[0].kind !== 'connected' ||
        !/FreezePanes/i.test(body.panes[0].text) ||
        JSON.stringify(body).includes('UNSHARED')
      )
        return route.abort()
      sent++
      return route.continue()
    })
    await page.goto(url + '/#personal')
    const click = (label, root = page) => button(root, label).click()
    const settings = page.getByRole('dialog', { name: 'Integrations' })
    await click('Integrations', page.locator('.desk-side'))
    await click('Connect Microsoft Learn', settings)
    const permissions = button(settings, 'Permissions')
    await permissions.or(settings.getByRole('alert')).first().waitFor({ timeout: 40000 })
    if (!(await permissions.count())) throw Error('Microsoft Learn connection failed.')
    await permissions.click()
    const grant = settings.getByRole('checkbox', { name: 'microsoft_docs_search', exact: true })
    assert.equal(await grant.isChecked(), false)
    await grant.check()
    await click('Save permissions', settings)
    await permissions.waitFor()
    await click('Close integrations', settings)
    console.log('Approved only public documentation search.')
    await click('Open panes')
    const pane = (n) => page.getByRole('region', { name: 'Pane ' + n, exact: true })
    await click('Split right', pane(1))
    const draft = pane(2).getByLabel('Message', { exact: true })
    await draft.fill('UNSHARED chat draft')
    await click('Open tab', pane(1))
    await click('Connected app', pane(1))
    await click('Read from app', pane(1))
    await pane(1).getByRole('textbox', { name: /query/i }).fill(query)
    await click('Run read tool', pane(1))
    const result = pane(1).locator('.mcp-result')
    await result.waitFor({ timeout: 40000 })
    const text = await result.innerText()
    assert.match(text, /FreezePanes/i)
    console.log('Read public documentation through a real MCP server.', text.length, 'characters')
    await click('Ask across panes')
    const review = page.getByRole('dialog', { name: 'Ask across panes' })
    await review.getByRole('textbox').fill(question)
    await review.getByRole('checkbox', { name: /Include Pane 1/ }).check()
    await review.getByText('Preview data for Codex').click()
    const preview = async () => JSON.parse(await review.locator('details pre').innerText())
    assert.equal((await preview()).panes[0].text, undefined)
    await review.getByLabel('Include app result from Pane 1').check()
    const data = await preview()
    assert.equal(data.panes[0].text, text)
    assert.doesNotMatch(JSON.stringify(data), /UNSHARED|receipt|authorization|https:\/\//i)
    await click('Ask Relay', review)
    await review.locator('.pr-answer').or(review.getByRole('alert')).first().waitFor({ timeout: 180000 })
    if (!(await review.locator('.pr-answer').count()))
      throw Error((await review.getByRole('alert').first().innerText()).slice(0, 200))
    assert.equal(sent, 1)
    await review.locator('.pr-citations button').first().click()
    await review.waitFor({ state: 'hidden' })
    await poll(() => result.evaluate((el) => document.activeElement === el), 'focus cited source')
    const selected = await page.evaluate(() => window.getSelection()?.toString())
    assert.ok(selected?.trim() && text.includes(selected))
    console.log('Verified one Codex request and an exact citation back to the connected pane.')
    await click('Resume review')
    await click('Close pane review', review)
    await review.waitFor({ state: 'detached' })
    await click('Integrations', pane(1))
    await click('Disconnect', settings)
    await click('Confirm disconnect', settings)
    await settings.getByText(/No servers connected/).waitFor()
    await click('Close integrations', settings)
    await result.waitFor({ state: 'detached' })
    assert.equal(await draft.inputValue(), 'UNSHARED chat draft')
    assert.deepEqual(errors, [])
    console.log('Disconnected and cleared the result. Preserved the unsent draft.')
  } finally {
    await relay.cleanup(browser)
  }
}

if (process.argv[2] === '--live') await trial()
else
  console.log(
    'Use --live to search public Microsoft Learn documentation and send a selected result to Default Codex.',
  )
