import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { chatProject } from './helpers/chat-project.mjs'

const path = 'src/price list:2.ts'
const paths = ['src/price.ts', path, 'docs/guide.md', '.env', '../outside']
const trigger = '@file:'
const token = (worker) => (worker ? 's' : 'a').repeat(43)
async function setup(t) {
  const app = await chatProject(t, ({ p, ari, scout }) => {
    scout.cwd = '/fixture/review'
    scout.branch = 'review'
    p.messages.push({
      id: 'first',
      kind: 'message',
      text: 'Review',
      from: ari.id,
      to: scout.id,
      at: 5,
      state: 'received',
    })
  })
  if (!app) return
  const { p, page, scout, errors } = app
  const calls = []
  const fixture = { branch: '', calls, hold: undefined, capped: false }
  await page.route('**/api/action', async (route) => {
    const data = route.request().postDataJSON()
    if (data.type !== 'listFiles') return route.fallback()
    calls.push(data)
    const { worker, checkoutId } = data
    if (
      data.project !== p.id ||
      !['', scout.id].includes(worker) ||
      (checkoutId && checkoutId !== token(worker)) ||
      Object.keys(data).some(
        (key) => !['type', 'worker', 'checkoutId', 'query', 'project', 'key'].includes(key),
      )
    )
      errors.push(data)
    const branch = fixture.branch || (worker ? scout.branch : p.branch)
    if (fixture.hold) await fixture.hold.promise
    const files = paths.map((path) => ({ path }))
    await route.fulfill({
      json: {
        result: { branch, checkoutId: token(worker), files, total: files.length, truncated: fixture.capped },
      },
    })
  })
  t.after(() => assert.deepEqual(errors, []))
  const input = (name) => page.getByRole('textbox', { name: 'Message ' + name, exact: true })
  const list = page.getByRole('listbox', { name: 'File paths' })
  const option = (name) => list.getByRole('option', { name, exact: true })
  return { ...app, fixture, input, list, option }
}

test('a typed path picker inserts literal paths at the caret without sending or reading source', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, p, button, input, fixture, list, option, actions } = app
  await button('Open Ari conversation').click()
  const draft = input('Ari')
  const key = createHash('sha256')
    .update(JSON.stringify([p.id, false, p.cwd, '', p.cwd, p.branch, null]))
    .digest('hex')
  await page.evaluate(
    ([key, path]) => localStorage.setItem('relay:files:pins:v1:' + key, JSON.stringify([path])),
    [key, path],
  )
  await button('Insert file path').click()
  await option(path).waitFor()
  assert.equal(await draft.inputValue(), trigger)
  assert.equal(await option(path).getAttribute('aria-selected'), 'true')
  assert.equal(await list.getByRole('option').count(), 3)
  await draft.pressSequentially('price')
  await option(path).waitFor()
  assert.equal(await list.getByRole('option').count(), 2)
  assert.equal(fixture.calls.length, 1)
  await draft.press('ArrowDown')
  await draft.press('Tab')
  assert.equal(await draft.inputValue(), 'src/price.ts')
  assert.equal(await list.count(), 0)
  await draft.fill('Look at  today')
  await draft.evaluate((el) => el.setSelectionRange(8, 8))
  await draft.pressSequentially('@file:price')
  await option(path).waitFor()
  await draft.press('Enter')
  assert.equal(await draft.inputValue(), 'Look at ' + path + ' today')
  assert.equal(await draft.evaluate((el) => el.selectionStart), 8 + path.length)
  assert.equal(await draft.evaluate((el) => el === document.activeElement), true)
  assert.deepEqual(
    fixture.calls.map((c) => c.query),
    ['', 'price'],
  )
  await draft.fill('')
  await page.setViewportSize({ width: 320, height: 600 })
  fixture.capped = true
  await button('Insert file path').waitFor()
  await draft.pressSequentially(trigger)
  await option(path).waitFor()
  const popup = page.locator('.rd-path-popup')
  assert.ok(await popup.evaluate((el) => el.scrollWidth <= el.clientWidth))
  const bounds = await popup.boundingBox()
  assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= 320)
  await draft.pressSequentially('guide')
  await option('docs/guide.md').click()
  assert.equal(await draft.inputValue(), 'docs/guide.md')
  assert.equal(fixture.calls.at(-1).checkoutId, token(''))
  fixture.capped = false
  assert.deepEqual(actions, [])
  await page.setViewportSize({ width: 1320, height: 820 })

  await draft.fill('')
  await draft.pressSequentially('Review @file:missing')
  await page.getByText('No matching files.').waitFor()
  await draft.press('Enter')
  await draft.press('ControlOrMeta+Enter')
  await draft.press('Escape')
  assert.equal(await draft.inputValue(), 'Review @file:missing')
  assert.deepEqual(actions, [])
  const count = fixture.calls.length
  await draft.fill('')
  await draft.pressSequentially('mail name@file:example @ignored ')
  await draft.fill('@file:restored')
  await button('Close').click()
  await button('Open Ari conversation').click()
  assert.equal(await draft.inputValue(), '@file:restored')
  await draft.pressSequentially('x')
  await draft.fill('/ask Scout Park: ')
  await draft.pressSequentially('@file:guide')
  await page.getByRole('listbox', { name: 'Teammates' }).waitFor()
  await draft.press('Escape')
  // Paste and IME edits are ordinary draft edits even when they form a trigger.
  await draft.fill('')
  await draft.evaluate((el) => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
    for (const [inputType, isComposing] of [
      ['insertFromPaste', false],
      ['insertCompositionText', true],
    ]) {
      set.call(el, '@file:')
      el.dispatchEvent(new InputEvent('input', { bubbles: true, data: '@file:', inputType, isComposing }))
    }
    el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', isComposing: true }))
  })
  await page.waitForTimeout(280)
  assert.equal(await list.count(), 0)
  assert.equal(fixture.calls.length, count)
  assert.deepEqual(actions, [])
  await draft.fill('Ask me@example.org about @normal')
  await draft.press('Shift+Enter')
  await draft.pressSequentially('Next')
  await draft.press('Enter')
  await draft.and(page.locator(':placeholder-shown')).waitFor()
  assert.deepEqual(
    actions.map(({ type, worker, title }) => ({ type, worker, title })),
    [{ type: 'task', worker: app.ari.id, title: 'Ask me@example.org about @normal\nNext' }],
  )
})

