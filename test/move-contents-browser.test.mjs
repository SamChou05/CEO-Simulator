import assert from 'node:assert/strict'
import test from 'node:test'
import { revisionContinuation } from '../server/revision-input.mjs'
import { detailsPage } from './helpers/details-page.mjs'

test('move preview shows only current assignment text and exact decision versions on Reassign and Edit', (t) =>
  checkPreview(t, false))

test('same-name recipients on a shared checkout keep a distinct destination and an exact assignment preview', (t) =>
  checkPreview(t, true))

async function checkPreview(t, shared) {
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
  const target = {
    ...source,
    id: 'target',
    name: 'Documentation and localization',
    ...(shared ? {} : { cwd: '/repo-two', branch: 'docs' }),
  }
  const twin = { ...target, id: 'other-target' }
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
    workers: shared ? [source, target, twin] : [source, target],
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
  async function selectTarget(picker) {
    if (!shared) return picker.selectOption(target.id)
    // The native select clips the distinguishing ID on a phone.
    const destination = page.getByRole('status').filter({ hasText: 'Shared checkout' })
    assert.equal(await destination.count(), 0)
    for (const worker of [twin, target]) {
      await picker.selectOption(worker.id)
      assert.equal(await destination.count(), 1)
      assert.ok((await destination.innerText()).includes(worker.name + ' (' + worker.id + ')'))
      assert.ok(
        await destination.evaluate(
          (el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth + 1,
        ),
      )
    }
  }
  await show([pin, other])
  assert.equal(await preview.count(), 0)
  await button('Reassign').click()
  assert.equal(await preview.count(), 0)
  await selectTarget(page.getByRole('combobox', { name: 'Reassign to' }))
  assert.equal(await toggle.count(), 1)
  assert.equal(await body.isVisible(), false)
  await toggle.press('Enter')
  assert.deepEqual(await text(), [...saved, pin.text])
  assert.match(await body.innerText(), /Required decision 1 · v2/)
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
  assert.equal(await preview.count(), 0)
  task.review = true
  task.continuation = revisionContinuation('Retest the SDK.')
  await show([pin, other])
  await button('Edit').click()
  assert.equal(await preview.count(), 0)
  const assignee = page.getByRole('combobox', { name: /^Assign to/ })
  await selectTarget(assignee)
  assert.equal(await toggle.count(), 1)
  assert.equal(await body.isVisible(), false)
  await toggle.press('Enter')
  assert.equal((await text())[1], 'Retest the SDK.')
  await page.getByRole('textbox', { name: 'Revision feedback', exact: true }).fill('  Test mobile instead.  ')
  assert.equal((await text())[1], 'Test mobile instead.')
  await page.getByRole('checkbox', { name: 'Use goal only' }).check()
  await page.locator('[name=title]').fill('  Edited goal  ')
  await page.locator('[name=context]').fill(' First\n  second ')
  await page.locator('[name=expected]').fill(' Updated example ')
  await page.locator('[name=files]').fill(' src/docs ')
  const edited = ['Edited goal', 'First\n  second', 'Updated example', 'src/docs']
  assert.deepEqual(await text(), [...edited, pin.text])
  await show([{ ...pin, revision: 3, text: 'private replacement' }, other])
  assert.match(await toggle.innerText(), /Review decisions/)
  assert.match(await body.innerText(), /Required decision 1 · v2/)
  assert.deepEqual(await text(), [...edited, 'Changed · current v3'])
  await show([pin, other])
  await page.locator('[name=expected]').fill('')
  const choices = page.locator('.dg-chooser input[type=checkbox]')
  await choices.first().uncheck()
  await choices.last().check()
  assert.deepEqual(await text(), ['Edited goal', 'First\n  second', 'Not set', 'src/docs', other.text])
  assert.match(await body.innerText(), /Required decision 1 · v1/)
  await assignee.selectOption(source.id)
  assert.equal(await preview.count(), 0)
  assert.deepEqual(await page.evaluate(() => window.events), [])
  assert.deepEqual(errors, [])
}
