import assert from 'node:assert/strict'
import test from 'node:test'
import { start } from './helpers/team-project.mjs'

for (const duplicate of [true, false]) {
  const label = duplicate ? 'Agent name' : 'Role or purpose'
  test('keyboard guidance finds the hidden ' + label + ' and preserves draft edits', async (t) => {
    const app = await start(t)
    if (!app) return
    const { page, button, dialog, form, click, actions, errors } = app
    await button('More actions', form).click()
    await button('Team templates', form).click()
    await dialog.getByTitle('Feature squad', { exact: true }).click()
    await click('Duplicate')
    await dialog.getByLabel('Custom instructions').fill('Keep this instruction')
    await click('Rio')
    await dialog.getByLabel('Note to recipient').first().fill('Keep this note')
    const field = dialog.getByLabel(label, { exact: true })
    await field.fill(duplicate ? 'luna' : '')
    await page.setViewportSize({ width: 320, height: 640 })
    const selection = dialog.getByLabel('Agent to edit')
    await selection.selectOption('0')
    const save = button('Save team', dialog)
    assert.ok(await save.isDisabled())
    const fix = button('Edit agent 2 ' + (duplicate ? 'name' : 'purpose'), dialog)
    await button('Cancel', dialog).focus()
    await page.keyboard.press('Shift+Tab')
    assert.ok(await fix.evaluate((el) => el === document.activeElement))
    await page.keyboard.press('Enter')
    assert.equal(await selection.inputValue(), '1')
    assert.ok(await field.evaluate((el) => el === document.activeElement))
    const value = duplicate ? 'Mira' : 'Review the release'
    await field.fill(value)
    await save.click()
    await dialog.getByText('Team template saved.').waitFor()
    const [saved] = await page.evaluate(() => JSON.parse(localStorage.getItem('relay:teams:v1')))
    assert.equal(saved.members[0].instructions, 'Keep this instruction')
    assert.equal(saved.members[1][duplicate ? 'name' : 'role'], value)
    assert.equal(saved.rules[0].note, 'Keep this note')
    assert.deepEqual(actions, [])
    assert.deepEqual(errors, [])
  })
}