test('split file pickers cancel on blur, changed drafts or checkout, including delayed listings', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, p, ari, scout, button, publish, input, fixture, list, option, actions } = app
  const map = page.locator('.team-map')
  await map.getByRole('button', { name: 'Messages', exact: true }).click()
  await map.locator('.team-map-link').click()
  await button('Split chats').click()
  const left = input(ari.name)
  const right = input(scout.name)
  await left.pressSequentially('Read @file:price')
  await right.fill('Scout draft')
  await page.waitForTimeout(280)
  assert.deepEqual(fixture.calls, [])
  await right.pressSequentially(' @file:guide')
  await option('docs/guide.md').waitFor()
  assert.equal(fixture.calls.length, 1)
  assert.equal(fixture.calls[0].worker, scout.id)
  await right.press('Enter')
  assert.equal(await right.inputValue(), 'Scout draft docs/guide.md')
  assert.equal(await left.inputValue(), 'Read @file:price')
  await left.fill('')
  fixture.branch = 'switched'
  await left.pressSequentially(trigger)
  await page.getByText('Checkout changed. Reopen the picker.').waitFor()
  assert.equal(await list.getByRole('option').count(), 0)
  await left.press('Escape')
  fixture.branch = ''
  await left.fill('')
  await left.pressSequentially(trigger)
  await option(path).waitFor()
  await page.evaluate(
    (key) => {
      const raw = localStorage.getItem(key)
      const prefix = raw.slice(0, raw.indexOf('{'))
      const replacement = { ...JSON.parse(raw.slice(prefix.length)), key: 'newer' }
      localStorage.setItem(key, prefix + JSON.stringify(replacement))
      window.dispatchEvent(new StorageEvent('storage', { key }))
    },
    'relay:draft:' + p.id + ':' + ari.id,
  )
  await list.waitFor({ state: 'hidden' })
  assert.equal(await left.inputValue(), trigger)

  // A different tab can replace the draft before its storage event arrives.
  await left.fill('')
  await left.pressSequentially('@file:guide')
  await option('docs/guide.md').waitFor()
  const key = 'relay:draft:' + p.id + ':' + ari.id
  await page.evaluate((key) => {
    const raw = localStorage.getItem(key)
    const prefix = raw.slice(0, raw.indexOf('{'))
    const replacement = { ...JSON.parse(raw.slice(prefix.length)), key: 'other-tab', text: 'Other tab' }
    localStorage.setItem(key, prefix + JSON.stringify(replacement))
  }, key)
  await option('docs/guide.md').click()
  await page.evaluate((key) => window.dispatchEvent(new StorageEvent('storage', { key })), key)
  assert.equal(await left.inputValue(), 'Other tab')

  fixture.hold = Promise.withResolvers()
  await right.fill('')
  const request = page.waitForRequest((r) => r.url().endsWith('/api/action'))
  await right.pressSequentially('@file:price')
  await request
  await left.focus()
  fixture.hold.resolve()
  await list.waitFor({ state: 'hidden' })
  assert.equal(await right.inputValue(), '@file:price')
  assert.equal(await left.evaluate((el) => el === document.activeElement), true)
  await left.fill('')
  await left.pressSequentially(trigger)
  await option(path).waitFor()
  await left.press('ArrowLeft')
  await list.waitFor({ state: 'hidden' })
  await left.fill('')
  await left.pressSequentially(trigger)
  await option(path).waitFor()
  ari.cwd = '/fixture/replaced'
  ari.branch = 'replacement'
  await publish()
  await list.waitFor({ state: 'hidden' })
  assert.equal(await left.inputValue(), trigger)
  assert.deepEqual(actions, [])
})
