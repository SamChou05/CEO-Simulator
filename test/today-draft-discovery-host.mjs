// Production Today, local storage and SQLite. No provider is needed to resume unfinished work.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const button = (root, name) => root.getByRole('button', { name, exact: typeof name === 'string' })
const field = (root, name = 'Message Relay') => root.getByRole('textbox', { name, exact: true })
const recent = (page) => page.getByRole('region', { name: 'Continue working' })
const nav = (page) => page.getByRole('group', { name: 'Workspaces', exact: true })
const title = 'Harbour revision 42'
const note = 'Meet at 桜 Square on February 3'
const message = 'What is still missing for next week’s outreach event? '.repeat(3)

async function today(t) {
  const relay = relayServer('today-discovery', { built: true })
  let browser
  t.after(() => relay.cleanup(browser))
  const errors = []
  t.after(() => assert.deepEqual(errors, []))
  async function launch() {
    const url = await relay.start()
    browser = await chromium.launchPersistentContext(join(relay.home, 'profile'), {
      viewport: { width: 840, height: 560 },
      env: relay.env,
    })
    browser.setDefaultTimeout(8000)
    browser.on('weberror', (event) => errors.push(event.error().message))
    await browser.route('**/*', (route) => {
      const request = new URL(route.request().url())
      if (request.origin === url && !request.pathname.endsWith('-assist')) return route.continue()
      errors.push(request.pathname)
      return route.abort()
    })
    const page = browser.pages()[0] ?? (await browser.newPage())
    await page.goto(url + '/#start')
    await field(page).waitFor()
    return page
  }
  const page = await launch()
  async function restart() {
    await browser.close()
    await relay.stop()
    return launch()
  }
  return { page, restart }
}

async function entry(page) {
  await button(page, /^Meeting follow-up/).click()
  await button(page, 'Create workspace').click()
  await field(page, 'Entry title').fill(title)
  await field(page, 'Open questions').fill(note)
  await button(nav(page), 'Today').click()
  await button(recent(page), /Harbour revision/).waitFor()
}

async function unsent(page, text) {
  await field(page).fill(text)
  await page
    .locator('.relay-meta')
    .getByText(/Chats stay/)
    .waitFor()
  await button(page, 'New chat').click()
}

test('same-title reports keep their identity from Today through review, cancellation and reopening', async (t) => {
  const { page, restart } = await today(t)
  await entry(page)
  const other = await page.context().newPage()
  await other.goto(new URL(page.url()).origin + '/#start')
  await button(nav(other), 'Meeting follow-up').click()
  await field(other, 'Entry title').fill(title)
  const newer = 'Private Docklands attendance counts'
  await field(other, 'Open questions').fill(newer)
  await button(nav(other), 'Today').click()
  await button(recent(other), /Entry .*Most recent/).waitFor()
  await other.close()

  const reopened = await restart()
  const newest = title + ' · Most recent'
  const older = title + ' · Earlier'
  const review = reopened.getByRole('dialog', { name: 'Review browser draft' })
  const focused = (control) => control.evaluate((el) => el === document.activeElement)
  const row = (name) => button(reopened, 'Review draft: ' + name)
  await button(recent(reopened), /Entry .*Most recent/).waitFor()
  await button(recent(reopened), /Entry .*Earlier/).waitFor()
  await button(recent(reopened), 'All drafts').press('Enter')
  const drafts = reopened.getByRole('dialog', { name: 'Drafts' })
  const search = drafts.getByRole('combobox', { name: 'Search drafts' })
  await search.fill(title)
  const options = drafts.getByRole('option')
  assert.equal(await options.count(), 2)
  assert.match(await drafts.getByRole('option', { name: /Most recent/ }).innerText(), /Most recent/)
  assert.match(await drafts.getByRole('option', { name: /Earlier/ }).innerText(), /Earlier/)
  assert.doesNotMatch(await drafts.ariaSnapshot(), /Docklands|桜 Square/)
  await search.fill('Docklands')
  assert.equal(await options.count(), 0)
  await search.fill(title)
  await search.press('Enter')
  await review.getByRole('heading', { name: newest }).waitFor()
  assert.equal(await field(review, 'Open questions').inputValue(), newer)

  // The first choice was wrong. The next Tab should reach the other copy.
  await reopened.keyboard.press('Escape')
  assert.ok(await focused(row(newest)))
  await reopened.keyboard.press('Tab')
  assert.ok(await focused(row(older)))
  await reopened.keyboard.press('Enter')
  await review.getByRole('heading', { name: older }).waitFor()
  assert.equal(await field(review, 'Open questions').inputValue(), note)
  await button(review, 'Discard draft').press('Enter')
  const discard = reopened.getByRole('dialog', { name: 'Discard this browser draft?' })
  await discard.getByText(older, { exact: false }).waitFor()
  await button(discard, 'Cancel').press('Enter')
  assert.ok(await focused(row(older)))
  await reopened.keyboard.press('Enter')
  await button(review, 'Close').press('Enter')
  assert.ok(await focused(row(older)))
  await reopened.keyboard.press('Enter')
  await button(review, 'Reopen draft').press('Enter')
  assert.equal(await field(reopened, 'Open questions').inputValue(), note)
  // The open copy is hidden in recovery but still counted in Today.
  await row(newest).waitFor()
})

