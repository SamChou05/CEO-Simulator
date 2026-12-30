// Real browser, local API and SQLite. Only conversational answers are scripted.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { relayServer } from './helpers/relay-server.mjs'

const button = (page, name) => page.getByRole('button', { name, exact: typeof name === 'string' })
const click = (page, name) => button(page, name).click()
const field = (page, name = 'Message Relay') => page.getByRole('textbox', { name, exact: true })
const answer = (text, extra = {}) => ({
  text,
  kind: 'answer',
  name: '',
  instructions: '',
  fields: [],
  ...extra,
})
const respond = (route, result) => route.fulfill({ json: { result } })
const done = (page) =>
  page
    .locator('.relay-meta')
    .getByText(/Chats stay/)
    .waitFor()
const ask = async (page, prompt) => {
  await field(page).fill(prompt)
  await field(page).press('Enter')
}

async function fixture(t, handler) {
  const relay = relayServer('chat', { built: true })
  let browser
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  browser = await chromium.launch()
  const ctx = await browser.newContext()
  ctx.setDefaultTimeout(6800)
  const calls = [],
    errors = [],
    designs = []
  ctx.on('page', (p) => p.on('pageerror', (e) => errors.push(e.message)))
  ctx.on('request', (r) => {
    if (r.url().endsWith('/api/workspace-design')) designs.push(r.postDataJSON())
  })
  await ctx.route('**/api/desks/routine-assist', (route) => {
    const body = route.request().postDataJSON()
    calls.push(body)
    return handler(route, body.prompt)
  })
  const page = await ctx.newPage()
  await page.goto(url + '/#start')
  await field(page).waitFor()
  return { page, ctx, url, relay, calls, errors, designs }
}

test('Today answers directly, refines a proposal and creates only the reviewed routine', async (t) => {
  const initial = answer('**Decision**: ship on Tuesday.')
  const routine = answer('I can turn this into a weekly report.', {
    kind: 'routine',
    name: 'Weekly report',
    fields: ['Progress', 'Blockers'],
    instructions: 'Lead with the decision.',
  })
  const revised = { ...routine, name: 'Launch report', fields: ['Progress', 'Blockers', 'Owners'] }
  const replies = [initial, routine, revised]
  const { page, relay, calls, errors, designs } = await fixture(t, (route) => respond(route, replies.shift()))
  await ask(page, 'Summarize my confidential notes')
  await page.getByRole('strong').filter({ hasText: 'Decision' }).waitFor()
  assert.equal(await button(page, 'Review routine').count(), 0)
  await ask(page, 'Make it a weekly routine')
  await click(page, 'Review routine')
  assert.equal(await field(page, 'Workspace name').inputValue(), 'Weekly report')
  await click(page, 'Back to chat')
  await ask(page, 'Add owners and rename it')
  await button(page, 'Review routine').nth(1).click()
  assert.equal(await field(page, 'Field 3').inputValue(), 'Owners')
  await field(page, 'Workspace name').fill('Tuesday review')
  await click(page, 'Back to chat')
  await page.reload()
  await click(page, 'Resume setup')
  assert.equal(await field(page, 'Workspace name').inputValue(), 'Tuesday review')
  assert.equal((await relay.state()).customSpaces.length, 0)
  await click(page, 'Create workspace')
  await field(page, 'Owners').waitFor()
  await field(page, 'Owners').fill('Private owner')
  await click(page, 'Today')
  await field(page).waitFor()
  assert.equal(await button(page, 'Review routine').count(), 2)
  assert.deepEqual(calls[2], {
    mode: 'chat',
    prompt: 'Add owners and rename it',
    history: [
      { prompt: 'Summarize my confidential notes', reply: initial },
      { prompt: 'Make it a weekly routine', reply: routine },
    ],
  })
  assert.equal(calls.length, 3)
  assert.doesNotMatch(JSON.stringify(await relay.state()), /confidential notes|Private owner/)
  assert.deepEqual(designs, [])
  assert.deepEqual(errors, [])
})

test('parallel chats retain independent drafts and replies, review an app without sending or leaking the chat', async (t) => {
  let finish
  const held = new Promise((resolve) => {
    finish = resolve
  })
  const { page, calls, errors, designs, relay } = await fixture(t, async (route, prompt) => {
    if (prompt === 'First project') {
      await held
      return respond(route, answer('Ready for Monday.'))
    }
    return respond(
      route,
      answer('Here is a reading tracker.', {
        kind: 'app',
        name: 'Reading',
        instructions: 'Build a searchable reading tracker.',
      }),
    )
  })
  await ask(page, 'First project')
  await button(page, 'Stop response').waitFor()
  await click(page, 'New chat')
  await ask(page, 'Make a reading tracker')
  await button(page, 'Review app').waitFor()
  await field(page).fill('Unsent research')
  finish()
  await click(page, /^First project/)
  await page.getByRole('log').getByText('Ready for Monday.').waitFor()
  await field(page).fill('Unsent launch notes')
  await done(page)
  await page.reload()
  assert.equal(await field(page).inputValue(), 'Unsent launch notes')
  await click(page, /^Make a reading tracker/)
  assert.equal(await field(page).inputValue(), 'Unsent research')
  await click(page, 'Review app')
  assert.equal(await field(page, 'App name').inputValue(), 'Reading')
  assert.equal((await relay.state()).customSpaces.length, 0)
  await click(page, 'Continue to designer')
  assert.equal(
    await field(page, 'Describe your workspace').inputValue(),
    'Build a searchable reading tracker.',
  )
  assert.deepEqual(
    calls.map((c) => c.history),
    [[], []],
  )
  assert.deepEqual(designs, [])
  assert.deepEqual(errors, [])
})

