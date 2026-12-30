import assert from 'node:assert/strict'
import { once } from 'node:events'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { isolated } from './helpers/codex-loopback.mjs'
import { button, poll } from './helpers/loopback-host.mjs'
import { relayServer } from './helpers/relay-server.mjs'

test(
  'a pane chat keeps one pending reply and its follow-up through moves, project switches and restart',
  { timeout: 60000 },
  async (t) => {
    const prompt = 'When should we review the Cedar proposal?'
    const reply = 'Review Cedar on Thursday morning.'
    const draft = '  Keep this follow-up local.\nCheck with Priya first.  '
    const separate = 'Juniper is a different project. Do not share.'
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
