// Exercise native key repeat against the production UI and an offline, scripted project.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

async function review(t, kind) {
  const app = await chatProject(t, ({ scout }) => {
    scout.branch = 'review/form'
    scout.cwd = '/fixture/review'
  })
  if (!app) return
  const { page, button, errors } = app
  t.after(() => assert.deepEqual(errors, []))
  await button('Open Scout Park conversation').click()
  const editor = page.getByRole('textbox', { name: 'Message Scout Park', exact: true })
  const command = kind === 'Handoff' ? '/handoff' : '/ask'
  await editor.fill(command + ' Ari: Review the form.')
  await editor.press('Enter')
  const tab = button(kind)
  const draft = page.getByRole('textbox', { name: kind === 'Handoff' ? 'Result' : 'Question', exact: true })
  assert.equal(await draft.inputValue(), 'Review the form.')
  await draft.fill('Check the form labels.')
  const remaining = page.getByRole('textbox', { name: 'Remaining work' })
  if (kind === 'Handoff') await remaining.fill('Check keyboard navigation.')
  const rule = button('Rule')
  await rule.press('Enter')
  await rule.and(page.locator(':focus')).waitFor()
  await tab.press('Space')
  await tab.and(page.locator(':focus')).waitFor()
  assert.equal(await draft.inputValue(), 'Check the form labels.')
  if (kind === 'Handoff') assert.equal(await remaining.inputValue(), 'Check keyboard navigation.')
  return app
}

test('holding Enter to insert a file keeps the handoff in review', async (t) => {
  const app = await review(t, 'Handoff')
  if (!app) return
  const { page, actions, button } = app
  await page.route('**/api/action', (route) => {
    if (route.request().postDataJSON().type !== 'listFiles') return route.fallback()
    return route.fulfill({
      json: {
        result: {
          checkoutId: 'x'.repeat(43),
          branch: 'review/form',
          files: [{ path: 'form.ts' }],
          truncated: false,
        },
      },
    })
  })
  await button('Find file').press('Enter')
  await button('Add path · form.ts').waitFor()
  await page.keyboard.down('Enter')
  const files = page.getByRole('textbox', { name: 'Relevant files' })
  await files.and(page.locator(':focus')).waitFor()
  await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  await page.keyboard.press('Tab')
  assert.deepEqual(actions, [])
  assert.equal(await files.inputValue(), 'form.ts')
  await button('Send handoff').press('Enter')
  await page.getByRole('heading', { name: 'Handoff', exact: true }).waitFor()
  assert.equal(actions.length, 1)
  assert.equal(actions[0].files, 'form.ts')
  assert.equal(actions[0].remaining, 'Check keyboard navigation.')
})

test('holding Escape to leave question templates keeps the addressed draft open', async (t) => {
  const app = await review(t, 'Question')
  if (!app) return
  const { page, actions, button, second } = app
  const to = page.getByRole('combobox', { name: 'To', exact: true })
  // Ari is followed by two agents named Morgan. Choose the second by keyboard.
  await to.press('m')
  await to.press('m')
  assert.equal(await to.inputValue(), second.id)
  await button('Templates').press('Space')
  await page.keyboard.down('Escape')
  await button('Templates').and(page.locator(':focus')).waitFor()
  await page.keyboard.down('Escape')
  await page.keyboard.up('Escape')
  await button('Templates').and(page.locator(':focus')).waitFor()
  assert.deepEqual(actions, [])
  assert.equal(await to.inputValue(), second.id)
  await button('Send question').press('Space')
  await page.getByRole('heading', { name: 'Question', exact: true }).waitFor()
  assert.equal(actions.length, 1)
  assert.equal(actions[0].to, second.id)
  assert.equal(actions[0].text, 'Check the form labels.')
})