test('a second tab forks stale edits, deleting the fork keeps the original, and mobile fits', async (t) => {
  const { page, ctx, url, calls, errors } = await fixture(t, (route) =>
    respond(route, answer('Saved conversation')),
  )
  await ask(page, 'Source chat')
  await page.getByRole('log').getByText('Saved conversation').waitFor()
  await done(page)
  const other = await ctx.newPage()
  await other.goto(url + '/#personal')
  await click(other, 'Source chat')
  await other.getByRole('log').getByText('Saved conversation').waitFor()
  await field(page).fill('First tab note')
  await done(page)
  await field(other).fill('Second tab note')
  await other.getByText(/separate copy/).waitFor()
  await done(other)
  await other.reload()
  assert.equal(await field(other).inputValue(), 'Second tab note')
  await other.setViewportSize({ width: 390, height: 780 })
  const list = other.getByRole('combobox', { name: 'Recent chats' })
  assert.equal(await list.locator('option').count(), 3)
  assert.ok(
    await other
      .locator('.desk-home:visible .desk-stage')
      .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  )
  await click(other, 'Delete chat')
  await click(other, 'Confirm deletion')
  await other.getByRole('heading', { name: 'What are you working on?' }).waitFor()
  await other.reload()
  await list.selectOption({ index: 1 })
  assert.equal(await field(other).inputValue(), 'First tab note')
  assert.equal(calls.length, 1)
  assert.deepEqual(errors, [])
})

test('failed and cancelled requests retain the prompt. Coding is explicit and the next launch respects it', async (t) => {
  let finish
  const held = new Promise((resolve) => {
    finish = resolve
  })
  const { page, ctx, calls, url, errors } = await fixture(t, async (route, prompt) => {
    if (prompt === 'Stop this') {
      await held
      return respond(route, answer('Stale answer'))
    }
    if (prompt === 'Retry prompt') return route.fulfill({ status: 503, json: { error: 'Offline' } })
    return respond(route, answer('Choose a repository.', { kind: 'coding' }))
  })
  await ask(page, 'Retry prompt')
  await page.getByText('Offline', { exact: true }).waitFor()
  assert.equal(await field(page).inputValue(), 'Retry prompt')
  const request = page.waitForRequest('**/api/desks/routine-assist')
  await ask(page, 'Stop this')
  await request
  await click(page, 'Stop response')
  finish()
  await button(page, 'Send message').waitFor()
  assert.equal(await field(page).inputValue(), 'Stop this')
  await ask(page, 'Fix the tests in my repository')
  await click(page, 'Open Coding')
  await button(page, 'Switch workspace').waitFor()
  const next = await ctx.newPage()
  await next.goto(url + '/#start')
  await button(next, 'Switch workspace').waitFor()
  assert.deepEqual(
    calls.map((c) => c.history),
    [[], [], []],
  )
  assert.deepEqual(errors, [])
})

