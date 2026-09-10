import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

test('move preview shows only current assignment text and exact decision versions on Reassign and Edit', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 568 })
  await page.locator('.shade').evaluate((el) => (el.className = 'shade panel-task'))
  const task = {
    id: 'task',
    worker: 'source',
    status: 'queued',
    at: 2,
    assignmentVersion: 'v1',
    title: 'Publish SDK notes',
    context: 'Keep  spacing\n<literal> ' + 'x'.repeat(500),
    expected: 'An example',
    files: 'src/api, README.md',
    deps: ['prior'],
    decisionRefs: [{ id: 'sdk', revision: 2 }],
    evidence: { kind: 'files', text: 'private reference', edited: false },
  }
  const source = { id: 'source', name: 'Ada', role: 'Writer', skin: 0, chat: [], missionVersion: 'v1' }
  const target = { ...source, id: 'target', name: 'Ben', cwd: '/repo-two', branch: 'docs' }
  const pin = {
    id: 'sdk',
    revision: 2,
    text: 'Keep  v1\ncompatible.',
    decision: true,
    at: 1,
    history: [{ revision: 1, at: 0, text: 'private history' }],
  }
  const other = { id: 'docs', decision: true, text: 'Document beta.', at: 1 }
  const p = {
    id: 'fixture',
    cwd: '/repo',
    branch: 'main',
    name: 'Fixture',
    workers: [source, target],
    tasks: [
      task,
      { ...task, id: 'prior', title: 'Prior', deps: [], status: 'completed', result: 'private result' },
    ],
    messages: [],
    issues: [],
    events: [],
  }
  const show = (notes) =>
    page.evaluate(
      (args) => window.show(args),
      [
        { ...p, notes },
        { kind: 'task', id: task.id },
        { online: true, signedIn: true },
      ],
    )
  const preview = page.locator('.rd-move-contents')
  const toggle = preview.locator('summary')
  const body = preview.getByRole('region', { name: 'Assignment text' })
  const text = () => body.locator('p').allTextContents()
  const saved = [task.title, task.context, task.expected, task.files]
  const button = (name) => page.getByRole('button', { name, exact: true })
  await show([pin, other])
  await button('Reassign').click()
  await page.getByRole('combobox', { name: 'Reassign to' }).selectOption(target.id)
  await toggle.waitFor()
  assert.equal(await body.isVisible(), false)
  await toggle.press('Enter')
  assert.deepEqual(await text(), [...saved, pin.text])
  assert.equal(await body.locator('a, input, textarea, button').count(), 0)
  assert.ok(
    await body.evaluate((el) => el.clientWidth >= el.scrollWidth && el.clientHeight < el.scrollHeight),
  )
  await page.keyboard.press('Tab')
  assert.ok(await body.evaluate((el) => el === document.activeElement))
  await page.keyboard.press('End')
  await page.waitForFunction(() => document.activeElement.scrollTop > 0)

  for (const [notes, warning] of [
    [[{ ...pin, revision: 3, text: 'private replacement' }], 'Changed · current v3'],
    [[{ ...pin, withdrawn: true }], 'Withdrawn'],
    [[pin, pin], 'Missing or unavailable'],
    [[{ ...pin, decision: false }], 'Missing or unavailable'],
    [[], 'Missing or unavailable'],
  ]) {
    await show(notes)
    assert.match(await toggle.innerText(), /Review decisions/)
    assert.deepEqual(await text(), [...saved, warning])
    assert.doesNotMatch(await preview.textContent(), /private|compatible/)
  }
  await show([pin, other])
  await toggle.press('Space')
  assert.equal(await body.isVisible(), false)
  await button('Keep assignee').click()
  await button('Edit').click()
  await page.getByRole('combobox', { name: /^Assign to/ }).selectOption(target.id)
  await toggle.press('Enter')
  await page.locator('[name=title]').fill('  Edited goal  ')
  await page.locator('[name=context]').fill(' First\n  second ')
  await page.locator('[name=expected]').fill('')
  await page.locator('[name=files]').fill(' src/docs ')
  const choices = page.locator('.dg-chooser input[type=checkbox]')
  await choices.first().uncheck()
  await choices.last().check()
  assert.deepEqual(await text(), ['Edited goal', 'First\n  second', 'Not set', 'src/docs', other.text])
  assert.match(await body.innerText(), /Required decision 1 · v1/)
  assert.deepEqual(await page.evaluate(() => window.events), [])
  assert.deepEqual(errors, [])
})
