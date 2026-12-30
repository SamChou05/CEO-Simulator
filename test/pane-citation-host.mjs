import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { button } from './helpers/loopback-host.mjs'
import { relayServer } from './helpers/relay-server.mjs'

const quote = 'Delivery Friday'
const excluded = 'EXCLUDED old draft. Delivery Friday is no longer possible.'
const draft = 'HIDDEN unsent notes. Delivery Friday needs a call.'
const current = 'Final plan. Delivery Friday for all teams.'
const provisional = 'Tentative plan. Delivery Friday needs approval.'

// Render the entire transcript via the production chat composer. Only the
// assistant responses are scripted, including the deliberately failed turn.
async function reviewChat(t, prior, shared) {
  const relay = relayServer('pane-citations', { built: true })
  let browser
  t.after(() => relay.cleanup(browser))
  const origin = await relay.start()
  browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  page.setDefaultTimeout(6000)
  const turns = [...prior, ...shared]
  const replies = new Map(turns)
  const requests = []
  await page.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname === '/api/desks/routine-assist') {
      const text = replies.get(request.postDataJSON().prompt)
      if (!text) return route.fulfill({ status: 503, json: { error: 'Simulated failure.' } })
      return route.fulfill({
        json: { result: { text, kind: 'answer', name: '', instructions: '', fields: [] } },
      })
    }
    if (url.pathname !== '/api/desks/pane-assist') return route.continue()
    const body = request.postDataJSON()
    requests.push(body)
    const { tab, revision } = body.panes[0]
    return route.fulfill({
      json: {
        result: {
          answer: 'Delivery is on Friday.',
          citations: [{ tab, revision, quote }],
          edits: [],
          commands: [],
        },
      },
    })
  })
  await page.goto(origin + '/#personal')
  await button(page, 'Open panes').click()
  const pane = page.getByRole('region', { name: 'Pane 1', exact: true })
  await button(pane, 'Open tab').click()
  await button(pane, 'Chat').click()
  const compose = pane.getByRole('textbox', { name: 'Message', exact: true })
  const transcript = pane.getByRole('list', { name: 'Chat messages' })
  for (const [prompt, reply] of turns) {
    await compose.fill(prompt)
    await button(pane, 'Send').click()
    await transcript.getByText(reply ?? 'No reply received', { exact: true }).waitFor()
    await button(pane, 'Send').waitFor()
  }
  await compose.fill(draft)
  await page.locator('.pane-saving').waitFor({ state: 'hidden' })
  await button(page, 'Ask across panes').click()
  const review = page.getByRole('dialog', { name: 'Ask across panes' })
  await review.getByRole('textbox').fill('Confirm the current delivery date.')
  await review.getByRole('checkbox', { name: 'Include Pane 1 · Chat' }).check()
  await review.getByText('Preview data for Codex').click()
  const preview = JSON.parse(await review.locator('details pre').textContent())
  await button(review, 'Ask Relay').click()
  const citations = review.getByRole('region', { name: 'Citations' })
  await citations.waitFor()
  assert.deepEqual(requests, [preview])
  assert.equal(requests[0].panes.length, 1)
  assert.deepEqual(
    requests[0].panes[0].messages,
    shared.flatMap(([prompt, reply]) => [
      { role: 'user', text: prompt },
      { role: 'assistant', text: reply },
    ]),
  )
  assert.doesNotMatch(JSON.stringify(requests), /EXCLUDED|HIDDEN/)
  assert.doesNotMatch(await citations.innerText(), /EXCLUDED|HIDDEN/)

  const choices = citations.getByRole('button')
  async function follow(choice, row, text) {
    await page.evaluate(() => window.getSelection().removeAllRanges())
    await choice.click()
    await button(page, 'Resume review').waitFor()
    await page.waitForFunction((quote) => window.getSelection().toString() === quote, quote)
    const selected = await transcript.evaluate((list) => {
      const paragraph = window.getSelection().anchorNode.parentElement.closest('p')
      return { row: [...list.querySelectorAll('li p')].indexOf(paragraph) + 1, text: paragraph.textContent }
    })
    assert.deepEqual(selected, { row, text })
    assert.equal(await compose.inputValue(), draft)
    assert.equal(requests.length, 1)
  }
  return { choices, follow, resume: () => button(page, 'Resume review').click() }
}

test('pane citation skips the identical quote before the ten shared exchanges', async (t) => {
  const shared = Array.from({ length: 9 }, (_, i) => ['Status ' + i, 'Update ' + i])
  shared.push(['Current delivery date?', current])
  const { choices, follow } = await reviewChat(t, [['Old delivery date?', excluded]], shared)
  assert.equal(await choices.count(), 1)
  await follow(choices, 22, current)
})

test('pane citation skips an unanswered prompt with the same quote', async (t) => {
  const { choices, follow } = await reviewChat(t, [[excluded, null]], [['Current delivery date?', current]])
  assert.equal(await choices.count(), 1)
  await follow(choices, 3, current)
})

test('one pane citation offers both eligible passages with context and selects each exact message', async (t) => {
  const { choices, follow, resume } = await reviewChat(
    t,
    [],
    [
      ['Initial delivery date?', provisional],
      ['Current delivery date?', current],
    ],
  )
  assert.equal(await choices.count(), 2)
  await follow(choices.filter({ hasText: 'Final plan' }), 4, current)
  await resume()
  await follow(choices.filter({ hasText: 'Tentative plan' }), 2, provisional)
})