test('a background failure and an interrupted retry stay with the original Today message', async (t) => {
  const relay = relayServer('today-interrupted', { built: true })
  const history = (page) => page.getByRole('navigation', { name: 'Chat history' })
  const requests = []
  const fail = Promise.withResolvers()
  const stop = Promise.withResolvers()
  let context
  t.after(async () => {
    fail.resolve()
    stop.resolve()
    await relay.cleanup(context)
  })
  const url = await relay.start()
  const topic = 'Plan the orchard harvest'
  const initial = answer('Pick the pears on Tuesday.')
  const prompt = 'When should we pick the apples?'
  const other = 'Private hotel details'
  const error = 'The orchard request failed. Try again.'
  const success = answer('Pick apples on Wednesday.')
  async function launch() {
    context = await chromium.launchPersistentContext(join(relay.home, 'profile'), {
      viewport: { width: 1280, height: 800 },
    })
    context.setDefaultTimeout(6500)
    await context.route('**/*', async (route) => {
      const request = route.request()
      const target = new URL(request.url())
      if (target.origin !== url) return route.abort()
      if (target.pathname !== '/api/desks/routine-assist')
        return target.pathname.endsWith('-assist') ? route.abort() : route.continue()
      requests.push(request.postDataJSON())
      if (requests.length === 1) return respond(route, initial)
      if (requests.length === 2) {
        await fail.promise
        return route.fulfill({ status: 503, json: { error } })
      }
      if (requests.length === 3) {
        await stop.promise
        return
      }
      return respond(route, success)
    })
    const page = await context.newPage()
    await page.goto(url + '/#start')
    await field(page).waitFor()
    return page
  }

  const page = await launch()
  await ask(page, topic)
  await page.getByRole('log').getByText(initial.text).waitFor()
  await field(page).fill(prompt)
  await done(page)
  const sent = page.waitForRequest('**/api/desks/routine-assist')
  await field(page).press('Enter')
  await sent
  await click(page, 'New chat')
  await field(page).fill(other)
  await done(page)
  fail.resolve()
  const original = button(history(page), /^Plan the orchard harvest Draft/)
  await original.waitFor()
  assert.equal(await field(page).inputValue(), other)
  assert.equal(await page.getByText(error).count(), 0)
  await original.click()
  await page.getByText(error).waitFor()
  assert.equal(await field(page).inputValue(), prompt)
  await click(history(page), /^Private hotel details/)
  assert.equal(await field(page).inputValue(), other)
  await click(page, 'Drafts')
  const search = page.getByRole('combobox', { name: 'Search drafts' })
  await search.fill('apples')
  await search.press('Enter')
  assert.equal(await field(page).inputValue(), prompt)
  assert.ok(
    await page.getByText(error).isVisible(),
    'Reopening the failed message through Drafts must keep its failure notice',
  )
  const interrupted = page.waitForRequest('**/api/desks/routine-assist')
  await click(page, 'Send message')
  await interrupted
  assert.equal(await page.getByText(error).count(), 0)
  await click(history(page), /^Private hotel details/)
  const newer = other + ' for May'
  await field(page).fill(newer)
  await done(page)
  await context.close()
  stop.resolve()
  await relay.stop()
  assert.equal(await relay.start(), url)
  const again = await launch()
  await click(history(again), /^Private hotel details/)
  assert.equal(await field(again).inputValue(), newer)
  await click(history(again), /^Plan the orchard harvest/)
  assert.equal(await field(again).inputValue(), prompt)
  assert.equal(await again.getByText(error).count(), 0)
  assert.equal(requests.length, 3)
  await click(again, 'Send message')
  await again.getByRole('log').getByText(success.text).waitFor()
  await done(again)
  const retry = { mode: 'chat', prompt, history: [{ prompt: topic, reply: initial }] }
  assert.deepEqual(requests, [{ mode: 'chat', prompt: topic, history: [] }, retry, retry, retry])
  await click(history(again), /^Private hotel details/)
  assert.equal(await field(again).inputValue(), newer)
  assert.equal(await again.getByText(success.text).count(), 0)
})

test('a failed send notice stays local and expires when another window edits that draft', async (t) => {
  const error = 'Ferry estimate unavailable.'
  const { page, ctx, url, calls, errors } = await fixture(t, (route) =>
    route.fulfill({ status: 503, json: { error } }),
  )
  const history = (page) => page.getByRole('navigation', { name: 'Chat history' })
  await ask(page, 'Check the ferry')
  await page.getByText(error).waitFor()
  await done(page)
  await click(page, 'New chat')
  const peer = await ctx.newPage()
  await peer.goto(url + '/#start')
  await click(history(peer), /^Check the ferry/)
  assert.equal(await peer.getByText(error).count(), 0)
  await field(peer).fill('Check the train')
  await done(peer)
  await page.bringToFront()
  await click(page, 'Drafts')
  const search = page.getByRole('combobox', { name: 'Search drafts' })
  await search.fill('train')
  await page.getByRole('option').filter({ hasText: 'Check the train' }).waitFor()
  await search.press('Enter')
  assert.equal(await field(page).inputValue(), 'Check the train')
  assert.equal(await page.getByText(error).count(), 0)
  assert.equal(calls.length, 1)
  assert.deepEqual(errors, [])
})

test('context preview matches the last six exchanges, and omits earlier notes and drafts', async (t) => {
  const { page, calls, errors } = await fixture(t, (route, prompt) =>
    respond(route, answer('Answer for ' + prompt)),
  )
  for (let i = 0; i < 7; i++) {
    await ask(page, 'Question ' + i)
    await page
      .getByRole('log')
      .getByText('Answer for Question ' + i, { exact: true })
      .waitFor()
  }
  const context = page.locator('.relay-context')
  await context.locator('summary').click()
  await field(page).fill('Next question')
  const preview = await context.locator('section').allTextContents()
  assert.equal(preview.length, 6)
  assert.doesNotMatch(preview.join(' '), /Question 0|Next question/)
  await click(page, 'Send message')
  await page.getByRole('log').getByText('Answer for Next question', { exact: true }).waitFor()
  assert.deepEqual(
    calls.at(-1).history.map(({ prompt, reply }) => 'You' + prompt + 'Relay' + reply.text),
    preview,
  )
  assert.deepEqual(errors, [])
})

