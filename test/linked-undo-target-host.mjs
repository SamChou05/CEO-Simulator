import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { button } from './helpers/loopback-host.mjs'
import { relayServer } from './helpers/relay-server.mjs'

const csv = `id,kind,title,body,date,owner,status
a,task,Confirm booking,Juniper conference,2027-05-01,Maya,Pending
b,task,Confirm booking,Cedar conference,2027-05-02,Otis,Pending
c,task,Reserve tickets,Unrelated notes,2027-05-03,Ivy,Pending`
const payment = 'Supplier confirmed the deposit.\nPrivate payment instructions.'
const row = (page, owner) => page.locator('.lk-item').filter({ hasText: owner })
const editor = (page) => page.getByRole('dialog', { name: 'Record details' })
const notes = (page) => editor(page).getByRole('textbox', { name: 'Notes', exact: true })
const saved = (page) => editor(page).getByText('Draft on this device').waitFor()
const undo = (page) => button(page, 'Undo last change')
const preview = (page) => page.getByRole('region', { name: 'Changes to undo' })
const confirm = (page) => button(page, 'Confirm undo')
const click = (page, name) => button(page, name).click()
const copy = (page, title) => page.locator('.lk-canvas .lk-edits button').filter({ hasText: title })

async function fixture(t) {
  const relay = relayServer('linked-undo', { built: true })
  let context
  t.after(() => relay.cleanup(context))
  const url = await relay.start()
  const requests = []
  async function launch() {
    context = await chromium.launchPersistentContext(join(relay.home, 'profile'), {
      viewport: { width: 940, height: 620 },
    })
    context.setDefaultTimeout(6500)
    await context.route('**/*', (route) => {
      const request = route.request()
      if (!request.url().startsWith(url + '/')) return route.abort()
      if (!request.url().endsWith('/linked-assist')) return route.continue()
      const body = request.postDataJSON()
      requests.push(body)
      const [{ id, revision, date }] = body.items
      return route.fulfill({
        json: {
          result: {
            answer: 'Move the booking to May 8.',
            citations: [{ id, revision, quote: date }],
            changes: [{ id, revision, patch: { date: '2027-05-08' }, reason: 'One week later.' }],
          },
        },
      })
    })
  }
  async function visit(create = false) {
    const page = await context.newPage()
    await page.goto(url + '/#start')
    if (create) {
      await click(page, 'Import a plan')
      await page.getByLabel('Choose plan files').setInputFiles({
        name: 'Orchid.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from(csv),
      })
      await click(page, 'Create workspace')
    } else {
      await page.getByRole('combobox', { name: 'Open linked workspace' }).selectOption({ label: 'Orchid' })
    }
    await row(page, 'Maya').waitFor()
    return page
  }
  async function restart() {
    await context.close()
    await relay.stop()
    await relay.start()
    await launch()
    return visit()
  }
  await launch()
  return { a: await visit(true), b: await visit(), restart, requests }
}

async function save(page) {
  await saved(page)
  await click(page, 'Save changes')
  await editor(page).waitFor({ state: 'hidden' })
}

async function inspect(page) {
  await undo(page).click()
  await preview(page).waitFor()
  assert.ok(await button(page, 'Cancel').evaluate((el) => el === document.activeElement))
  return preview(page).getByRole('heading').innerText()
}

