// Production UI, offline snapshots and captured requests. No provider.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

test('thread peer commands bind exact recipients and open an editable review before sending', async (t) => {
  const app = await chatProject(t)
  if (!app) return
  const { page, p, ari, scout, first, second, actions, errors, publish, button } = app
  const input = page.getByRole('textbox', { name: 'Message Ari', exact: true })
  const menu = page.getByRole('listbox', { name: 'Teammates' })
  const selected = menu.getByRole('option', { selected: true })
  const target = page.getByRole('combobox', { name: 'To', exact: true })
  const review = async (to, kind, text) => {
    await page.getByRole('heading', { name: 'New ' + kind, exact: true }).waitFor()
    assert.equal(await page.getByRole('combobox', { name: 'From', exact: true }).inputValue(), ari.id)
    assert.equal(await target.inputValue(), to.id)
    const label = kind === 'handoff' ? 'Result' : kind === 'question' ? 'Question' : 'Message'
    assert.equal(await page.getByRole('textbox', { name: label, exact: true }).inputValue(), text)
    await page.getByText('This will be sent on behalf of Ari.').waitFor()
  }
  await button('Open Ari conversation').press('Enter')
  await button('Thread commands').click()
  const root = page.getByRole('listbox', { name: 'Thread commands' })
  await root.getByRole('option').filter({ hasText: '/ask' }).click()
  await menu.waitFor()
  assert.equal(await input.inputValue(), '/ask ')
  assert.equal(await menu.getByRole('option').count(), 3)
  assert.ok(await input.evaluate((el) => document.activeElement === el))
  await page.setViewportSize({ width: 320, height: 568 })
  await input.fill('/ask @Morgan: Which build?')
  assert.equal(await menu.getByRole('option').count(), 2)
  assert.ok(await button('Open command').isDisabled())
  await input.press('Enter')
  await input.press('ArrowUp')
  assert.match(await selected.innerText(), /Morgan · 222222/)
  assert.equal(await selected.getAttribute('id'), await input.getAttribute('aria-activedescendant'))
  assert.ok(
    await menu.evaluate((el) => {
      const box = el.parentElement.getBoundingClientRect()
      return (
        box.x >= 0 &&
        box.right <= innerWidth &&
        box.y >= 0 &&
        box.bottom <= innerHeight &&
        el.scrollWidth <= el.clientWidth + 1
      )
    }),
  )
  p.workers.reverse()
  await publish()
  await input.press('End')
  await input.pressSequentially(' Please confirm.')
  assert.match(await selected.innerText(), /Morgan · 222222/)
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  await input.dispatchEvent('keydown', { key: 'Escape', isComposing: true })
  await menu.waitFor()
  await input.press('Enter')
  await review(second, 'question', 'Which build? Please confirm.')
  await button('Cancel').click()
  assert.equal(await input.inputValue(), '/ask @Morgan: Which build? Please confirm.')
  await page.setViewportSize({ width: 1320, height: 820 })
  const draft = '/handoff Scout Park: Green build\nSee src/api.ts:40.'
  await input.fill(draft)
  await menu.getByRole('option', { name: /Scout Park/ }).click()
  await review(scout, 'handoff', 'Green build\nSee src/api.ts:40.')
  await button('Message').click()
  await button('Handoff').click()
  await review(scout, 'handoff', 'Green build\nSee src/api.ts:40.')
  await button('Cancel').click()
  assert.equal(await input.inputValue(), draft)
  await input.fill('/tell Scout: Ready')
  await selected.waitFor()
  scout.id = 'replacement'
  await publish()
  await page.getByText('Teammate changed. Choose again.').waitFor()
  await input.press('Enter')
  await input.pressSequentially(' now')
  await input.press('Enter')
  assert.equal(await selected.count(), 0)
  await input.press('ArrowDown')
  await input.press('Enter')
  await review(scout, 'message', 'Ready now')
  scout.archived = true
  await publish()
  await page.getByText('Choose an available recipient.').waitFor()
  assert.ok(await button('Send message').isDisabled())
  assert.equal(await target.inputValue(), scout.id)
  await button('Cancel').click()
  await input.fill('/ask Missing: Hello')
  await input.press('Enter')
  await page.getByText('No matching teammate.').waitFor()
  await input.press('Escape')
  assert.equal(await menu.count(), 0)
  assert.equal(await input.inputValue(), '/ask Missing: Hello')
  await input.fill('/ask/src/notes.md')
  assert.equal(await menu.count(), 0)
  assert.ok(await button('Send').isVisible())
  assert.deepEqual(actions, [])

  scout.archived = false
  await publish()
  await input.fill('/tell Scout: On the way')
  await input.press('Enter')
  await review(scout, 'message', 'On the way')
  assert.deepEqual(actions, [])
  await button('Send message').click()
  await page.getByText('On the way', { exact: true }).first().waitFor()
  assert.deepEqual(
    actions.map(({ type, from, to, text, kind, exactAddress }) => ({
      type,
      from,
      to,
      text,
      kind,
      exactAddress,
    })),
    [
      {
        type: 'message',
        from: ari.id,
        to: scout.id,
        text: 'On the way',
        kind: 'message',
        exactAddress: true,
      },
    ],
  )
  const storage = 'relay:draft:' + p.id + ':' + ari.id
  await page.waitForFunction((key) => !localStorage.getItem(key), storage)
  await button('Back').click()
  assert.equal(await input.inputValue(), '')

  // Identical command text from a different tab must not inherit the selection.
  const replace = (key) =>
    page.evaluate(
      ({ storage, key }) => {
        const raw = localStorage.getItem(storage)
        const start = raw.indexOf('{')
        const copy = raw.slice(0, start) + JSON.stringify({ ...JSON.parse(raw.slice(start)), key })
        localStorage.setItem(storage, copy)
        window.dispatchEvent(new StorageEvent('storage', { key: storage, newValue: copy }))
        return copy
      },
      { storage, key },
    )
  await input.fill('/tell Scout: See the log')
  await selected.waitFor()
  await replace('elsewhere')
  await selected.waitFor({ state: 'hidden' })
  await input.press('Enter')
  assert.equal(await menu.count(), 1)
  await input.press('ArrowDown')
  await input.press('Enter')
  await review(scout, 'message', 'See the log')
  const newer = await replace('newer')
  assert.equal(actions.length, 1)
  await button('Send message').click()
  await page.getByText('See the log', { exact: true }).first().waitFor()
  assert.equal(actions.length, 2)
  assert.equal(await page.evaluate((key) => localStorage.getItem(key), storage), newer)
  assert.deepEqual(errors, [])
})
