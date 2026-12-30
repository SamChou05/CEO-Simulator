import assert from 'node:assert/strict'
import { once } from 'node:events'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { isolated } from './helpers/codex-loopback.mjs'
import { button, poll } from './helpers/loopback-host.mjs'
import { relayServer } from './helpers/relay-server.mjs'

async function heldChat(t, reply) {
  // Hold the scripted provider response. The production browser, Relay host
  // and isolated CLI all keep their normal transport and cancellation paths.
  const gate = Promise.withResolvers()
  const { root, requests, c } = await isolated(t, async () => {
    await gate.promise
    return JSON.stringify({ kind: 'answer', text: reply, name: '', instructions: '', fields: [] })
  })
  const stopped = once(c.proc, 'exit')
  c.close()
  await stopped
  const relay = relayServer('pane-chat', { built: true })
  Object.assign(relay.env, { CODEX_BIN: 'codex', CODEX_HOME: root })
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'OPENAI_BASE_URL'])
    relay.env[key] = process.env[key]
  return { relay, gate, requests }
}

test(
  'a pane chat keeps one pending reply and its follow-up through moves, project switches and restart',
  { timeout: 60000 },
  async (t) => {
    const prompt = 'When should we review the Cedar proposal?'
    const reply = 'Review Cedar on Thursday morning.'
    const draft = '  Keep this follow-up local.\nCheck with Priya first.  '
    const separate = 'Juniper is a different project. Do not share.'
    const { relay, gate, requests } = await heldChat(t, reply)
    let browser, page
    const calls = []
    const errors = []
    const pane = (n) => page.getByRole('region', { name: 'Pane ' + n, exact: true })
    const message = (owner) => owner.getByRole('textbox', { name: 'Message', exact: true })
    const transcript = (owner) => owner.getByRole('list', { name: 'Chat messages' })
    const project = (name) => button(page.getByRole('navigation', { name: 'Projects' }), name).click()
    const saved = () => page.locator('.pane-saving').waitFor({ state: 'hidden' })
    async function launch(url) {
      browser = await chromium.launchPersistentContext(join(relay.home, 'profile'), {
        viewport: { width: 1280, height: 800 },
      })
      browser.setDefaultTimeout(6000)
      browser.on('weberror', (e) => errors.push(e.error().message))
      browser.on('request', (req) => {
        if (req.url() === url + '/api/desks/routine-assist') calls.push(req.postDataJSON())
      })
      page = browser.pages()[0] ?? (await browser.newPage())
      await page.goto(url + '/#personal')
    }
    async function checkOther() {
      await poll(async () => (await message(pane(1)).inputValue()) === separate, 'Juniper draft')
      assert.equal(await transcript(pane(1)).getByRole('listitem').count(), 0)
      assert.ok(await button(pane(1), 'Send').isEnabled())
    }
    async function checkAnswer(owner) {
      await transcript(owner).getByText(reply, { exact: true }).waitFor()
      assert.deepEqual(await transcript(owner).locator('li p').allTextContents(), [prompt, reply])
      assert.equal(await message(owner).inputValue(), draft)
    }
    async function checkDetached(win) {
      await win.getByText('Waiting for Codex in another window…', { exact: true }).waitFor()
      assert.ok(await button(win, 'Send').isDisabled())
      assert.equal(await button(win, 'Cancel request').count(), 0)
    }
    try {
      const url = await relay.start()
      await poll(async () => {
        const state = await relay.state()
        return state.online && state.signedIn
      }, 'loopback CLI')
      await launch(url)
      await button(page, 'Open panes').click()
      await button(pane(1), 'Split right').click()
      await message(pane(2)).waitFor()
      await button(page, 'New project').click()
      await page.getByLabel('Project name').fill('Juniper')
      await button(page, 'Create project').click()
      await message(pane(1)).fill(separate)
      await saved()
      await project('Main')
      const chat = (n) => pane(n).getByRole('tab', { name: 'Chat', exact: true })
      const id = await chat(2).getAttribute('id')
      assert.ok(id)
      await message(pane(2)).fill(prompt)
      await button(pane(2), 'Send').click()
      await poll(() => requests.length, 'held pane chat request')
      await saved()

      // The detached tab must not offer a retry of the pending message.
      const opened = browser.waitForEvent('page')
      await button(pane(2), 'Pop out Chat').click()
      const detached = await opened
      await transcript(detached).getByText(prompt, { exact: true }).waitFor()
      await checkDetached(detached)
      await message(pane(2)).fill(draft)
      await saved()
      await button(pane(2), 'Tab actions').click()
      await pane(2)
        .getByRole('button', { name: /Move to pane 1/ })
        .click()
      assert.equal(await chat(1).getAttribute('id'), id)
      await project('Juniper')
      await checkOther()
      await project('Main')
      await button(pane(1), 'Cancel request').waitFor()
      await button(page, 'Return to workspace').click()
      await button(page, 'Open panes').click()
      await transcript(pane(1)).getByText(prompt, { exact: true }).waitFor()
      assert.equal(await message(pane(1)).inputValue(), draft)
      await button(pane(1), 'Cancel request').waitFor()
      await checkDetached(detached)
      assert.equal(calls.length, 1)
      // Deliver the answer while an unrelated chat is active in the owner window.
      await project('Juniper')
      await checkOther()
      gate.resolve()
      await checkAnswer(detached)
      await checkOther()
      await project('Main')
      await checkAnswer(pane(1))
      await saved()
      await browser.close()
      await relay.stop()
      assert.equal(await relay.start(), url)
      await launch(url)
      await checkAnswer(pane(1))
      assert.equal(await chat(1).getAttribute('id'), id)
      await project('Juniper')
      await checkOther()
      await project('Main')
      await checkAnswer(pane(1))
      assert.equal(calls.length, 1)
      assert.equal(requests.length, 1)
      assert.equal(calls[0].prompt, prompt)
      assert.deepEqual(calls[0].history, [])
      assert.deepEqual(JSON.parse(requests[0].input.findLast((row) => row.role === 'user').content[0].text), {
        prompt,
        history: [],
      })
      assert.deepEqual(errors, [])
    } finally {
      gate.resolve()
      await relay.cleanup(browser)
    }
  },
)