test('Undo identifies a peer’s same-title edit after restart and protects both unfinished drafts', async (t) => {
  const { a, b, restart, requests } = await fixture(t)
  await a.getByRole('checkbox', { name: /Include Maya .*Confirm booking/ }).check()
  await a.getByRole('textbox', { name: 'Ask about this workspace' }).fill('Delay by a week')
  await click(a, 'Ask Relay')
  await a.getByRole('checkbox', { name: /Apply changes to Maya .*Confirm booking/ }).check()
  await click(a, 'Apply selected')
  await row(a, 'Maya').getByText('2027-05-08').waitFor()
  await row(b, 'Maya').getByText('2027-05-08').waitFor()
  const first = await inspect(a)
  assert.match(first, /Maya · Orchid.csv · Line 2 · Confirm booking #/)
  assert.deepEqual(await preview(a).locator('dt').allTextContents(), ['Date'])
  assert.deepEqual(await preview(a).locator('dd span').allTextContents(), ['2027-05-08', '2027-05-01'])

  await row(b, 'Otis').click()
  await notes(b).fill(payment)
  await save(b)
  await a.getByText(/workspace changed after you opened Undo/).waitFor()
  assert.equal(await confirm(a).count(), 0)
  assert.doesNotMatch(await a.locator('body').innerText(), /Private payment|Cedar conference/)
  const second = await inspect(a)
  assert.match(second, /Otis · Orchid.csv · Line 3 · Confirm booking #/)
  assert.notEqual(second.split('#').at(-1), first.split('#').at(-1))
  assert.deepEqual(await preview(a).locator('dt').allTextContents(), ['Notes'])
  assert.deepEqual(await preview(a).locator('dd span').allTextContents(), [payment, 'Cedar conference'])
  await click(a, 'Cancel')
  assert.doesNotMatch(await a.locator('body').innerText(), /Private payment|Cedar conference/)
  for (const owner of ['Otis', 'Ivy']) {
    await row(b, owner).click()
    await notes(b).fill('Unfinished ' + owner)
    await saved(b)
    await click(b, 'Close record')
  }
  const page = await restart()
  assert.equal(await preview(page).count(), 0)
  assert.equal(await inspect(page), second)
  await confirm(page).click()
  await page.getByText(/Undo is blocked by an unfinished draft/).waitFor()
  await copy(page, 'Confirm booking').click()
  assert.equal(await notes(page).inputValue(), 'Unfinished Otis')
  await click(page, 'Discard draft')
  await click(page, 'Discard changes')
  await confirm(page).click()
  await page.getByText('Last change undone.').waitFor()
  await row(page, 'Maya').getByText('2027-05-08').waitFor()
  await row(page, 'Otis').click()
  assert.equal(await notes(page).inputValue(), 'Cedar conference')
  await click(page, 'Close record')
  await copy(page, 'Reserve tickets').click()
  assert.equal(await notes(page).inputValue(), 'Unfinished Ivy')
  assert.equal(requests.length, 1)
  assert.deepEqual(
    requests[0].items.map((item) => item.owner),
    ['Maya'],
  )
})

test('Undo distinguishes both sides of a rename and Escape restores focus in the same view', async (t) => {
  const { a, requests } = await fixture(t)
  await click(a, 'Tasks')
  await row(a, 'Otis').click()
  await editor(a).getByRole('textbox', { name: 'Title' }).fill('Reserve tickets')
  await editor(a).getByRole('textbox', { name: 'Owner' }).fill('Zara')
  await save(a)
  const title = await inspect(a)
  assert.match(title, /Zara · Orchid.csv · Line 3 · Reserve tickets #/)
  await preview(a)
    .getByText(/Otis · Orchid.csv · Line 3 · Confirm booking/)
    .waitFor()
  assert.deepEqual(await preview(a).locator('dt').allTextContents(), ['Title', 'Owner'])
  assert.deepEqual(await preview(a).locator('dd span').allTextContents(), [
    'Reserve tickets',
    'Confirm booking',
    'Zara',
    'Otis',
  ])
  await a.keyboard.press('Escape')
  await preview(a).waitFor({ state: 'hidden' })
  assert.ok(await undo(a).evaluate((el) => el === document.activeElement))
  assert.equal(await button(a, 'Tasks').getAttribute('aria-pressed'), 'true')
  assert.equal(await inspect(a), title)
  await confirm(a).click()
  await row(a, 'Otis').getByText('Confirm booking').waitFor()
  assert.deepEqual(requests, [])
})

test('missed window notifications cannot silently replace an Undo target before or during review', async (t) => {
  const { a, b, restart, requests } = await fixture(t)
  await row(a, 'Maya').click()
  await notes(a).fill('Maya saved')
  await save(a)
  await undo(b).and(b.locator(':enabled')).waitFor()
  // Simulate a missed notification, leaving all shared storage intact.
  await b.evaluate(() => {
    const post = BroadcastChannel.prototype.postMessage
    BroadcastChannel.prototype.postMessage = function (value) {
      if (this.name !== 'relay:linked') return post.call(this, value)
    }
  })
  await row(b, 'Otis').click()
  await notes(b).fill(payment)
  await save(b)
  await undo(a).click()
  await a.getByText(/workspace changed.*latest change/i).waitFor()
  assert.equal(await confirm(a).count(), 0)
  assert.match(await inspect(a), /Otis/)
  await row(b, 'Ivy').click()
  await notes(b).fill('Ivy saved')
  await save(b)
  await confirm(a).click()
  await confirm(a).waitFor({ state: 'hidden' })
  await a.getByText(/workspace changed after you opened Undo/).waitFor()
  const page = await restart()
  assert.match(await inspect(page), /Reserve tickets/)
  await click(page, 'Cancel')
  for (const [owner, value] of [
    ['Maya', 'Maya saved'],
    ['Otis', payment],
    ['Ivy', 'Ivy saved'],
  ]) {
    await row(page, owner).click()
    assert.equal(await notes(page).inputValue(), value)
    await click(page, 'Close record')
  }
  assert.deepEqual(requests, [])
})
