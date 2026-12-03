// The real workspace runs offline with scripted snapshots and recorded actions.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

async function setup(t, configure) {
  const app = await chatProject(t, configure)
  if (!app) return
  const { page, button, errors } = app
  t.after(() => assert.deepEqual(errors, []))
  const dialog = page.getByRole('dialog')
  await button('Connect from Ari').dragTo(button('Focus Scout Park'))
  await dialog.getByRole('button', { name: 'Rule', exact: true }).click()
  const summary = dialog.getByRole('region', { name: 'Rule summary' })
  await summary.waitFor()
  return { ...app, dialog, summary }
}

test('the summary reflects the reviewed batch and survives an incomplete save receipt', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, dialog, summary, button, actions, ari, scout, second } = app
  assert.deepEqual(await summary.locator('.rule-pair strong').allInnerTexts(), ['Ari', 'Scout Park'])
  const initial = await summary.innerText()
  assert.match(initial, /Each time Ari completes a task/)
  assert.match(initial, /Task title only/)
  assert.match(initial, /With Scout Park’s next assignment/)
  assert.match(initial, /Saving sends no message/)
  assert.match(initial, /work in progress.*approval/)
  assert.ok(await button('Save rule').isEnabled())

  await summary.getByText('Add recipients', { exact: true }).press('Enter')
  await summary.getByLabel('Also notify Morgan · 222222').check()
  await summary.locator('summary').press('Enter')
  assert.match(await summary.innerText(), /Also notify Morgan · 222222/)
  assert.match(await summary.innerText(), /With each recipient’s next assignment/)

  const note = dialog.getByLabel('Note to recipient (optional)')
  await note.fill('   ')
  assert.match(await summary.innerText(), /Task title only/)
  await note.fill('  Check the buttons.  ')
  assert.match(await summary.innerText(), /Task title and your note/)
  await dialog.getByLabel('Only matching task titles').check()
  const save = button('Save 2 rules')
  assert.ok(await save.isDisabled())
  assert.match(await summary.innerText(), /Enter a valid title phrase/)
  const filter = dialog.getByLabel('Title contains')
  await filter.fill('  Checkout  ')
  await dialog.getByLabel(/Include the final report/).check()
  await dialog.getByRole('combobox', { name: 'Delivery', exact: true }).selectOption('now')
  const edited = await summary.innerText()
  assert.match(edited, /Each time Ari completes a task with “Checkout” in the title/)
  assert.match(edited, /your note.*final report/)
  assert.match(edited, /As soon as possible/)
  assert.doesNotMatch(edited, /Check the buttons/)
  await page.setViewportSize({ width: 320, height: 568 })
  await filter.fill('x'.repeat(100))
  assert.ok(await summary.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await filter.fill('  Checkout  ')
  await dialog.getByText('Preview message', { exact: true }).press('Enter')
  const preview = dialog.getByRole('region', { name: 'Message preview' })
  await preview.waitFor()
  assert.match(await preview.innerText(), /Check the buttons\.[\s\S]*Report/)
  assert.match(await dialog.innerText(), /Shares final reports · May start 2 turns/)
  assert.deepEqual(actions, [])
  // The recorder returns one ID, which cannot confirm a two-rule batch.
  await save.click()
  await page.getByText(/saved rule receipt does not match/).waitFor()
  assert.equal(await summary.innerText(), edited)
  assert.ok(await save.isEnabled())
  assert.deepEqual(
    actions.map((a) => a.type),
    ['createCompletionRules'],
  )
  const { rules } = actions[0]
  assert.deepEqual(
    rules.map((r) => r.to),
    [scout.id, second.id],
  )
  for (const rule of rules) {
    assert.equal(rule.from, ari.id)
    assert.equal(rule.titleContains, 'Checkout')
    assert.equal(rule.note, 'Check the buttons.')
    assert.equal(rule.includeResult, true)
    assert.equal(rule.defer, false)
  }
})

test('a paused rule shows its saved options and withdraws the summary if the direction changes', async (t) => {
  const app = await setup(t, ({ p, ari, scout }) => {
    p.completionRules = [
      {
        id: 'saved',
        from: ari.id,
        to: scout.id,
        fromAccount: 'default',
        toAccount: 'default',
        paused: true,
        note: '',
        includeResult: true,
        defer: false,
        titleContains: 'Login',
      },
    ]
  })
  if (!app) return
  const { dialog, summary, p, publish, button, actions } = app
  const saved = await summary.innerText()
  assert.match(saved, /Paused · As soon as possible/)
  assert.match(saved, /final report/)
  assert.match(saved, /“Login”/)
  assert.doesNotMatch(saved, /your note/)
  await dialog.getByLabel('Pause future updates').uncheck()
  assert.doesNotMatch(await summary.innerText(), /Paused/)
  const resume = button('Resume rule')
  assert.ok(await resume.isEnabled())
  p.completionRules[0].id = 'changed'
  await publish()
  await summary.getByRole('alert').waitFor()
  assert.doesNotMatch(await summary.innerText(), /As soon as possible|“Login”/)
  assert.ok(await resume.isDisabled())
  assert.deepEqual(actions, [])
})
