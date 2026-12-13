import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

for (const phone of [false, true]) {
  test('keyboard receipt round trip preserves both drafts on ' + (phone ? 'phone' : 'desktop'), async (t) => {
    const app = await chatProject(t, ({ p, ari, scout }) => {
      p.messages.push({
        id: 'review',
        from: ari.id,
        to: scout.id,
        state: 'acted',
        kind: 'message',
        at: 100,
        text: 'Check the release notes',
      })
    })
    if (!app) return
    const { page, button, errors, actions } = app
    const desktop = page.viewportSize()
    const narrow = { width: 390, height: 740 }
    await button('Open Ari conversation').click()
    await page.getByTitle('Thread options').click()
    await page.getByText('Split chats', { exact: true }).click()
    await page
      .getByRole('group', { name: 'Split chats with' })
      .getByRole('button')
      .filter({ hasText: 'Reviewer' })
      .click()
    const pair = page.getByRole('dialog', { name: 'Split chats' })
    const exchange = pair.getByRole('complementary', { name: 'Agent exchange' })
    const choose = (name) =>
      pair.getByRole('group', { name: 'Choose chat' }).getByRole('button', { name, exact: true })
    const editor = (name) => pair.getByRole('textbox', { name: 'Message ' + name, exact: true })
    const drafts = [
      ['Ari', 'Revise the changelog'],
      ['Scout Park', 'Review migration notes'],
    ]
    if (phone) await page.setViewportSize(narrow)
    for (const [name, draft] of drafts) {
      if (phone) await choose(name).press('Enter')
      await editor(name).fill(draft)
    }
    await button('Exchange').press('Enter')
    await page.keyboard.press('ControlOrMeta+f')
    const search = exchange.getByRole('searchbox')
    await search.fill('release notes')
    await search.press('Enter')
    await page
      .getByRole('dialog', { name: 'Message details' })
      .getByText('Check the release notes', { exact: true })
      .waitFor()
    await page.keyboard.press('Escape')
    await exchange.waitFor()
    assert.ok(await search.evaluate((el) => el === document.activeElement), 'return to the receipt search')
    // Side-by-side swapping is available at desktop widths.
    if (phone) await page.setViewportSize(desktop)
    await button('Swap sides').press('Enter')
    assert.equal(await exchange.locator('.pair-entry').getAttribute('data-side'), 'right')
    await button('Expand chat with Ari').press('Enter')
    if (phone) await page.setViewportSize(narrow)
    await button('Exchange').press('Enter')
    await exchange.waitFor()
    assert.ok(await search.evaluate((el) => el === document.activeElement), 'resume the open search')
    assert.equal(await search.inputValue(), 'release notes')
    await page.keyboard.press('Escape')
    await search.waitFor({ state: 'hidden' })
    await page.keyboard.press('Escape')
    await exchange.waitFor({ state: 'hidden' })
    assert.ok(await button('Exchange').evaluate((el) => el === document.activeElement))
    for (const [name, draft] of drafts) {
      if (phone) await choose(name).press('Enter')
      assert.equal(await editor(name).inputValue(), draft)
    }
    assert.deepEqual(actions, [])
    assert.deepEqual(errors, [])
  })
}
