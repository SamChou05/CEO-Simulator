import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

const path = 'form.ts'
const original = '// outside selection\nconst id = 1\nreturn id\n// end\n'
const replacement = 'const id = 42\nreturn id'
const checkoutId = 'a'.repeat(43)

async function fixture(t) {
  const app = await chatProject(t, ({ scout }) => {
    scout.cwd = '/isolated'
  })
  if (!app) return
  const { page, errors, button } = app
  const live = { text: original }
  const reads = []
  await page.route('**/api/action', async (route) => {
    const action = route.request().postDataJSON()
    if (!['readFile', 'listFiles'].includes(action.type)) return route.fallback()
    if (action.worker !== '' || action.project !== app.p.id) errors.push(action)
    const reply = (result) => route.fulfill({ json: { result } })
    if (action.type === 'listFiles')
      return reply({
        branch: 'main',
        checkoutId,
        files: [{ path }, { path: 'other.ts' }],
        total: 2,
        truncated: false,
      })
    if (action.checkoutId !== checkoutId) errors.push(action)
    reads.push(action.path)
    if (live.hold) await live.hold.promise
    const text = action.path === path ? live.text : 'other'
    return reply({
      path: action.path,
      text,
      size: Buffer.byteLength(text),
      truncated: !!live.truncated,
      binary: false,
    })
  })
  t.after(() => {
    live.hold?.resolve()
    assert.deepEqual(errors, [])
  })
  await page.locator('.team-map').waitFor()
  await page.keyboard.press('Control+Shift+e')
  const files = page.locator('.files-view')
  const pick = (name) => files.locator('.files-item').and(button(name)).click()
  await pick(path)
  await button('Line 3').click()
  await button('Line 2').click({ modifiers: ['Shift'] })
  const code = files.getByLabel('Replacement lines')
  const editor = files.getByRole('region', { name: 'Edit selected lines' })
  const note = files.getByLabel('Instructions for agent')
  const task = page.getByRole('dialog', { name: 'New task' })
  const field = (name) => task.locator('[name=' + name + ']')
  return { ...app, files, pick, reads, live, code, editor, note, task, field }
}

test('edit selected lines, inspect a local patch and draft an assignment only on request', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, button, code, editor, note, actions, task, field, reads } = app
  await button('Edit lines').click()
  assert.equal(await code.inputValue(), 'const id = 1\nreturn id')
  await code.fill(replacement)
  await note.fill('Check the ID type.')
  assert.equal(await editor.getByLabel('Agent request').inputValue(), 'review')
  await note.press('ControlOrMeta+Enter')
  const diff = editor.getByRole('region', { name: 'Edit diff' })
  assert.deepEqual(await diff.locator('code').allTextContents(), [
    'const id = 1',
    'const id = 42',
    'return id',
  ])
  assert.deepEqual(reads, [path])
  assert.deepEqual(actions, [])
  await button('Show whitespace').click()
  assert.equal(await diff.locator('code').first().textContent(), 'const·id·=·1¶')
  const downloaded = page.waitForEvent('download')
  await button('Download patch').click()
  const file = await downloaded
  assert.equal(file.suggestedFilename(), 'relay-edit.patch')
  const patch = await readFile(await file.path(), 'utf8')
  assert.match(patch, /outside selection/)
  assert.match(patch, /\n-const id = 1\n\+const id = 42\n/)
  assert.doesNotMatch(patch, /Check the ID/)
  await button('Draft task').click()
  await task.waitFor()
  assert.equal(await field('title').inputValue(), 'Review the proposed edit')
  assert.equal(await field('files').inputValue(), path)
  assert.equal(await field('context').inputValue(), 'Check the ID type.')
  assert.match(await field('expected').inputValue(), /Do not edit files/)
  const evidence = await field('evidence').inputValue()
  assert.match(evidence, /form.ts#L2-L3/)
  assert.match(evidence, /const id = 1\nreturn id/)
  assert.match(evidence, /Proposed replacement lines\n~~~\nconst id = 42\nreturn id\n~~~/)
  assert.doesNotMatch(evidence, /outside selection|end|Check the ID/)
  assert.equal(
    await task.getByLabel('Assign to').locator('option').filter({ hasText: 'Scout Park' }).count(),
    0,
  )
  assert.ok(await button('Assign task').isDisabled())
  await field('title').fill('Review ID choice')
  await button('Back').click()
  assert.ok(await diff.isVisible())
  await button('Draft task').click()
  assert.equal(await field('title').inputValue(), 'Review ID choice')
  await field('confirmScope').check()
  assert.deepEqual(actions, [])
  await button('Assign task').click()
  await task.waitFor({ state: 'hidden' })
  assert.equal(actions.length, 1)
  assert.equal(actions[0].type, 'task')
  assert.equal(actions[0].files, path)
  assert.deepEqual(actions[0].evidence, { kind: 'files', text: evidence, edited: false })
  assert.doesNotMatch(JSON.stringify(actions), /outside selection|checkoutId|editHash/)
  assert.deepEqual(reads, Array(5).fill(path))
})