test('unavailable browser storage warns and keeps an unsent message through workspace changes', async (t) => {
  const { page, calls, errors } = await fixture(t, (route) => route.abort())
  await page.evaluate(() => {
    const open = indexedDB.open.bind(indexedDB)
    indexedDB.open = (name, ...args) => {
      if (name === 'relay-chat') throw new Error('No storage')
      return open(name, ...args)
    }
  })
  await field(page).fill('This cannot be saved')
  await page.getByText(/unsaved changes in this tab/).waitFor()
  await click(page, 'Software project')
  assert.equal(
    await page.evaluate(() => dispatchEvent(new Event('relay:can-quit', { cancelable: true }))),
    false,
  )
  await click(page, 'Personal workspaces')
  assert.equal(await field(page).inputValue(), 'This cannot be saved')
  assert.deepEqual(calls, [])
  assert.deepEqual(errors, [])
})

test('the mobile composer leaves the latest proposal action in view', async (t) => {
  const { page } = await fixture(t, (route) =>
    respond(
      route,
      answer('Each week you can review the schedule and the open decisions. '.repeat(12), {
        kind: 'app',
        name: 'Planning board',
        instructions: 'Build a schedule with a decision log.',
      }),
    ),
  )
  await page.setViewportSize({ width: 390, height: 780 })
  await ask(page, 'Build a planning board for our team')
  await button(page, 'Review app').waitFor()
  await page.waitForFunction(() => {
    const action = document.querySelector('.relay-proposal button')?.getBoundingClientRect()
    const compose = document.querySelector('.relay-compose')?.getBoundingClientRect()
    return action && compose && action.top > 0 && action.bottom < compose.top
  })
})

test('only the selected draft excerpt enters the message, and sending remains explicit', async (t) => {
  const { page, calls, errors } = await fixture(t, (route, prompt) =>
    respond(route, answer('Original response to ' + prompt)),
  )
  await ask(page, 'Suggest a release summary')
  await click(page, 'Edit draft')
  const editor = field(page, 'Draft text')
  await editor.fill('Private notes. Public release paragraph. More private notes.')
  await field(page).fill('Check this')
  await editor.evaluate((el) => {
    el.focus()
    el.setSelectionRange(15, 40)
  })
  await click(page, 'Quote')
  const prompt = 'Check this\n\nPublic release paragraph.'
  assert.equal(await field(page).inputValue(), prompt)
  assert.equal(calls.length, 1)
  await click(page, 'Send message')
  await page.getByRole('log').locator('article').nth(1).waitFor()
  assert.equal(calls.length, 2)
  assert.equal(calls[1].prompt, prompt)
  assert.doesNotMatch(JSON.stringify(calls), /private notes/i)
  assert.equal(await editor.inputValue(), 'Private notes. Public release paragraph. More private notes.')
  await editor.fill('')
  await done(page)
  await page.reload()
  await button(page, 'Edit draft').first().click()
  assert.equal(await editor.inputValue(), '')
  assert.deepEqual(errors, [])
})

test('oversized drafts stay editable with a storage warning and recover after shortening', async (t) => {
  const { page, errors } = await fixture(t, (route) => respond(route, answer('Original')))
  const canLeave = () =>
    page.evaluate(() =>
      ['beforeunload', 'relay:can-quit'].map((name) => dispatchEvent(new Event(name, { cancelable: true }))),
    )
  await ask(page, 'Write an agenda')
  await click(page, 'Edit draft')
  const editor = field(page, 'Draft text')
  await editor.fill('a'.repeat(100001))
  await page.getByText(/Over the save limit/).waitFor()
  await page.getByText(/unsaved changes in this tab/).waitFor()
  assert.deepEqual(await canLeave(), [false, false])
  await click(page, 'Quote')
  await page.getByText(/Select a shorter passage/).waitFor()
  assert.equal(await field(page).inputValue(), '')
  await editor.fill('Updated agenda')
  await done(page)
  assert.deepEqual(await canLeave(), [true, true])
  await page.reload()
  await click(page, 'Edit draft')
  assert.equal(await editor.inputValue(), 'Updated agenda')
  await editor.press('Escape')
  assert.ok(await field(page).evaluate((el) => el === document.activeElement))
  assert.deepEqual(errors, [])
})