test(
  'closing a sending popout refreshes its last saved edit before Send unlocks',
  { timeout: 30000 },
  async (t) => {
    const prompt = 'Check the opening time.'
    const followUp = '  Use the late schedule.\nConfirm with Samira first.  '
    const { relay, requests, gate } = await heldChat(t, 'An interrupted response.')
    const browser = await chromium.launch()
    try {
      const url = await relay.start()
      await poll(async () => (await relay.state()).signedIn, 'loopback CLI')
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
      page.context().setDefaultTimeout(7000)
      const calls = []
      page.context().on('request', (req) => {
        if (req.url() === url + '/api/desks/routine-assist') calls.push(req.postDataJSON())
      })
      await page.goto(url + '/#personal')
      await button(page, 'Open panes').click()
      await button(page, 'Split right').click()
      const pane = page.getByRole('region', { name: 'Pane 2' })
      const opened = page.context().waitForEvent('page')
      await button(pane, 'Pop out Chat').click()
      const popup = await opened
      const editor = popup.getByRole('textbox', { name: 'Message', exact: true })
      const survivor = pane.getByRole('textbox', { name: 'Message', exact: true })
      await editor.fill(prompt)
      await button(popup, 'Send').click()
      await poll(() => requests.length === 1, 'held request from the popout')
      await pane.getByText('Waiting for Codex in another window…').waitFor()
      await poll(async () => (await survivor.inputValue()) === prompt, 'submitted prompt')
      assert.ok(await button(pane, 'Send').isDisabled())

      // Stop precisely after IndexedDB commits, before the last notification
      // reaches the other window. No synthetic lock or API response.
      await popup.evaluate(() => {
        const post = BroadcastChannel.prototype.postMessage
        BroadcastChannel.prototype.postMessage = function (value) {
          if (this.name === 'relay:pane-content:v1') {
            window.close()
            return
          }
          return post.call(this, value)
        }
      })
      const closed = popup.waitForEvent('close')
      await editor.fill(followUp)
      await closed
      await pane.getByText('No reply received').waitFor()
      assert.ok(await button(pane, 'Send').isEnabled())
      assert.equal(await survivor.inputValue(), followUp)
      assert.deepEqual(
        await pane.getByRole('list', { name: 'Chat messages' }).locator('li p').allTextContents(),
        [prompt],
      )
      assert.equal(calls.length, 1)
      assert.equal(requests.length, 1)
    } finally {
      gate.resolve()
      await relay.cleanup(browser)
    }
  },
)

