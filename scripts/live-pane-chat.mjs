import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { button, poll } from '../test/helpers/loopback-host.mjs'
import { relayServer } from '../test/helpers/relay-server.mjs'

async function trial(interrupt) {
  const relay = relayServer('live-pane-chat', { built: true })
  relay.env.CODEX_BIN = process.env.CODEX_BIN || 'codex'
  relay.env.CODEX_HOME = process.env.CODEX_HOME || join(homedir(), '.codex')
  const prompt =
    'Cedar has 83 orders. 26 shipped on Monday and 14 on Tuesday. Write a one-sentence status update naming the project and how many orders remain, in digits.'
  const draft = '  Unsent follow-up from the second window.\nAsk about Friday.  '
  const calls = []
  const errors = []
  let browser
  const message = (root) => root.getByRole('textbox', { name: 'Message', exact: true })
  const history = (root) => root.getByRole('list', { name: 'Chat messages' })
  const pane = (page) => page.getByRole('region', { name: 'Pane 2', exact: true })
  async function open(url) {
    browser = await chromium.launchPersistentContext(join(relay.home, 'browser'), {
      viewport: { width: 1120, height: 700 },
    })
    browser.on('weberror', (error) => errors.push(error.error().message))
    browser.on('request', (request) => {
      if (request.url() === url + '/api/desks/routine-assist') calls.push(request.postDataJSON())
    })
    const page = browser.pages()[0] ?? (await browser.newPage())
    await page.goto(url + '/#personal')
    return page
  }
  async function verify(root, reply) {
    await history(root)
      .getByText(reply ?? 'No reply received', { exact: true })
      .waitFor({ timeout: 10000 })
    assert.deepEqual(
      await history(root).locator('li p').allTextContents(),
      reply ? [prompt, reply] : [prompt],
    )
    assert.equal(await message(root).inputValue(), draft)
    assert.ok(await button(root, 'Send').isEnabled())
  }

  try {
    const url = await relay.start()
    await poll(async () => {
      const state = await relay.state()
      return state.online && state.signedIn && !state.accountChanged
    }, 'Default Codex sign-in')
    const page = await open(url)
    await button(page, 'Open panes').click()
    await button(page.getByRole('region', { name: 'Pane 1', exact: true }), 'Split right').click()
    const opened = browser.waitForEvent('page')
    await button(pane(page), 'Pop out Chat').click()
    const detached = await opened
    await message(pane(page)).fill(prompt)
    await message(detached).waitFor()
    await poll(async () => (await message(detached).inputValue()) === prompt, 'prompt in both windows')
    const sender = interrupt ? detached : pane(page)
    const observer = interrupt ? pane(page) : detached
    await button(sender, 'Send').press('Enter')
    assert.ok(await message(sender).evaluate((el) => document.activeElement === el))
    await observer
      .getByText('Waiting for Codex in another window…', { exact: true })
      .waitFor({ timeout: 10000 })
    assert.ok(await button(observer, 'Send').isDisabled())
    await poll(() => calls.length === 1, 'one host request')
    await message(detached).fill(draft)
    let reply
    if (interrupt) {
      const closed = detached.waitForEvent('close')
      await button(detached, 'Close window').click()
      await closed
    } else {
      await button(page, 'Return to workspace').click()
      const answer = history(detached).locator('li p').nth(1)
      await answer.waitFor({ timeout: 120000 })
      reply = await answer.textContent()
      assert.match(reply, /cedar/i)
      assert.match(reply, /\b43\b/)
      await verify(detached, reply)
      await button(page, 'Open panes').click()
    }
    await verify(pane(page), reply)
    await page.locator('.pane-saving').waitFor({ state: 'hidden' })
    await browser.close()
    await relay.stop()
    assert.equal(await relay.start(), url)
    await verify(pane(await open(url)), reply)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].prompt, prompt)
    assert.deepEqual(calls[0].history, [])
    assert.ok(!calls[0].source && !calls[0].account)
    assert.deepEqual(errors, [])
  } finally {
    await relay.cleanup(browser)
  }
}

if (process.argv[2] === '--live') {
  const interrupt = process.argv.includes('--interrupt')
  await trial(interrupt)
  console.log(
    interrupt
      ? 'Closing the sending window preserved the unanswered prompt and new draft without replay on restart.'
      : 'One Default Codex answer and the unsent follow-up survived leaving panes and restarting Relay.',
  )
} else {
  console.log(
    'Build Relay and pass --live to send one synthetic order summary request to Default Codex. Add --interrupt to close the sending window during the request.',
  )
}