test('same-title unsent messages stay distinguishable when filtered or selected by keyboard', async (t) => {
  const { page, restart } = await today(t)
  const prompt = 'Friday outreach report'
  const reply = 'Which site should I cover?'
  await page.route('**/api/desks/routine-assist', (route) =>
    route.fulfill({
      json: { result: { text: reply, kind: 'answer', name: '', instructions: '', fields: [] } },
    }),
  )
  for (const site of ['Oakwood', 'Bayview', 'Lakeshore']) {
    await field(page).fill(prompt)
    await field(page).press('Enter')
    await page.getByRole('log', { name: 'Conversation' }).getByText(reply).waitFor()
    await unsent(page, message + site)
  }
  const reopened = await restart()
  const cards = recent(reopened).locator(':scope > button')
  await cards.nth(2).waitFor()
  for (const [i, label] of ['Most recent', 'Earlier · 2 of 3', 'Earlier · 3 of 3'].entries()) {
    assert.ok((await cards.nth(i).innerText()).includes(label))
    assert.ok((await cards.nth(i).getAttribute('aria-label')).includes(label))
  }
  for (const mode of ['Search chats', 'Drafts']) {
    await button(reopened, mode).press('Enter')
    const dialog = reopened.getByRole('dialog', { name: mode })
    const search = dialog.getByRole('combobox')
    await search.fill('Bayview')
    await dialog.getByRole('option', { name: /Earlier · 2 of 3/ }).waitFor()
    await search.fill(prompt)
    await search.press('ArrowDown')
    await search.press('Enter')
    assert.equal(await field(reopened).inputValue(), message + 'Bayview')
    assert.ok(await field(reopened).evaluate((el) => el === document.activeElement))
  }
})

// Check clipping and hit testing before any Playwright action can scroll the control into view.
async function discoverable(page) {
  const drafts = button(page, 'Drafts')
  const first = button(recent(page), /^Message ·/).first()
  await first.waitFor()
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  for (const control of [drafts, button(recent(page), 'All drafts'), first]) {
    const visible = await control.evaluate((el) => {
      const box = el.getBoundingClientRect()
      return [box.top + 1, box.bottom - 1].every((y) =>
        el.contains(document.elementFromPoint(box.left + box.width / 2, y)),
      )
    })
    assert.ok(visible, String(control) + ' should be reachable without scrolling')
  }
  assert.ok(
    await drafts.evaluate(
      (el) => el.innerText.includes('Drafts') || getComputedStyle(el, '::after').content.includes('Drafts'),
    ),
  )
  assert.ok(
    await recent(page).evaluate((el) => {
      const stage = el.closest('.desk-stage')
      return el.scrollWidth <= el.clientWidth && stage.scrollWidth <= stage.clientWidth
    }),
  )
}

