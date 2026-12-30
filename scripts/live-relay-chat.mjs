// Disposable Relay workspace. Only the synthetic conversation goes to Default Codex.
import assert from 'node:assert/strict'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { button, poll } from '../test/helpers/loopback-host.mjs'
import { relayServer } from '../test/helpers/relay-server.mjs'

if (process.argv[2] !== '--live') {
  console.log('Pass --live after building Relay for two Default Codex turns on synthetic work.')
  console.log('Add --rewrite for a third turn revising a selection in a working draft.')
  console.log('Use --file instead of --rewrite to run the third turn on a disposable Markdown file.')
  process.exit(0)
}
const relay = relayServer('live-relay-chat', { built: true })
relay.env.CODEX_BIN = process.env.CODEX_BIN || 'codex'
relay.env.CODEX_HOME = process.env.CODEX_HOME || join(homedir(), '.codex')
let browser
try {
  const url = await relay.start()
  const waitForAccount = () =>
    poll(async () => {
      const state = await relay.state()
      return state.online && state.signedIn
    }, 'Default Codex')
  await waitForAccount()
  browser = await chromium.launch()
  const page = await browser.newPage()
  const errors = [],
    calls = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (r) => {
    if (r.url().endsWith('/api/desks/routine-assist')) calls.push(r.postDataJSON())
  })
  await page.goto(url + '/#start')
  const log = page.getByRole('log')
  const ask = async (prompt) => {
    await page.getByRole('textbox', { name: 'Message Relay' }).fill(prompt)
    await button(page, 'Send message').click()
    const error = page.locator('.relay-chat [role=alert]')
    await button(page, 'Send message').or(error).first().waitFor({ timeout: 310000 })
    if (await error.count()) throw Error(await error.first().innerText())
  }
  await ask(
    'Draft one short paragraph for our museum volunteers using these notes. Saturday tour moves to 2 pm. Meet at the side gate. Include the exact reference MUSEUM-154. Do not send it.',
  )
  assert.match(await log.locator('.rd-md').innerText(), /MUSEUM-154/)
  console.log('The first reply retained the synthetic tour code.')
  await ask(
    'Turn that into a reusable weekly writing routine for future tours. Use exactly one field named Tour notes. Keep the specific reference out of the template.',
  )
  assert.equal(calls.length, 2)
  assert.deepEqual(
    calls.map((c) => [c.mode, c.history.length]),
    [
      ['chat', 0],
      ['chat', 1],
    ],
  )
  await button(page, 'Review routine').click()
  const field = (name) => page.getByRole('textbox', { name, exact: true })
  assert.equal(await field('Field 1').inputValue(), 'Tour notes')
  assert.equal(await field('Field 2').count(), 0)
  assert.doesNotMatch(await page.locator('.routine-start textarea').inputValue(), /MUSEUM-154/)
  assert.equal((await relay.state()).customSpaces.length, 0)
  await button(page, 'Create workspace').click()
  await field('Tour notes').waitFor()
  await relay.restart(page)
  await field('Tour notes').waitFor()
  await button(page, 'Today').click()
  await log.getByRole('button', { name: 'Review routine' }).waitFor()
  assert.equal(calls.length, 2)
  assert.deepEqual(errors, [])
  console.log(
    'Reviewed the follow-up, created a routine, then reopened both the routine and conversation after restart.',
  )
  const fileTrial = process.argv.includes('--file')
  if (fileTrial || process.argv.includes('--rewrite')) {
    await waitForAccount()
    const draft = field('Draft text')
    const prefix = 'Local planning note.\n'
    const passage = 'MUSEUM-154 starts at 2 pm on Saturday.'
    const suffix = '\nLocal sign-off.'
    const full = prefix + passage + suffix
    const source = join(relay.home, 'museum.md')
    const moved = join(relay.home, 'moved.md')
    if (fileTrial) {
      await writeFile(source, full, { flag: 'wx' })
      await button(page, 'Open file').click()
      const dialog = page.getByRole('dialog', { name: 'Open a draft' })
      await dialog.locator('input[type=file]').setInputFiles(source)
      await button(dialog, 'Open copy').click()
      assert.equal(await draft.inputValue(), full)
      await page.getByText('Saved in this chat', { exact: true }).waitFor()
      assert.equal(calls.length, 2)
      await rename(source, moved)
    } else {
      await button(page, 'Edit draft').first().click()
      await draft.fill(full)
    }
    await draft.evaluate(
      (el, range) => el.setSelectionRange(...range),
      [prefix.length, prefix.length + passage.length],
    )
    await button(page, 'Revise').click()
    const prompt = 'Correct the start time from 2 pm to 3 pm. Keep the same format and reference.'
    await field('Revision instructions').fill(prompt)
    await button(page, 'Suggest changes').click()
    const review = page.getByRole('dialog', { name: 'Revise draft' })
    const error = review.getByRole('alert')
    await button(review, 'Apply revision').or(error).first().waitFor({ timeout: 310000 })
    if (await error.count()) throw Error(await error.innerText())
    assert.deepEqual(calls.slice(2), [{ mode: 'rewrite', text: passage, prompt }])
    assert.equal(await draft.inputValue(), full)
    await button(review, 'Preview').click()
    const proposed = await review.locator('pre').textContent()
    assert.match(proposed, /MUSEUM-154/)
    assert.match(proposed, /3(?::00)?\s*p\.?m/i)
    assert.doesNotMatch(proposed, /2(?::00)?\s*p\.?m/i)
    await review.getByText(/Saved in this chat/).waitFor()
    await relay.restart(page)
    assert.equal(await draft.inputValue(), full)
    await button(page, 'Resume revision').click()
    await button(review, 'Preview').click()
    assert.equal(await review.locator('pre').textContent(), proposed)
    assert.equal(calls.length, 3)
    console.log('Reopened the pending suggestion after restart without submitting the passage again.')
    await button(review, 'Apply revision').click()
    assert.equal(await draft.inputValue(), prefix + proposed + suffix)
    await page.getByText('Saved in this chat', { exact: true }).waitFor()
    if (fileTrial) {
      await relay.restart(page)
      await button(page, 'Save a copy').click()
      const [copy] = await Promise.all([page.waitForEvent('download'), button(page, 'Save copy').click()])
      assert.equal(copy.suggestedFilename(), 'museum-copy.md')
      assert.equal(await readFile(await copy.path(), 'utf8'), prefix + proposed + suffix)
      assert.equal(await readFile(moved, 'utf8'), full)
      console.log('Recovered the edited Markdown after a restart with the source moved. Verified both files.')
    } else {
      await page.reload()
      await button(page, 'Edit draft').first().click()
    }
    assert.equal(await draft.inputValue(), prefix + proposed + suffix)
    await button(page, 'Draft history').click()
    await button(page, 'Restore version').click()
    assert.equal(await draft.inputValue(), full)
    await page.getByText('Saved in this chat', { exact: true }).waitFor()
    assert.equal(calls.length, 3)
    assert.deepEqual(errors, [])
    console.log('Revised only the selected sentence, reloaded it and restored the previous draft locally.')
  }
} finally {
  await relay.cleanup(browser)
}