test('phone controls, request without a replacement, tab-scoped edits and local-only discard', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, button, editor, files, note, code, field, actions, reads, pick, live } = app
  await page.setViewportSize({ width: 320, height: 568 })
  async function fits() {
    const clipped = await files.evaluate((el) =>
      [
        el,
        ...el.querySelectorAll(
          '.files-actions, .files-editor, .files-editor-tools, .files-edit-info, .files-edit-foot',
        ),
      ]
        .filter((item) => item.scrollWidth > item.clientWidth + 1)
        .map((item) => item.className),
    )
    assert.deepEqual(clipped, [])
  }
  await fits()
  await button('Edit lines').press('Enter')
  await code.and(page.locator(':focus')).waitFor()
  await note.fill('Can this be a string?')
  await fits()
  await button('Preview request').click()
  assert.equal(await button('Download patch').count(), 0)
  await button('Draft task').click()
  assert.match(await field('title').inputValue(), /Suggest an edit/)
  assert.equal(await field('context').inputValue(), 'Can this be a string?')
  assert.doesNotMatch(await field('evidence').inputValue(), /Proposed/)
  await button('Back').click()
  await button('Back to editing').click()
  await code.fill(replacement)
  await editor.getByLabel('Agent request').selectOption('apply')
  await button('Preview edit').click()
  await fits()
  await page.keyboard.press('Escape')
  await code.and(page.locator(':focus')).waitFor()
  await page.keyboard.press('Escape')
  await button('Resume edit').and(page.locator(':focus')).waitFor()
  assert.equal(await files.getByLabel('Start line').inputValue(), '2')
  await button('Back to files').click()
  await pick('other.ts')
  await button('Switch to form.ts').click()
  await button('Resume edit').click()
  assert.equal(await code.inputValue(), replacement)
  assert.equal(await note.inputValue(), 'Can this be a string?')
  await button('Preview edit').click()
  await button('Draft task').click()
  assert.equal(await field('title').inputValue(), 'Apply the proposed edit')
  await button('Back').click()
  await button('Back to editing').click()
  await button('Discard edit').click()
  await button('Discard').click()
  await button('Edit lines').click()
  assert.equal(await code.inputValue(), 'const id = 1\nreturn id')
  assert.equal(await note.inputValue(), '')
  await code.fill('password = "private"')
  await editor.getByRole('alert').waitFor()
  assert.ok(await button('Preview edit').isDisabled())
  const stored = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, history.state]))
  assert.doesNotMatch(stored, /Can this be|const id =|password/)
  live.truncated = true
  await button('Refresh files').click()
  await button('Line 1').click()
  assert.ok(await button('Edit lines').isDisabled())
  assert.deepEqual(reads, [path, path, 'other.ts', path, path, path])
  assert.deepEqual(actions, [])
})

test('fresh reads reject changes outside the edit at download, task draft and assignment', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { button, page, editor, code, field, task, actions, live } = app
  const downloads = []
  page.on('download', (item) => downloads.push(item.suggestedFilename()))
  await button('Edit lines').click()
  await code.fill(replacement)
  await button('Preview edit').click()
  live.text = original.replace('outside', 'changed')
  await button('Download patch').click()
  await editor.getByRole('alert').waitFor()
  await button('Draft task').click()
  await button('Draft task').and(page.locator(':enabled')).waitFor()
  assert.equal(await task.count(), 0)
  live.text = original
  await button('Draft task').click()
  await field('confirmScope').check()
  live.text = original.replace('end', 'END')
  await button('Assign task').click()
  await task.getByText(/Refresh Files and review the edit/).waitFor()
  assert.equal(await button('Keep current reference').count(), 0)
  assert.equal(await button('Use refreshed reference').count(), 0)
  assert.deepEqual(actions, [])
  assert.deepEqual(downloads, [])
})

test('a pending edit check cannot steal focus or act after cancellation in docked Files', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { button, page, code, task, live, actions } = app
  await page.setViewportSize({ width: 1730, height: 900 })
  await button('Dock files').click()
  await button('Open Ari conversation').click()
  const chat = page.getByLabel('Message Ari', { exact: true })
  await chat.fill('Only in this chat')
  await button('Edit lines').click()
  await code.fill(replacement)
  await button('Preview edit').click()
  for (const focusChat of [true, false]) {
    live.hold = Promise.withResolvers()
    const requested = page.waitForRequest(
      (r) => r.url().endsWith('/api/action') && r.postDataJSON().type === 'readFile',
    )
    await button('Draft task').click()
    const read = await requested
    if (focusChat) await chat.focus()
    else await button('Back to editing').click()
    live.hold.resolve()
    await (await read.response()).finished()
    if (focusChat) {
      await button('Draft task').and(page.locator(':enabled')).waitFor()
      assert.ok(await chat.evaluate((el) => document.activeElement === el))
    } else {
      assert.equal(await code.inputValue(), replacement)
      await code.press('Escape')
      await button('Resume edit').and(page.locator(':focus')).waitFor()
    }
    assert.equal(await task.count(), 0)
    assert.equal(await chat.inputValue(), 'Only in this chat')
    assert.deepEqual(actions, [])
  }
})
