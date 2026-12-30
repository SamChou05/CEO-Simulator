import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { button, poll } from './loopback-host.mjs'
import { relayServer } from './relay-server.mjs'

const privateText = 'For the Alder account, make the status updates numbered.'
const general = 'Use three numbered points for status updates. Put blockers before progress.'
const question = 'Write a short status update for these two teams. Cite both documents.'
const notes = ['Venue team printed 80 labels.', 'Delivery team is blocked until the gate opens.']
const forbidden = /Alder|EXCLUDED|account, make|private-source/
export async function memoryWalkthrough({ live = false } = {}) {
  const relay = relayServer('memory-walkthrough', { built: true })
  if (live) {
    relay.env.CODEX_BIN = process.env.CODEX_BIN || 'codex'
    relay.env.CODEX_HOME = process.env.CODEX_HOME || join(homedir(), '.codex')
  }
  let browser
  const requests = []
  try {
    const url = await relay.start()
    if (live)
      await poll(async () => {
        const state = await relay.state()
        return state.online && state.signedIn
      }, 'Default Codex')
    async function launch() {
      browser = await chromium.launchPersistentContext(join(relay.home, 'profile'), {
        viewport: { width: 1024, height: 640 },
      })
      browser.setDefaultTimeout(6300)
      const page = browser.pages()[0]
      await page.route('**/api/desks/pane-assist', async (route) => {
        const body = route.request().postDataJSON()
        requests.push(body)
        if (
          forbidden.test(JSON.stringify(body)) ||
          body.prompt !== question ||
          body.account ||
          requests.length > 2 ||
          JSON.stringify(body.panes.map((p) => p.text)) !== JSON.stringify(notes) ||
          (requests.length === 1
            ? !!body.memory
            : body.memory?.space !== 'operations' ||
              body.memory.items.length !== 1 ||
              body.memory.items[0].text !== general)
        )
          return route.abort()
        if (live) return route.continue()
        return route.fulfill({
          json: {
            result: {
              answer: 'Delivery is blocked. Venue printed labels.',
              citations: body.panes.map(({ tab, revision, text }) => ({ tab, revision, quote: text })),
              commands: [],
              edits: [],
            },
          },
        })
      })
      await page.goto(url + '/#personal')
      return page
    }
    let page = await launch()
    const click = (name, root = page) => button(root, name).click()
    const memory = () => page.getByRole('dialog', { name: 'Memory', exact: true })
    async function settings(space) {
      await click('Switch workspace · ' + space)
      await click('Memory', page.locator('.pane-space'))
      await memory().getByRole('checkbox', { name: 'Use memory here' }).waitFor()
    }
    async function enable(label) {
      const box = memory().getByRole('checkbox', { name: label })
      assert.ok(!(await box.isChecked()))
      await box.click()
      await poll(async () => (await box.isChecked()) && (await box.isEnabled()), label)
    }
    async function close(space) {
      await click('Close memory', memory())
      const menu = button(page, 'Switch workspace · ' + space)
      if ((await menu.getAttribute('aria-expanded')) === 'true') await menu.click()
    }
    async function navigate(from, to) {
      await click('Switch workspace · ' + from)
      await click(to, page.locator('.pane-space'))
      await button(page, 'Switch workspace · ' + to).waitFor()
    }
    await click('Open panes')
    await settings('Today')
    await enable('Learn from this workspace')
    await click('Add preference', memory())
    await memory().getByLabel('Preference or correction').fill(privateText)
    await click('Save preference', memory())
    await click('Share', memory())
    await memory().getByLabel('General wording').fill(general)
    await click('Preview sharing', memory())
    assert.doesNotMatch(await memory().innerText(), forbidden)
    await click('Confirm sharing', memory())
    await button(memory(), 'Revoke').waitFor()
    await close('Today')
    await browser.close()
    await relay.stop()
    assert.equal(await relay.start(), url)
    page = await launch()
    await navigate('Today', 'Operations')
    await settings('Operations')
    await enable('Use memory here')
    assert.doesNotMatch(await memory().innerText(), forbidden)
    await close('Operations')
    const pane = (n) => page.getByRole('region', { name: 'Pane ' + n, exact: true })
    const edit = (n) => pane(n).getByLabel('Document text')
    for (const [i, note] of notes.entries()) {
      await click(i === 0 ? 'Split right' : 'Split below', pane(i + 1))
      await click('Open tab', pane(i + 2))
      await click('Document', pane(i + 2))
      await edit(i + 2).fill(note)
      await page.locator('.pane-saving').waitFor({ state: 'hidden' })
    }
    await click('Open tab', pane(1))
    await click('Chat', pane(1))
    const message = pane(1).getByLabel('Message', { exact: true })
    await message.fill(question)
    const review = page.getByRole('dialog', { name: 'Ask across panes' })
    const choose = async (use) => {
      await click('Use panes', pane(1))
      assert.equal(await review.getByRole('textbox').inputValue(), question)
      for (const n of [2, 3])
        await review.getByRole('checkbox', { name: 'Include Pane ' + n + ' · Document' }).check()
      if (use) {
        await click('Use memory', review)
        const picker = page.getByRole('dialog', { name: 'Use memory' })
        await picker.getByText(general, { exact: true }).waitFor()
        assert.doesNotMatch(await picker.innerText(), forbidden)
        await picker.getByRole('checkbox', { name: 'Include preference 1' }).check()
        await click('Done', picker)
      }
      await review.getByText('Preview data for Codex').click()
      const preview = JSON.parse(await review.locator('details pre').textContent())
      assert.deepEqual(preview.memory, use ? [general] : undefined)
      assert.doesNotMatch(JSON.stringify(preview), forbidden)
      await click('Ask Relay', review)
      const answer = review.locator('.pr-answer')
      await answer
        .or(review.getByRole('alert'))
        .first()
        .waitFor({ timeout: live ? 310000 : 7000 })
      if (!(await answer.count())) throw Error(await review.innerText())
      const text = await answer.innerText()
      assert.doesNotMatch(text, forbidden)
      for (const n of [2, 3])
        assert.ok(
          await review
            .locator('.pr-citations button')
            .filter({ hasText: 'Pane ' + n })
            .count(),
        )
      await click('Close pane review', review)
      await review.waitFor({ state: 'hidden' })
      assert.equal(await message.inputValue(), question)
      return text
    }
    const baseline = await choose(false)
    const response = await choose(true)
    assert.equal(requests.length, 2)
    await navigate('Operations', 'Today')
    await settings('Today')
    await click('Revoke', memory())
    await click('Confirm revoke', memory())
    await button(memory(), 'Share').waitFor()
    await close('Today')
    await navigate('Today', 'Operations')
    await click('Use memory', pane(1))
    const picker = page.getByRole('dialog', { name: 'Use memory' })
    await picker.getByText(/No matching|No matches|No relevant/i).waitFor()
    assert.ok(!(await picker.innerText()).includes(general))
    assert.equal(requests.length, 2)
    return { baseline, response }
  } finally {
    await relay.cleanup(browser)
  }
}