test('resize the desktop editor, keep its width on reopen and fit a minimum Mac window', async (t) => {
  const { page, errors } = await fixture(t, (route) => respond(route, answer('Keep this text in view.')))
  await page.setViewportSize({ width: 1420, height: 820 })
  await ask(page, 'Make a list')
  await click(page, 'Edit draft')
  const divider = page.getByRole('separator', { name: 'Resize conversation and draft' })
  const editor = page.getByRole('region', { name: 'Working draft' })
  const original = await editor.boundingBox()
  await divider.press('Shift+ArrowLeft')
  assert.equal(await divider.getAttribute('aria-valuenow'), '40')
  assert.ok((await editor.boundingBox()).width > original.width + 60)
  const box = await divider.boundingBox()
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 160, y, { steps: 10 })
  await page.mouse.up()
  const moved = Number(await divider.getAttribute('aria-valuenow'))
  assert.ok(moved > 50)
  await click(page, 'Close draft')
  await click(page, 'Edit draft')
  assert.equal(Number(await divider.getAttribute('aria-valuenow')), moved)
  await divider.dblclick()
  assert.equal(await divider.getAttribute('aria-valuenow'), '50')
  await page.setViewportSize({ width: 840, height: 560 })
  await divider.press('End')
  const draft = await editor.boundingBox()
  const composer = await field(page).boundingBox()
  assert.ok(draft.width >= 315 && draft.x + draft.width <= 841)
  assert.ok(composer.x + composer.width < draft.x)
  assert.equal(await field(page, 'Draft text').inputValue(), 'Keep this text in view.')
  assert.deepEqual(errors, [])
})

test('a saved version survives manual edits and restoring it preserves an empty draft', async (t) => {
  const { page, calls, errors } = await fixture(t, (route) => respond(route, answer('Initial copy')))
  await ask(page, 'Write a note')
  await click(page, 'Edit draft')
  const draft = field(page, 'Draft text')
  await draft.fill('Reviewed by the team')
  await click(page, 'Draft history')
  await click(page, 'Save version')
  await draft.fill('')
  await done(page)
  await page.reload()
  await click(page, 'Edit draft')
  await click(page, 'Draft history')
  await click(page, 'Restore version')
  assert.equal(await draft.inputValue(), 'Reviewed by the team')
  await click(page, 'Draft history')
  await click(page, 'Restore version')
  assert.equal(await draft.inputValue(), '')
  await click(page, 'Draft history')
  await page.getByLabel('Draft version', { exact: true }).selectOption({ label: 'Original answer' })
  await click(page, 'Restore version')
  assert.equal(await draft.inputValue(), 'Initial copy')
  assert.equal(calls.length, 1)
  assert.deepEqual(errors, [])
})

test('a selection after CRLF is exact, and a second tab cannot overwrite an accepted revision', async (t) => {
  const { page, ctx, url, calls, errors } = await fixture(t, (route, prompt) =>
    respond(
      route,
      prompt === 'Shorten' ? { text: 'tour' } : answer('Private line.\r\nwalking tour\r\nPrivate closing.'),
    ),
  )
  await ask(page, 'Museum note')
  await click(page, 'Edit draft')
  await done(page)
  const other = await ctx.newPage()
  await other.goto(url + '/#personal')
  await click(other, 'Museum note')
  await click(other, 'Edit draft')
  const draft = field(page, 'Draft text')
  const before = await draft.inputValue()
  await draft.evaluate((el) =>
    el.setSelectionRange(el.value.indexOf('walking'), el.value.indexOf('tour') + 4),
  )
  await click(page, 'Revise')
  await field(page, 'Revision instructions').fill('Shorten')
  await click(page, 'Suggest changes')
  await button(page, 'Apply revision').waitFor()
  assert.equal(calls[1].text, 'walking tour')
  await field(other, 'Draft text').fill('Parallel tab edit')
  await done(other)
  // The first tab has already saved its review. The peer now forks on
  // typing, before the original editor commits the approved replacement.
  await other.getByText(/separate copy/).waitFor()
  await click(page, 'Apply revision')
  await done(page)
  await page.reload()
  await click(page, 'Edit draft')
  assert.equal(await draft.inputValue(), before.replace('walking tour', 'tour'))
  await click(page, 'Draft history')
  await click(page, 'Restore version')
  assert.equal(await draft.inputValue(), before)
  await other.reload()
  await click(other, 'Edit draft')
  assert.equal(await field(other, 'Draft text').inputValue(), 'Parallel tab edit')
  assert.deepEqual(errors, [])
})

test('large selections, invalid replies and oversized replacements never change a draft', async (t) => {
  const replies = [answer('First reply'), { text: 'unchanged', extra: true }, { text: 'a' }, { text: 'aa' }]
  const { page, calls, errors } = await fixture(t, (route) => respond(route, replies.shift()))
  await ask(page, 'A long note')
  await click(page, 'Edit draft')
  const draft = field(page, 'Draft text')
  const text = 'a'.repeat(100000)
  await draft.fill(text)
  await click(page, 'Revise')
  await page.getByText(/Select up to 24,000/).waitFor()
  assert.equal(calls.length, 1)
  await draft.evaluate((el) => el.setSelectionRange(0, 1))
  await click(page, 'Revise')
  const instructions = field(page, 'Revision instructions')
  await instructions.fill('Add one more')
  for (const message of [/invalid suggestion/, /no changes/, /exceed 100,000/]) {
    await click(page, 'Suggest changes')
    await page.getByRole('alert').filter({ hasText: message }).waitFor()
    assert.equal(await instructions.inputValue(), 'Add one more')
    assert.equal(await button(page, 'Apply revision').count(), 0)
  }
  await instructions.press('Escape')
  assert.equal(await draft.inputValue(), text)
  assert.deepEqual(errors, [])
})