test('a busy Today keeps draft recovery visible after restart on a short desktop', async (t) => {
  const { page, restart } = await today(t)
  for (let i = 1; i <= 6; i++) {
    const name = 'Riverside gallery planning department ' + i
    await button(nav(page), 'New workspace').click()
    const input = field(nav(page), 'Workspace name')
    await input.fill(name)
    await input.press('Enter')
    await button(nav(page), name).waitFor()
    await button(nav(page), 'Today').click()
    await field(page).waitFor()
  }
  await entry(page)
  for (let i = 1; i <= 4; i++) await unsent(page, message + i)
  const reopened = await restart()
  for (const width of [840, 790, 760, 680]) {
    await reopened.setViewportSize({ width, height: 560 })
    await discoverable(reopened)
  }

  // The older entry has fallen off the three-row preview.
  await button(reopened, 'Drafts').press('Enter')
  const search = reopened.getByRole('combobox', { name: 'Search drafts' })
  await search.fill(title)
  await search.press('Enter')
  const review = reopened.getByRole('dialog', { name: 'Review browser draft' })
  await button(review, 'Reopen draft').press('Enter')
  assert.equal(await field(reopened, 'Open questions').inputValue(), note)
})

test('split panes keep drafts accessible independently of the desktop width', async (t) => {
  const { page } = await today(t)
  await entry(page)
  await unsent(page, message)
  await page.setViewportSize({ width: 1190, height: 650 })
  await button(nav(page), 'Open panes').click()
  await button(page, 'Split right').click()
  await page.locator('[data-workspace-host][data-narrow]').waitFor()
  for (const width of [1190, 790]) {
    await page.setViewportSize({ width, height: 650 })
    await discoverable(page)
  }
  await button(recent(page), 'All drafts').press('Enter')
  // Hold one frame so Tab always lands between Escape and any delayed focus
  // callback. The next frame must not move focus back to the search button.
  await page.evaluate(() => {
    const schedule = window.requestAnimationFrame
    const held = []
    window.requestAnimationFrame = (callback) => held.push(callback)
    window.releaseFrame = () => {
      window.requestAnimationFrame = schedule
      for (const callback of held) callback(performance.now())
    }
  })
  await page.getByRole('combobox', { name: 'Search drafts' }).press('Escape')
  await page.waitForFunction(() => document.activeElement?.textContent.trim() === 'All drafts', null, {
    polling: 10,
  })
  await page.keyboard.press('Tab')
  await page.evaluate(() => window.releaseFrame())
  assert.ok(
    await recent(page)
      .locator(':scope > button')
      .first()
      .evaluate((el) => el === document.activeElement),
  )
  await page.keyboard.press('Enter')
  assert.equal(await field(page).inputValue(), message)
  assert.ok(await field(page).evaluate((el) => el === document.activeElement))
  await button(page, 'Drafts').press('Enter')
  await page.getByRole('option').filter({ hasText: title }).waitFor()
})

test('search finds another window’s saved message without replacing the open text or losing a competing edit', async (t) => {
  const { page, restart } = await today(t)
  const first = 'Cedar needs a budget check.'
  const replacement = 'Maple has a visitor briefing on Thursday.'
  const next = 'Oak needs a translator by Monday.'
  const local = 'Keep my local agenda instead.'
  async function typeIn(tab, text) {
    await field(tab).fill(text)
    await tab
      .locator('.relay-meta')
      .getByText(/Chats stay/)
      .waitFor()
  }
  async function find(tab, mode, query) {
    await button(tab, mode).press('Enter')
    const dialog = tab.getByRole('dialog', { name: mode })
    const search = dialog.getByRole('combobox')
    await search.fill(query)
    await dialog.getByRole('option').filter({ hasText: query }).waitFor()
    assert.equal(await dialog.getByRole('option').count(), 1)
    return search
  }
  await typeIn(page, first)
  const other = await page.context().newPage()
  await other.goto(new URL(page.url()).origin + '/#start')
  await (await find(other, 'Drafts', 'Cedar')).press('Enter')
  assert.equal(await field(other).inputValue(), first)
  await typeIn(other, replacement)
  await (await find(page, 'Drafts', 'Maple')).press('Escape')
  assert.equal(await field(page).inputValue(), first)
  await button(page, 'Open latest').press('Enter')
  assert.equal(await field(page).inputValue(), replacement)
  assert.ok(await field(page).evaluate((element) => element === document.activeElement))
  await typeIn(other, 'Review the Library agenda')
  await (await find(page, 'Search chats', 'Library')).press('Enter')
  assert.equal(await field(page).inputValue(), 'Review the Library agenda')
  await typeIn(other, next)
  await (await find(page, 'Search chats', 'translator')).press('Escape')
  assert.equal(await field(page).inputValue(), 'Review the Library agenda')
  await typeIn(page, local)
  await page.getByText(/separate copy/).waitFor()
  const reopened = await restart()
  for (const [query, text] of [
    ['translator', next],
    ['agenda', local],
  ]) {
    await (await find(reopened, 'Drafts', query)).press('Enter')
    assert.equal(await field(reopened).inputValue(), text)
  }
})