// Keep both requests inside the browser. Only the second receives a reply.
test('typing immediately after keyboard Send survives a move and an interrupted pane chat', async (t) => {
  const relay = relayServer('pane-chat-typing', { built: true })
  const prompt = 'Schedule a review for Cedar?'
  const followUp = 'Check the inventory first.'
  const rest = ' Include the late delivery.'
  const other = 'Private hotel notes'
  const reply = 'Include the late delivery in the inventory.'
  const calls = []
  const interrupt = Promise.withResolvers()
  const finish = Promise.withResolvers()
  let context, page
  t.after(async () => {
    interrupt.resolve()
    finish.resolve()
    await relay.cleanup(context)
  })
  const pane = (n) => page.getByRole('region', { name: 'Pane ' + n, exact: true })
  const message = (n) => pane(n).getByRole('textbox', { name: 'Message', exact: true })
  const transcript = (n) => pane(n).getByRole('list', { name: 'Chat messages' })
  const focused = (field) => field.evaluate((el) => el === document.activeElement)
  async function launch(url) {
    context = await chromium.launchPersistentContext(join(relay.home, 'profile'), {
      viewport: { width: 1160, height: 720 },
    })
    context.setDefaultTimeout(6500)
    await context.route('**/*', async (route) => {
      const request = route.request()
      const target = new URL(request.url())
      if (target.origin !== url) return route.abort()
      if (target.pathname !== '/api/desks/routine-assist') return route.continue()
      calls.push(request.postDataJSON())
      if (calls.length === 1) return interrupt.promise
      await finish.promise
      return route.fulfill({ json: { result: { text: reply } } })
    })
    page = context.pages()[0] ?? (await context.newPage())
    await page.goto(url + '/#personal')
  }
  const url = await relay.start()
  await launch(url)
  await button(page, 'Open panes').click()
  await button(pane(1), 'Split right').click()
  await message(2).fill(prompt)
  await page.keyboard.press('Tab')
  assert.ok(await focused(button(pane(2), 'Send')))
  await page.keyboard.press('Enter')
  await page.keyboard.type(followUp)
  await poll(() => calls.length === 1, 'the submitted prompt')
  assert.equal(await message(2).inputValue(), followUp)
  assert.ok(await focused(message(2)))
  await button(pane(2), 'Tab actions').click()
  await pane(2)
    .getByRole('button', { name: /Move to pane 1/ })
    .click()
  await button(pane(1), 'Cancel request').waitFor()
  await button(pane(1), 'Tab actions').press('Tab')
  assert.ok(await focused(message(1)))
  await page.keyboard.press('End')
  await page.keyboard.type(rest)
  await page.locator('.pane-saving').waitFor({ state: 'hidden' })
  await context.close()
  interrupt.resolve()
  await relay.stop()
  assert.equal(await relay.start(), url)
  await launch(url)
  await transcript(1).getByText('No reply received').waitFor()
  assert.deepEqual(await transcript(1).locator('li p').allTextContents(), [prompt])
  assert.equal(await message(1).inputValue(), followUp + rest)
  assert.deepEqual(calls, [{ mode: 'chat', prompt, history: [] }])

  await button(pane(1), 'Send').click()
  await poll(() => calls.length === 2, 'the deliberate follow-up')
  await button(pane(1), 'Split right').click()
  await message(2).fill(other)
  finish.resolve()
  await transcript(1).getByText(reply).waitFor()
  assert.ok(await focused(message(2)))
  assert.equal(await message(2).inputValue(), other)
  assert.deepEqual(calls.slice(1), [{ mode: 'chat', prompt: followUp + rest, history: [] }])
})