test('cancelling a pending suggestion leaves the draft editable and a late reply cannot replace it', async (t) => {
  const release = Promise.withResolvers()
  const { page, errors } = await fixture(t, async (route, prompt) => {
    if (prompt === 'Wait for it') {
      await release.promise
      return respond(route, { text: 'Late suggestion' })
    }
    return respond(route, answer('Original answer'))
  })
  t.after(release.resolve)
  await ask(page, 'Write a short paragraph')
  await click(page, 'Edit draft')
  await click(page, 'Revise')
  const instructions = field(page, 'Revision instructions')
  await instructions.fill('Wait for it')
  const started = page.waitForRequest('**/api/desks/routine-assist')
  const failed = page.waitForEvent('requestfailed', (r) => r.url().endsWith('/api/desks/routine-assist'))
  await instructions.press('Meta+Enter')
  await started
  await click(page, 'Cancel')
  await failed
  const draft = field(page, 'Draft text')
  await draft.fill('Private work after cancel')
  release.resolve()
  await done(page)
  await page.reload()
  await click(page, 'Edit draft')
  assert.equal(await draft.inputValue(), 'Private work after cancel')
  await click(page, 'Draft history')
  assert.deepEqual(await page.locator('dialog option').allTextContents(), ['Original answer'])
  assert.deepEqual(errors, [])
})

test('a dropped document opens locally, is searchable, and keeps each tab’s edits', async (t) => {
  const { page, ctx, url, calls, errors } = await fixture(t, (route) => route.abort())
  await page.setViewportSize({ width: 840, height: 560 })
  const first = 'Transit plan for the spring fair.'
  const prevented = await page.evaluate((first) => {
    const dataTransfer = new DataTransfer()
    dataTransfer.items.add(new File([first], 'Route.txt', { type: 'text/plain' }))
    return !document.body.dispatchEvent(
      new DragEvent('drop', { dataTransfer, cancelable: true, bubbles: true }),
    )
  }, first)
  assert.ok(prevented)
  await click(page, 'Open copy')
  const draft = field(page, 'Draft text')
  await draft.waitFor()
  assert.equal(await draft.inputValue(), first)
  const box = await draft.boundingBox()
  assert.ok(box.width > 300 && box.x + box.width <= 840)
  await done(page)
  const other = await ctx.newPage()
  await other.goto(url + '/#personal')
  await click(other, 'Route.txt')
  const otherDraft = field(other, 'Draft text')
  assert.equal(await otherDraft.inputValue(), first)
  await draft.fill('Volunteer parking entrance')
  await done(page)
  await otherDraft.focus()
  await otherDraft.press('Home')
  await otherDraft.pressSequentially('New ')
  await other.getByText(/separate copy/).waitFor()
  await done(other)
  assert.equal(await otherDraft.inputValue(), 'New ' + first)
  await other.reload()
  assert.equal(await otherDraft.inputValue(), 'New ' + first)
  await click(other, 'Search chats')
  const search = other.getByRole('combobox', { name: 'Search chats' })
  await search.fill('parking entrance')
  await search.press('Enter')
  await other.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.equal(await otherDraft.inputValue(), 'Volunteer parking entrance')
  assert.deepEqual(calls, [])
  assert.deepEqual(errors, [])
})

test('a named blank draft needs no account and survives a cancelled or failed native export', async (t) => {
  const { page, calls, errors } = await fixture(t, (route) => route.abort())
  await page.keyboard.press('Meta+o')
  await click(page, 'Blank draft')
  await field(page, 'Draft name').fill('Work summary')
  await click(page, 'Create draft')
  const draft = field(page, 'Draft text')
  await draft.fill('A local summary')
  await done(page)
  await page.evaluate(() => {
    let count = 0
    window.webkit = {
      messageHandlers: {
        saveDraft: {
          postMessage: async (copy) => {
            if (copy.name !== 'Work summary-copy.txt' || copy.text !== 'A local summary')
              throw Error('Wrong copy')
            if (count++ === 0) return false
            throw Error('Disk unavailable')
          },
        },
      },
    }
  })
  await draft.press('Meta+s')
  await click(page, 'Save copy')
  await button(page, 'Save copy').waitFor()
  await click(page, 'Save copy')
  await page
    .getByRole('alert')
    .filter({ hasText: /Could not save a copy/ })
    .waitFor()
  await click(page, 'Cancel')
  assert.equal(await draft.inputValue(), 'A local summary')
  await page.reload()
  assert.equal(await draft.inputValue(), 'A local summary')
  await click(page, 'Add draft to message')
  assert.equal(await field(page).inputValue(), 'A local summary')
  assert.deepEqual(calls, [])
  assert.deepEqual(errors, [])
})