test('search keeps an unsent message separate from its file, even when another window moves the match', async (t) => {
  const { page, restart } = await today(t)
  const file = (site) => '# ' + site + '\nJanuary briefing\n'
  const prompt = (site) => 'Compare the ' + site + ' budget before Friday'
  for (let i = 1; i <= 8; i++) await unsent(page, 'Budget status for department ' + i)
  for (const site of ['Cedar', 'Birch', 'Willow']) {
    await button(page, 'Open file').click()
    const dialog = page.getByRole('dialog', { name: 'Open a draft' })
    await dialog.locator('input[type=file]').setInputFiles({
      name: 'briefing.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from(file(site)),
    })
    await button(dialog, 'Open copy').click()
    await field(page, 'Draft text').waitFor()
    await unsent(page, prompt(site))
  }

  const reopened = await restart()
  const search = reopened.getByRole('combobox', { name: 'Search chats' })
  const results = reopened.getByRole('dialog', { name: 'Search chats' }).getByRole('option')
  const selected = () => search.getAttribute('aria-activedescendant')
  const focused = (control) => control.evaluate((el) => el === document.activeElement)
  await button(reopened, 'Search chats').press('Enter')
  await search.fill('before Friday')
  assert.equal(await results.count(), 3)
  await search.press('ArrowDown')
  const birch = results.filter({ hasText: prompt('Birch') })
  assert.match(await birch.innerText(), /Earlier · 2 of 3/)
  assert.equal(await selected(), await birch.getAttribute('id'))
  await search.press('Enter')
  const draft = field(reopened, 'Draft text')
  await draft.waitFor()
  assert.ok(await focused(field(reopened)), 'Enter should focus the matched message, not its file')
  await reopened.keyboard.type(' please')
  assert.equal(await field(reopened).inputValue(), prompt('Birch') + ' please')
  assert.equal(await draft.inputValue(), file('Birch'))
  await reopened.getByRole('region', { name: 'Working draft' }).getByText('Saved in this chat').waitFor()
  await reopened.keyboard.press('ControlOrMeta+f')
  await search.fill('January briefing')
  await results.filter({ hasText: 'Birch' }).click()
  assert.ok(await focused(draft), 'Choosing the already open matching file should focus its editor')
  await reopened.keyboard.type('Revised ')
  assert.equal(await draft.inputValue(), 'Revised ' + file('Birch'))
  assert.equal(await field(reopened).inputValue(), prompt('Birch') + ' please')
  await reopened.getByRole('region', { name: 'Working draft' }).getByText('Saved in this chat').waitFor()
  await button(reopened, 'New chat').press('Enter')

  const peer = await reopened.context().newPage()
  await peer.goto(new URL(reopened.url()).origin + '/#start')
  await button(peer, 'Drafts').press('Enter')
  await peer.getByRole('combobox', { name: 'Search drafts' }).fill('Birch')
  await peer.getByRole('option').filter({ hasText: 'January briefing' }).click()
  await field(peer, 'Draft text').waitFor()
  await button(reopened, 'Search chats').press('Enter')
  await search.fill('before Friday')
  assert.equal(await selected(), await birch.getAttribute('id'))

  // The same chat still matches, but Enter would now edit a different document.
  const revised = 'Prepare invoices before Friday'
  await field(peer, 'Draft text').fill(revised)
  await peer.getByRole('region', { name: 'Working draft' }).getByText('Saved in this chat').waitFor()
  // Headless windows do not reliably deliver the browser focus event on switching back.
  await reopened.evaluate(() => window.dispatchEvent(new Event('focus')))
  await results.filter({ hasText: revised }).waitFor()
  assert.equal(await selected(), null)
  await search.press('Enter')
  assert.ok(await focused(search))
  await search.press('ArrowDown')
  await search.press('Enter')
  await draft.waitFor()
  assert.ok(await focused(draft))
  assert.equal(await draft.inputValue(), revised)
  assert.equal(await field(reopened).inputValue(), prompt('Birch') + ' please')
})
