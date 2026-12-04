// Offline Chromium with scripted snapshots and no agent requests.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

async function setup(t, long = false) {
  const app = await chatProject(t, ({ p, ari, first, second }) => {
    const text =
      'Use staging.' +
      (long ? ' Review the migration plan before proceeding.'.repeat(140) + ' Final answer line.' : '')
    const q = {
      id: 'ask',
      kind: 'question',
      at: 10,
      from: ari.id,
      to: first.id,
      state: 'acted',
      text:
        'Release now?' +
        (long ? ' Check compatibility, settings and traffic.'.repeat(140) + ' Final question line.' : ''),
      result: text,
    }
    const r = {
      id: 'answer',
      kind: 'message',
      at: 12,
      from: first.id,
      to: ari.id,
      state: 'sent',
      text,
      replyTo: q.id,
    }
    p.messages = [r, q]
    if (!long)
      p.messages.push(
        { ...r, id: 'other-answer', from: second.id, replyTo: 'other-ask' },
        { ...q, id: 'other-ask', to: second.id },
      )
  })
  if (!app) return
  const { page, button, p, actions, errors } = app
  t.after(() => {
    assert.deepEqual(actions, [])
    assert.deepEqual(errors, [])
  })
  const dialog = page.getByRole('dialog', { name: 'Message details' })
  const control = (name) => dialog.getByRole('button', { name, exact: true })
  const exchange = dialog.getByRole('region', { name: 'Question and answer' })
  const read = control('View reply'),
    original = control('View original question')
  const stars = () =>
    page.evaluate(() => JSON.parse(localStorage.getItem('relay:message-stars:v1')).map((row) => row[2]))
  async function fromThread() {
    await button('Open Ari conversation').press('Enter')
    const input = page.getByRole('textbox', { name: 'Message Ari', exact: true })
    await input.fill('Unsubmitted in the original thread')
    const thread = page.locator('.panel-thread')
    const tab = (name) => thread.getByRole('button', { name, exact: true }).press('Enter')
    await tab('Messages')
    const row = thread.locator('[data-thread-receipt="ask"]')
    await row.press('Enter')
    await exchange.waitFor()
    return { input, row, tab }
  }
  return {
    ...app,
    dialog,
    control,
    exchange,
    read,
    original,
    stars,
    fromThread,
    reply: p.messages[0],
    ask: p.messages[1],
  }
}

const focused = (el) => el.evaluate((node) => node === document.activeElement)

test('Round trips across a namesake question and reply keep the original thread, focus and unsent draft', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, exchange, read, original, control, stars, fromThread } = app
  const { row, input, tab } = await fromThread()
  assert.match(
    await exchange.innerText(),
    /Question from Ari[\s\S]*Release now\?[\s\S]*Answer from Morgan \(peer-111111\)[\s\S]*Use staging\./,
  )
  assert.equal(await exchange.getByRole('button').count(), 1)
  await control('Star message').click()
  assert.deepEqual(await stars(), ['ask'])
  await read.press('Enter')
  await original.waitFor()
  assert.equal(await control('Star message').getAttribute('aria-pressed'), 'false')
  await control('Star message').click()
  assert.deepEqual(await stars(), ['ask', 'answer'])
  await original.press('Enter')
  await read.waitFor()
  assert.ok(await focused(read))
  for (let i = 0; i < 4; i++) {
    await read.press('Enter')
    await original.press('Enter')
  }
  await page.keyboard.press('Escape')
  await row.waitFor()
  assert.ok(await focused(row))
  await tab('Chat')
  assert.equal(await input.inputValue(), 'Unsubmitted in the original thread')
})

test('Map shows both sides of a long reply promptly on a phone and retains disclosure state on Back', async (t) => {
  const app = await setup(t, true)
  if (!app) return
  const { page, exchange, read, original, control, reply, publish, dialog } = app
  const map = page.locator('.team-map')
  await map.getByRole('button', { name: 'Messages', exact: true }).click()
  await map.getByRole('combobox', { name: 'Filter messages' }).selectOption('Replies')
  await map.locator('.team-map-link').press('Enter')
  const source = map.locator('.mi-row')
  await source.press('Enter')
  await original.waitFor()
  await page.setViewportSize({ width: 320, height: 568 })
  assert.match(await exchange.innerText(), /Release now\?[\s\S]*Use staging\./)
  assert.doesNotMatch(await exchange.innerText(), /Final (question|answer) line/)
  assert.ok(
    await exchange.evaluate(
      (el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().bottom <= innerHeight,
    ),
  )
  for (const kind of ['question', 'answer']) {
    await control('Read full ' + kind).press('Enter')
    const expanded = control('Collapse ' + kind)
    assert.ok(await focused(expanded))
    assert.ok(await expanded.evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight))
    assert.ok((await exchange.innerText()).includes('Final ' + kind + ' line.'))
    if (kind === 'question') await expanded.press('Enter')
  }
  await original.press('Enter')
  await read.waitFor()
  Object.assign(reply, { state: 'received', receivedAt: 20 })
  await publish()
  await dialog.getByText(/Reply to Ari · Received/).waitFor()
  await dialog.getByRole('button', { name: 'Back', exact: true }).press('Enter')
  await original.waitFor()
  assert.ok(await focused(original))
  assert.equal(await control('Collapse answer').getAttribute('aria-expanded'), 'true')
  await control('Record action').click()
  const draft = dialog.getByRole('textbox', { name: 'What action did Ari take?' })
  await draft.fill('Hold the rollout')
  await original.press('Enter')
  await read.press('Enter')
  assert.equal(await draft.inputValue(), 'Hold the rollout')
  await control('Cancel').click()
  await page.keyboard.press('Escape')
  await source.waitFor()
  assert.ok(await focused(source))
})

test('Damaged or stale links disclose no other receipt and held activation cannot follow a replacement', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, p, publish, read, original, control, dialog, stars, fromThread, reply, ask } = app
  await fromThread()
  await read.focus()
  const previous = await read.elementHandle()
  await page.keyboard.down('Space')
  reply.id = 'replacement'
  await publish()
  await previous.waitForElementState('hidden')
  await read.waitFor()
  await page.keyboard.up('Space')
  assert.equal(await original.count(), 0)
  await read.press('Enter')
  await original.waitFor()
  await control('Star message').click()
  assert.deepEqual(await stars(), ['replacement'])
  for (const invalid of [
    { at: 0 },
    { from: 'peer-222222' },
    { result: 'Different answer' },
    { completionRule: 'unexpected' },
  ]) {
    p.messages = [reply, { ...ask, ...invalid }]
    await publish()
    await dialog.getByText('Original question unavailable.').waitFor()
    assert.equal(await original.count(), 0)
    assert.doesNotMatch(await dialog.innerText(), /Release now/)
  }
  p.messages = [reply, ask]
  await publish()
  await original.waitFor()
  p.activityStale = true
  await publish()
  await dialog.getByText('Original question unavailable.').waitFor()
  assert.doesNotMatch(await dialog.innerText(), /Release now/)
  assert.equal(await original.count(), 0)
})