test('search returns to the matching working draft and export uses the current version', async (t) => {
  const { page, calls, errors } = await fixture(t, (route) => respond(route, answer('Original')))
  await ask(page, 'Review my plan')
  await click(page, 'Edit draft')
  const draft = field(page, 'Draft text')
  await draft.fill('The draft mentions orienteering.')
  await done(page)
  await click(page, 'New chat')
  await click(page, 'Search chats')
  const search = page.getByRole('combobox', { name: 'Search chats' })
  await search.fill('orienteering')
  await search.press('Enter')
  assert.equal(await draft.inputValue(), 'The draft mentions orienteering.')
  await click(page, 'Save a copy')
  await field(page, 'File name').fill('Custom')
  await page.getByRole('combobox', { name: 'Format' }).selectOption('.txt')
  const [result] = await Promise.all([page.waitForEvent('download'), click(page, 'Save copy')])
  assert.equal(result.suggestedFilename(), 'Custom.txt')
  const { readFile } = await import('node:fs/promises')
  assert.equal(await readFile(await result.path(), 'utf8'), 'The draft mentions orienteering.')
  assert.equal(calls.length, 1)
  assert.deepEqual(errors, [])
})

test('a stopped attachment survives switching chats and can be replaced or reused deliberately', async (t) => {
  const release = Promise.withResolvers()
  const { page, calls, errors } = await fixture(t, async (route, prompt) => {
    if (prompt === 'Hold this question') await release.promise
    return respond(route, answer('Ready for review.'))
  })
  t.after(release.resolve)
  await ask(page, 'Prepare a brief')
  await click(page, 'Edit draft')
  const draft = field(page, 'Draft text')
  await draft.fill('First private draft')
  await click(page, 'Attach to chat')
  // Return to the editor before the next frame, just as a fast paste can.
  const focus = await button(page, 'Attach to message').evaluate(async (attach) => {
    attach.click()
    await Promise.resolve()
    const initial = document.activeElement.getAttribute('aria-label')
    document.querySelector('[aria-label="Draft text"]').focus()
    await new Promise(requestAnimationFrame)
    return [initial, document.activeElement.getAttribute('aria-label')]
  })
  assert.deepEqual(focus, ['Message Relay', 'Draft text'])
  await draft.fill('Second private draft')
  await click(page, 'Attach to chat')
  await click(page, 'Cancel')
  await click(page, 'Review attachment')
  assert.equal(await page.locator('dialog pre').textContent(), 'First private draft')
  await click(page, 'Close')
  await click(page, 'Attach to chat')
  await click(page, 'Replace attachment')
  const request = page.waitForRequest('**/api/desks/routine-assist')
  await ask(page, 'Hold this question')
  await request
  await click(page, 'Stop response')
  await button(page, 'Review attachment').waitFor()
  release.resolve()
  await done(page)
  await click(page, 'New chat')
  assert.equal(await button(page, 'Review attachment').count(), 0)
  await click(page, /^Prepare a brief/)
  assert.equal(await field(page).inputValue(), 'Hold this question')
  await click(page, 'Review attachment')
  assert.equal(await page.locator('dialog pre').textContent(), 'Second private draft')
  await click(page, 'Close')
  await ask(page, 'Try again')
  await click(page, 'View sent attachment')
  await click(page, 'Attach again')
  await ask(page, 'Another question')
  await button(page, 'View sent attachment').nth(1).waitFor()
  assert.equal(calls.length, 4)
  for (const call of calls.slice(1)) {
    assert.equal(call.source, 'Second private draft')
    assert.doesNotMatch(JSON.stringify(call.history), /private draft|Hold this question/)
  }
  assert.deepEqual(errors, [])
})

test('attach a full draft for a workspace proposal without sending until the request is reviewed', async (t) => {
  const { page, calls, errors } = await fixture(t, (route) =>
    respond(
      route,
      answer('Review this tracker.', {
        kind: 'app',
        name: 'Shift coverage',
        instructions: 'Build a board for shifts, dates and owners.',
      }),
    ),
  )
  await page.setViewportSize({ width: 840, height: 560 })
  await click(page, 'Open file')
  await click(page, 'Blank draft')
  await field(page, 'Draft name').fill('Local roster')
  await click(page, 'Create draft')
  const draft = field(page, 'Draft text')
  const text = 'Meeting notes for the North gallery team.\n'.repeat(140)
  await draft.fill(text)
  await click(page, 'Attach full draft')
  await click(page, 'Attach to message')
  const attach = await button(page, 'Review attachment').boundingBox()
  const send = await button(page, 'Send message').boundingBox()
  assert.ok(
    attach.y >= 0 && send.y + send.height <= 560 && send.x + send.width <= (await draft.boundingBox()).x,
  )
  await click(page, 'Build a workspace')
  const prompt = await field(page).inputValue()
  assert.match(prompt, /reusable workspace/)
  assert.deepEqual(calls, [])
  await click(page, 'Send message')
  await click(page, 'Review app')
  assert.equal(
    await field(page, 'Describe your app').inputValue(),
    'Build a board for shifts, dates and owners.',
  )
  assert.deepEqual(calls, [{ mode: 'chat', prompt, history: [], source: text }])
  await click(page, 'Back to chat')
  assert.equal(await draft.inputValue(), text)
  assert.deepEqual(errors, [])
})

