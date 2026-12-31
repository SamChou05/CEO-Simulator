import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { chromium } from 'playwright'
import { isolated } from './helpers/codex-loopback.mjs'
import { button, poll } from './helpers/loopback-host.mjs'
import { relayServer } from './helpers/relay-server.mjs'

const originals = ['Juniper launch needs 42 badges.', 'Maple workshop needs 17 kits.']
const privateDetails = /Juniper|Maple|badges|kits|procurement/i
const general = 'Compare the results. Review changes before saving the draft.'
const question = 'Compare the results and review the draft for next week.'
const payload = (request) => JSON.parse(request.input.findLast((row) => row.role === 'user').content[0].text)

// The only scripted part is the Responses endpoint behind an isolated CLI.
// Use the production approval, save, consolidation, recall and handoff paths.
test('two approved pane edits produce a shareable procedure without carrying private client data', async (t) => {
  const { root, requests, c } = await isolated(t, (request) => {
    const { panes, prompt } = payload(request)
    const [{ tab, revision, text }] = panes
    const after = text.replace(/\d+/, (count) => String(Number(count) + 3))
    return JSON.stringify({
      answer: prompt === question ? 'The draft is ready for review.' : 'Add three units to the order.',
      citations: [{ tab, revision, quote: text }],
      edits: prompt === question ? [] : [{ tab, revision, after }],
      commands: [],
    })
  })
  const stopped = once(c.proc, 'exit')
  c.close()
  await stopped
  const relay = relayServer('memory-procedure', { built: true })
  Object.assign(relay.env, { CODEX_BIN: 'codex', CODEX_HOME: root })
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'OPENAI_BASE_URL'])
    relay.env[key] = process.env[key]
  let browser
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  await poll(async () => (await relay.state()).signedIn, 'isolated Codex')
  browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1024, height: 640 } })
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const click = (name, root = page) => button(root, name).click()
  const dialog = (name) => page.getByRole('dialog', { name, exact: true })
  const memory = dialog('Memory')
  const review = dialog('Ask across panes')
  const picker = dialog('Use memory')
  const pane = (n) => page.getByRole('region', { name: 'Pane ' + n, exact: true })
  const field = (n) => pane(n).getByLabel('Document text')
  const memoryReply = (action) =>
    page.waitForResponse(
      (res) => res.url() === url + '/api/desks/memory' && res.request().postDataJSON().action === action,
    )
  async function settings(space, label) {
    await click('Switch workspace · ' + space)
    const loading = memoryReply('inspect')
    await click('Memory', page.locator('.pane-space'))
    const { result } = await (await loading).json()
    if (label) {
      const box = memory.getByRole('checkbox', { name: label })
      assert.equal(await box.isChecked(), false)
      await box.click()
      await poll(async () => (await box.isChecked()) && (await box.isEnabled()), label)
    }
    return result
  }
  async function close(space) {
    await click('Close memory', memory)
    const toggle = button(page, 'Switch workspace · ' + space)
    if ((await toggle.getAttribute('aria-expanded')) === 'true') await toggle.click()
  }
  async function switchTo(from, to) {
    await click('Switch workspace · ' + from)
    await click(to, page.locator('.pane-space'))
    await button(page, 'Switch workspace · ' + to).waitFor()
  }
  async function document(n, text) {
    await click('Open tab', pane(n))
    await click('Document', pane(n))
    await field(n).fill(text)
    await page.locator('.pane-saving').waitFor({ state: 'hidden' })
  }
  async function compose(n, prompt) {
    await click('Ask across panes')
    await review.getByRole('textbox').fill(prompt)
    await review.getByRole('checkbox', { name: 'Include Pane ' + n + ' · Document' }).check()
  }

  await page.goto(url + '/#personal')
  const traces = (change, endpoint = 'traces') =>
    page.evaluate(
      async ({ action, endpoint }) => {
        const r = await fetch('/api/desks/' + endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ space: 'today', ...action }),
        })
        return (await r.json()).result
      },
      { action: change, endpoint },
    )
  assert.equal((await traces({ action: 'settings', enabled: true, days: 7, expected: 0 })).enabled, true)
  assert.equal((await traces({ action: 'settings', enabled: true, expected: 0 }, 'workflows')).enabled, true)
  await click('Open panes')
  await settings('Today', 'Learn from this workspace')
  await close('Today')
  await click('Split right', pane(1))
  const sources = []
  for (const [index, text] of originals.entries()) {
    const n = index + 1
    await document(n, text)
    await compose(n, 'Add three to the procurement count for ' + text.split(' ')[0] + '.')
    await click('Ask Relay', review)
    await review.getByRole('checkbox', { name: 'Update Pane ' + n + ' · Document' }).check()
    assert.deepEqual(
      payload(requests[index]).panes.map((source) => source.text),
      [text],
    )
    assert.equal(await field(n).inputValue(), text)
    const pending = memoryReply('completed')
    await click('Apply selected', review)
    const response = await pending
    assert.deepEqual(await response.json(), { result: { recorded: true } })
    const completion = response.request().postDataJSON()
    assert.doesNotMatch(JSON.stringify(completion), privateDetails)
    assert.equal(completion.source.kind, 'pane')
    sources.push(completion.source)
    await review.waitFor({ state: 'hidden' })
    assert.equal(
      await field(n).inputValue(),
      text.replace(/\d+/, (count) => String(Number(count) + 3)),
    )
    if (index === 0) {
      const first = await settings('Today')
      assert.deepEqual(
        first.items.map((item) => item.kind),
        ['event'],
      )
      await close('Today')
    }
  }
  const observed = await traces({ action: 'inspect' })
  assert.equal(observed.runs.length, 2)
  for (const run of observed.runs) {
    assert.equal(run.provider, 'codex')
    assert.equal(run.status, 'succeeded')
    assert.deepEqual(
      run.events.map((e) => e.kind),
      ['request.sent', 'source.selected', 'result.received', 'change.proposed', 'change.applied'],
    )
  }
  assert.doesNotMatch(JSON.stringify(observed), privateDetails)
  const learning = await traces({ action: 'inspect' }, 'workflows')
  assert.equal(learning.examples.length, 2)
  assert.equal(learning.examples[0].project, learning.examples[1].project)
  assert.ok(learning.examples[0].project)
  assert.ok(
    learning.examples.every(
      (e) =>
        e.outcome === 'applied' &&
        e.request.includes('procurement') &&
        e.result === 'Add three units to the order.',
    ),
  )
  assert.equal(learning.groups.length, 0, 'duplicate outputs cannot prove a reusable skill')
  assert.doesNotMatch(JSON.stringify(learning), /needs 42 badges|needs 17 kits/)
  assert.notEqual(sources[0].id, sources[1].id)
  const snapshot = await settings('Today')
  assert.doesNotMatch(JSON.stringify(snapshot), privateDetails)
  assert.equal(snapshot.items.filter((row) => row.kind === 'event').length, 2)
  const procedure = snapshot.items.find((row) => row.kind === 'procedure')
  assert.ok(procedure)
  assert.equal(procedure.scope, 'workspace')
  assert.deepEqual(new Set(procedure.sources), new Set(sources))
  assert.match(procedure.text, /Compare the results.*Review the result.*Revise the draft.*Save a local copy/)
  const row = memory.getByRole('article', { name: 'Procedure' })
  await row.getByText(procedure.text, { exact: true }).waitFor()
  await click('Share', row)
  await memory.getByLabel('General wording').fill(general)
  await click('Preview sharing', memory)
  await memory.getByText(general, { exact: true }).waitFor()
  const approval = memoryReply('share')
  await click('Confirm sharing', memory)
  const receipt = await approval
  assert.equal(receipt.status(), 200, (await receipt.json()).error)
  await button(memory, 'Revoke').waitFor()
  await close('Today')

  await switchTo('Today', 'Operations')
  await settings('Operations', 'Use memory here')
  await close('Operations')
  await document(1, 'Next week the venue expects 80 people.')
  await compose(1, question)
  const recall = memoryReply('recall')
  await click('Use memory', review)
  const { result } = await (await recall).json()
  assert.equal(result.items.length, 1)
  const [copy] = result.items
  assert.equal(copy.kind, 'procedure')
  assert.equal(copy.scope, 'personal')
  assert.equal(copy.space, 'operations')
  assert.equal(copy.text, general)
  assert.deepEqual(copy.sources, [])
  assert.doesNotMatch(JSON.stringify(result), privateDetails)
  const choice = picker.getByRole('checkbox', { name: 'Include procedure 1' })
  assert.equal(await choice.isChecked(), false)
  await choice.check()
  await click('Done', picker)
  await click('Ask Relay', review)
  await review.locator('.pr-answer').waitFor()
  assert.equal(requests.length, 3)
  assert.deepEqual(payload(requests[2]).memory, [general])
  const sent = JSON.stringify(requests[2])
  assert.doesNotMatch(sent, privateDetails)
  for (const value of [procedure.id, procedure.text, ...sources.map((source) => source.id)])
    assert.ok(!sent.includes(value))
  await click('Close pane review', review)
  await switchTo('Operations', 'Today')
  await settings('Today')
  await click('Revoke', memory)
  await click('Confirm revoke', memory)
  await button(memory, 'Share').waitFor()
  await close('Today')
  await switchTo('Today', 'Operations')
  await compose(1, question)
  const after = memoryReply('recall')
  await click('Use memory', review)
  assert.deepEqual(await (await after).json(), { result: { items: [] } })
  await picker.getByText(/No matching memories/).waitFor()
  assert.equal(requests.length, 3)
  assert.deepEqual(errors, [])
})