test('canceling during the initial chat check keeps the prompt and the next draft through reload', async (t) => {
  const relay = relayServer('pane-chat-early-cancel', { built: true })
  const browser = await chromium.launch()
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  const page = await browser.newPage({ viewport: { width: 840, height: 560 } })
  page.setDefaultTimeout(6000)
  const calls = []
  await page.route('**/*', (route) => {
    const target = new URL(route.request().url())
    if (target.origin !== url) return route.abort()
    if (target.pathname !== '/api/desks/routine-assist') return route.continue()
    calls.push(route.request().postDataJSON())
    return route.fulfill({ json: { result: { text: 'Review on Thursday.' } } })
  })
  await page.goto(url + '/#personal')
  await button(page, 'Open panes').click()
  await button(page, 'Split right').click()
  const pane = page.getByRole('region', { name: 'Pane 2', exact: true })
  const message = pane.getByRole('textbox', { name: 'Message', exact: true })
  const transcript = pane.getByRole('list', { name: 'Chat messages' })
  const prompt = 'Review Cedar before we book?\n  Check dates first.  '
  const draft = 'Wait for Jo to confirm.'
  await message.fill(prompt)
  await page.locator('.pane-saving').waitFor({ state: 'hidden' })
  // Pause only the first IndexedDB open for Send. Subsequent typing still
  // commits to the real store before that initial check can finish.
  async function startAndType(text) {
    await page.evaluate(() => {
      const open = indexedDB.open
      indexedDB.open = function (...args) {
        const request = open.apply(this, args)
        if (args[0] === 'relay-panes') {
          indexedDB.open = open
          request.addEventListener(
            'success',
            (event) => {
              event.stopImmediatePropagation()
              window.resumeCheck = () => request.onsuccess(event)
            },
            { once: true },
          )
        }
        return request
      }
    })
    await button(pane, 'Send').press('Enter')
    await page.waitForFunction(() => !!window.resumeCheck)
    await page.keyboard.type(text)
    await page.locator('.pane-saving').waitFor({ state: 'hidden' })
  }
  await startAndType(draft)
  await button(pane, 'Cancel request').press('Enter')
  await page.evaluate(() => window.resumeCheck())
  await pane.getByText(/Request canceled/).waitFor()
  await page.reload()
  await message.waitFor()
  assert.equal(await message.inputValue(), draft)
  assert.deepEqual(await transcript.locator('li p').allTextContents(), [prompt])
  assert.equal(await transcript.getByText('No reply received').count(), 1)
  assert.deepEqual(calls, [])
  // Repeat the same timing without canceling. Send only the selected draft,
  // once, and keep the next edit out of the request.
  const next = '  Local note for Priya.'
  await startAndType(next)
  await page.evaluate(() => window.resumeCheck())
  await transcript.getByText('Review on Thursday.').waitFor()
  assert.equal(await message.inputValue(), next)
  assert.deepEqual(calls, [{ mode: 'chat', prompt: draft, history: [] }])
  assert.deepEqual(await transcript.locator('li p').allTextContents(), [prompt, draft, 'Review on Thursday.'])
})