test('resume an exact answer, an unsent message or an older file without sharing a draft', async (t) => {
  const { page, calls, errors } = await fixture(t, (route) => respond(route, answer('An original answer')))
  const home = page.getByRole('region', { name: 'Continue working' })
  const editor = field(page, 'Draft text')
  await page.setViewportSize({ width: 840, height: 560 })
  assert.equal(await home.count(), 0)
  await click(page, 'Open file')
  await click(page, 'Blank draft')
  await field(page, 'Draft name').fill('Opening notes')
  await click(page, 'Create draft')
  await editor.fill('Confidential attachment only')
  await click(page, 'Attach to chat')
  await click(page, 'Attach to message')
  await editor.fill('Local change')
  await field(page).fill('Unsent question')
  await done(page)
  await click(page, 'New chat')
  await ask(page, 'Prepare the press release')
  await click(page, 'Edit draft')
  await editor.fill('Press release for the opening')
  await done(page)
  await page.reload()
  await editor.waitFor()
  assert.equal(await editor.inputValue(), 'Press release for the opening')
  await click(page, 'New chat')
  await home.waitFor()
  assert.doesNotMatch(await home.innerText(), /Confidential|Local change|Unsent question/)
  assert.ok(await home.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await click(home, /^Message · Opening notes/)
  assert.equal(await field(page).inputValue(), 'Unsent question')
  assert.equal(await editor.inputValue(), 'Local change')
  assert.ok(await field(page).evaluate((el) => el === document.activeElement))
  await click(page, 'Drafts')
  const search = page.getByRole('combobox', { name: 'Search drafts' })
  await search.fill('Confidential')
  await page.getByText('No matching drafts.', { exact: true }).waitFor()
  await search.fill('Opening notes')
  assert.equal(await page.getByRole('dialog', { name: 'Drafts' }).getByRole('option').count(), 2)
  await search.press('ArrowDown')
  await search.press('Enter')
  assert.equal(await editor.inputValue(), 'Local change')
  await click(page, 'New chat')
  await click(home, /^Reply 1 · Prepare the press release/)
  assert.equal(await editor.inputValue(), 'Press release for the opening')
  await click(page, 'Delete chat')
  await click(page, 'Confirm deletion')
  await home.waitFor()
  assert.equal(await button(home, /Prepare the press release/).count(), 0)
  await click(home, /^File · Opening notes/)
  assert.equal(await editor.inputValue(), 'Local change')
  assert.equal(await field(page).inputValue(), 'Unsent question')
  assert.equal(calls.length, 1)
  assert.deepEqual(errors, [])
})

test('a closed file stays closed on reload and typing resumes in the correct window’s message', async (t) => {
  const { page, ctx, url, calls, errors } = await fixture(t, (route) => route.abort())
  const text = 'Studio doors open at 09:30. Meet the floor manager at the west door.'
  const question = 'Please check the time'
  await click(page, 'Open file')
  await page
    .getByRole('dialog')
    .locator('input[type=file]')
    .setInputFiles({
      name: 'Site plan.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from(text),
    })
  await click(page, 'Open copy')
  await click(page, 'Attach to chat')
  await click(page, 'Attach to message')
  await field(page).fill(question)
  await field(page, 'Draft text').focus()
  await done(page)
  const other = await ctx.newPage()
  await other.goto(url + '/#personal')
  await click(other, /^Site plan\.md/)
  await click(other, 'Close draft')
  await other.reload()
  await button(other, 'Review attachment').waitFor()
  assert.ok(await field(other).evaluate((el) => el === document.activeElement))
  await other.keyboard.type('!')
  await done(other)
  assert.equal(await field(other).inputValue(), question + '!')
  assert.equal(await field(other, 'Draft text').count(), 0)
  await click(other, 'Review attachment')
  assert.equal(await other.locator('dialog pre').textContent(), text)
  await click(other, 'Close')
  await click(other, 'New chat')
  assert.equal(await button(other, 'Review attachment').count(), 0)
  await page.reload()
  assert.equal(await field(page, 'Draft text').inputValue(), text)
  assert.ok(await field(page, 'Draft text').evaluate((el) => el === document.activeElement))
  assert.equal(await field(page).inputValue(), question + '!')
  assert.deepEqual(calls, [])
  assert.deepEqual(errors, [])
})
