// Disposable desktop browser. Two read-only turns with synthetic material.
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { button, poll } from '../test/helpers/loopback-host.mjs'
import { relayServer } from '../test/helpers/relay-server.mjs'

if (process.argv[2] !== '--live') {
  console.log(
    'Pass --live after building Relay to send synthetic shift notes to Default Codex and request a reusable tracker.',
  )
  console.log('Add --build for up to three additional turns generating and testing a local tracker.')
  process.exit(0)
}

const relay = relayServer('live-source', { built: true })
relay.env.CODEX_BIN = process.env.CODEX_BIN || 'codex'
relay.env.CODEX_HOME = process.env.CODEX_HOME || join(homedir(), '.codex')
let browser
try {
  const url = await relay.start()
  browser = await chromium.launch()
  const page = await browser.newPage()
  const calls = [],
    errors = []
  page.on('request', (r) => {
    if (r.url().endsWith('/api/desks/routine-assist')) calls.push(r.postDataJSON())
  })
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(url + '/#start')
  const field = (name) => page.getByRole('textbox', { name, exact: true })
  const click = (name) => button(page, name).click()
  const ask = async (prompt) => {
    await field('Message Relay').fill(prompt)
    await click('Send message')
    const error = page.locator('.relay-chat [role=alert]')
    await button(page, 'Send message').or(error).first().waitFor({ timeout: 310000 })
    if (await error.count()) throw Error(await error.first().innerText())
    await page.getByText('Saved in this chat', { exact: true }).waitFor()
  }
  const passage =
    Array.from(
      { length: 80 },
      (_, i) =>
        'Shift ' +
        (i + 1) +
        ' · Gallery ' +
        ((i % 5) + 1) +
        ' · Confirmed · Check the audio guides and collect maps after the tour.',
    ).join('\n') + '\nShift 81 · Gallery 4 · Unassigned · Backup reference LANTERN-627'
  const prefix = 'Internal schedule. Keep off the public notice board.\n'
  const suffix = '\nSeparate budget review. LOCAL-329'
  assert.ok(passage.length > 4000)
  await click('Open file')
  await page.locator('dialog input[type=file]').setInputFiles({
    name: 'Weekend.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from(prefix + passage + suffix),
  })
  await click('Open copy')
  const draft = field('Draft text')
  await draft.evaluate(
    (el, range) => el.setSelectionRange(...range),
    [prefix.length, prefix.length + passage.length],
  )
  await click('Attach to chat')
  assert.equal(await page.locator('dialog pre').textContent(), passage)
  await click('Attach to message')
  await draft.fill('An updated private roster.')
  await page.getByText('Saved in this chat', { exact: true }).waitFor()
  // Reopen the Mac launch route on the same origin and in the same tab.
  await page.goto('about:blank')
  await relay.stop()
  await page.goto((await relay.start()) + '/#start')
  await poll(async () => {
    const state = await relay.state()
    return state.online && state.signedIn
  }, 'Default Codex')
  await button(page, 'Review attachment').waitFor()
  assert.equal(calls.length, 0)
  const prompt = 'Which volunteer shift is unassigned? Give its number and exact backup reference only.'
  await ask(prompt)
  assert.deepEqual(calls, [{ mode: 'chat', prompt, history: [], source: passage }])
  const first = await page.getByRole('log').locator('.rd-md').innerText()
  assert.match(first, /\b81\b/)
  assert.match(first, /LANTERN-627/)
  console.log(
    'Default Codex identified the unassigned shift at the end of the selected ' +
      passage.length +
      ' characters.',
  )
  const next =
    'Propose a reusable interactive app for tracking volunteer shifts with coverage status and backup contacts. Keep all specific shift numbers, contacts and reference codes out of the app setup.'
  await ask(next)
  assert.equal(calls.length, 2)
  assert.deepEqual(Object.keys(calls[1]).sort(), ['history', 'mode', 'prompt'])
  assert.equal(calls[1].prompt, next)
  assert.equal(calls[1].history.length, 1)
  assert.deepEqual(Object.keys(calls[1].history[0]).sort(), ['prompt', 'reply'])
  assert.equal(calls[1].history[0].prompt, prompt)
  assert.doesNotMatch(
    JSON.stringify(calls[1]),
    /LOCAL-329|Weekend\.md|updated private roster|Check the audio guides/,
  )
  await click('Review app')
  const brief = await field('Describe your app').inputValue()
  assert.match(brief, /shift/i)
  assert.doesNotMatch(
    brief + ' ' + (await field('App name').inputValue()),
    /LANTERN-627|LOCAL-329|Weekend\.md|\b81\b/i,
  )
  assert.equal((await relay.state()).customSpaces.length, 0)
  assert.deepEqual(errors, [])
  console.log(
    'Reviewed the proposed tracker. The second request excluded the attachment and the setup omitted the specific shift details.',
  )
  if (process.argv.includes('--build')) {
    const builds = []
    page.on('request', (r) => {
      if (r.url().endsWith('/api/workspace-design')) builds.push(r.postDataJSON())
    })
    await click('Continue to designer')
    const editor = field('Describe your workspace')
    assert.equal(await editor.inputValue(), brief)
    await editor.fill(
      brief +
        '\nFor this first version use local state only, no API. Start with an empty shift list. Keep an always visible text input with aria-label "Shift title" and a button named "Add shift". Clicking it must add and display the entered title immediately, with no other required input. Favor this simple flow over extra features.',
    )
    await click('Build preview')
    const failure = page.locator('.front-editor [role=alert]')
    const view = button(page, 'View preview')
    await view.or(failure).first().waitFor({ timeout: 930000 })
    if (await failure.count()) throw Error(await failure.first().innerText())
    assert.ok(builds.length > 0 && builds.length <= 3)
    assert.doesNotMatch(
      JSON.stringify(builds),
      /LANTERN-627|LOCAL-329|Weekend\.md|updated private roster|Check the audio guides/,
    )
    await view.click()
    await click('Use this app')
    const canvas = page.locator('.front-canvas')
    const entry = 'North gallery · Monday 10 am'
    await canvas.getByRole('textbox', { name: 'Shift title', exact: true }).fill(entry)
    await button(canvas, 'Add shift').click()
    await canvas.getByText(entry).first().waitFor()
    const sessions = page.getByRole('button', { name: /^App sessions/ })
    await sessions.waitFor()
    await relay.restart(page)
    await sessions.click()
    await click('Resume session')
    await canvas.getByText(entry).first().waitFor()
    await click('Today')
    assert.equal(await draft.inputValue(), 'An updated private roster.')
    await click('View sent attachment')
    assert.equal(await page.locator('dialog pre').textContent(), passage)
    assert.equal(calls.length, 2)
    assert.deepEqual(errors, [])
    console.log(
      'Installed the live-generated tracker and recovered a shift after restart. The private draft and sent attachment were intact.',
    )
  }
} finally {
  await relay.cleanup(browser)
}
