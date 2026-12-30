import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { button, poll } from '../test/helpers/loopback-host.mjs'
import { relayServer } from '../test/helpers/relay-server.mjs'

const names = ['Linden Studio contract', 'Linden Studio production brief', 'Linden Studios contract']
const csv = `kind,title,body,date,owner,status
plan,Linden Studio contract,Linden Studio final proof deadline is 2028-04-11.,2028-04-11,Imani,Signed
task,Linden Studio production brief,Linden Studio final proof deadline is 2028-04-18.,2028-04-18,Imani,Signed
plan,Linden Studios contract,Linden Studios final proof deadline is 2028-05-09.,2028-05-09,Imani,Signed
update,Other account,EXCLUDED private update.,,Kai,Draft`
const question =
  'What is the final proof deadline for the client named exactly “Linden Studio”? Use YYYY-MM-DD.'
const trials = [
  { selected: [0, 1, 2], cited: [0, 1], warning: 'Sources disagree' },
  { selected: [1, 2], cited: [1] },
  { selected: [2], cited: [], warning: 'Missing or ambiguous information' },
]

async function run() {
  const relay = relayServer('linked-sources', { built: true })
  relay.env.CODEX_BIN = process.env.CODEX_BIN || 'codex'
  relay.env.CODEX_HOME = process.env.CODEX_HOME || join(homedir(), '.codex')
  let context
  try {
    const url = await relay.start()
    await poll(async () => {
      const state = await relay.state()
      return state.online && state.signedIn
    }, 'Default Codex')
    context = await chromium.launchPersistentContext(join(relay.home, 'browser'), {
      viewport: { width: 840, height: 560 },
    })
    const page = context.pages()[0]
    page.setDefaultTimeout(10000)
    let sent = 0
    await page.route(url + '/api/desks/linked-assist', (route) => {
      const body = route.request().postDataJSON()
      const trial = trials[sent]
      if (
        !trial ||
        body.account ||
        body.prompt !== question ||
        /EXCLUDED|\.csv|"source"/.test(JSON.stringify(body)) ||
        JSON.stringify(body.items.map((i) => i.title)) !== JSON.stringify(trial.selected.map((i) => names[i]))
      )
        return route.abort()
      sent++
      return route.continue()
    })
    await page.goto(url + '/#start')
    await button(page, 'Import a plan').click()
    await page.getByLabel('Choose plan files', { exact: true }).setInputFiles({
      name: 'Proofs.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(csv),
    })
    await button(page, 'Create workspace').click()
    for (const { selected, cited, warning } of trials) {
      for (const [index, name] of names.entries())
        await page
          .getByRole('checkbox', { name: 'Include ' + name, exact: true })
          .setChecked(selected.includes(index))
      await page.getByRole('textbox', { name: 'Ask about this workspace' }).fill(question)
      const response = page.waitForResponse(url + '/api/desks/linked-assist', { timeout: 310000 })
      await button(page, 'Ask Relay').click()
      const result = await response
      assert.ok(result.ok(), 'Linked assistant HTTP ' + result.status)
      const answer = page.locator('.linked-answer')
      await answer.waitFor()
      const text = await answer.locator('.linked-answer-text').innerText()
      console.log(selected.length, 'selected.', text)
      if (warning) await answer.getByText(warning, { exact: true }).waitFor()
      else assert.equal(await answer.locator('strong').count(), 0)
      assert.equal(await answer.locator('.linked-proposal').count(), 0)
      assert.doesNotMatch(text, /2028-05-09|Linden Studios/i)
      for (const [i, date] of ['2028-04-11', '2028-04-18'].entries())
        assert.equal(text.includes(date), cited.includes(i))
      const citations = answer.locator('.linked-citations button')
      for (const [i, name] of names.entries()) {
        const links = citations.filter({ hasText: name })
        assert.equal((await links.count()) > 0, cited.includes(i))
        if (!cited.includes(i)) continue
        await links.first().click()
        assert.equal(await page.locator('.linked-record h2').innerText(), name)
        assert.match(
          await page.locator('.linked-record summary').innerText(),
          new RegExp('Proofs.csv · Line ' + (i + 2)),
        )
        await button(page, 'Close record').click()
      }
    }
    assert.equal(sent, trials.length)
  } finally {
    await relay.cleanup(context)
  }
}

if (process.argv[2] === '--live') await run()
else console.log('Build Relay and pass --live to ask Default Codex three questions about synthetic records.')
