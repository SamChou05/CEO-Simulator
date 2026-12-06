import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

const path = 'src/dialog.ts'
const other = 'src/buttons.ts'
const shared = 'src/shared.ts'
const source = [
  "import { layout } from './layout'",
  "import { surface } from './surface'",
  '',
  'const dialogs = new Set()',
  '',
  'function closeDialog(dialog, trigger) {',
  '  dialog.close()',
  '  dialogs.delete(dialog)',
  '  restoreFocus(trigger)',
  '}',
  '',
  'export { closeDialog }',
  '',
].join('\n')
const second = source.replace('  restoreFocus(trigger)', '  if (!dialogs.size) {\n    trigger.focus()\n  }')
const change = (path) => ({
  path,
  status: 'modified',
  staged: false,
  unstaged: true,
  additions: 1,
  deletions: 1,
})

test('Git compares current worktrees by literal path and keeps the original review intact', async (t) => {
  const fixture = await chatProject(t, ({ ari, scout, first }) => {
    Object.assign(ari, { cwd: '/worktrees/ari/garden', branch: 'fix/keyboard' })
    Object.assign(scout, { cwd: '/worktrees/scout/garden', branch: 'fix/modal' })
    Object.assign(first, { cwd: ari.cwd, branch: ari.branch })
  })
  if (!fixture) return
  const { page, p, ari, scout, first, errors } = fixture
  const calls = []
  let fail,
    hold,
    clean = false
  t.after(() => hold?.resolve())
  await page.route('**/api/action', async (route) => {
    const action = route.request().postDataJSON()
    calls.push(action)
    const { type, worker, target, base, query, checkoutId } = action
    const right = worker === scout.id
    const { cwd, branch } = right ? scout : worker === ari.id ? ari : p
    const revision = (right && !clean ? 'b' : 'a').repeat(40)
    const token = (worker || 'x').repeat(43)
    const reply = (result) => route.fulfill({ json: { result } })
    if (type === 'changes') {
      if (fail === 'checkout' && right)
        return route.fulfill({ status: 409, json: { error: 'Checkout moved.' } })
      const files = clean
        ? []
        : target
          ? [change(shared)]
          : [
              change(path),
              change(other),
              change('.env'),
              { ...change('logo.png'), binary: true },
              { ...change('old.ts'), status: 'deleted' },
            ]
      return reply({
        cwd,
        branch,
        revision,
        files,
        comparison: target ? { kind: 'commit', revision: base, target } : undefined,
      })
    }
    if (type === 'diff') return reply({ diff: '@@ -1 +1 @@\n-closeAll()\n+restoreFocus(trigger)\n' })
    if (type === 'listFiles') {
      const files = fail === 'missing' && right ? [change('other/' + query)] : [change(query)]
      return reply({
        checkoutId: fail === 'token' && right ? 'z'.repeat(43) : token,
        branch: fail === 'branch' && right ? 'moved' : branch,
        files,
        truncated: false,
      })
    }
    if (type === 'readFile' && token === checkoutId) {
      const text = action.path === path ? (right ? second : source) : 'export const close = true\n'
      if (right && action.path === other) await hold?.promise
      if (fail === 'file' && right)
        return route.fulfill({ status: 409, json: { error: 'File unavailable.' } })
      return reply({
        path: action.path,
        text,
        binary: false,
        truncated: fail === 'partial' && right,
        size: text.length,
      })
    }
    errors.push(action)
    return route.abort()
  })
  await page.locator('header h1').waitFor()
  await page.keyboard.press('Control+Shift+d')
  const git = page.getByRole('dialog', { name: 'Git changes' })
  const button = (name) => git.getByRole('button', { name, exact: true })
  const open = button('Compare worktrees')
  const comparison = git.getByRole('region', { name: 'Compare worktrees' })
  const file = comparison.getByLabel('Comparison file', { exact: true })
  const refresh = button('Refresh comparison')
  const text = (s) => comparison.getByText(s, { exact: true }).first().waitFor()
  await git.getByLabel('Checkout', { exact: true }).selectOption(ari.id)
  await git.getByLabel('Filter changed files').fill('dial')
  await button('Comment on removed line 1').click()
  await git.getByLabel('Review comment').fill('Still drafting')
  await open.press('Enter')
  await text('Differences')
  assert.equal(await comparison.getByLabel('Left worktree').inputValue(), ari.id)
  const right = comparison.getByLabel('Right worktree')
  assert.equal(await right.inputValue(), scout.id)
  assert.equal(await right.locator('option[value="' + first.id + '"]').isDisabled(), true)
  assert.equal(await file.inputValue(), path)
  assert.equal(await file.locator('option[value=".env"]').count(), 0)
  await text('aaaaaaaa')
  await text('bbbbbbbb')
  assert.ok(
    calls.some(
      (c) =>
        c.type === 'changes' &&
        c.worker === scout.id &&
        c.base === 'a'.repeat(40) &&
        c.target === 'b'.repeat(40),
    ),
  )
  assert.deepEqual(await comparison.locator('.wt-cell[data-change="−"] code').allTextContents(), [
    '  restoreFocus(trigger)',
  ])
  assert.equal(await comparison.locator('.wt-cell[data-change="+"]').count(), 3)
  const end = comparison.locator('.wt-row').filter({ hasText: 'export { closeDialog }' })
  assert.deepEqual(await end.locator('.wt-cell > span:first-child').allTextContents(), ['12', '14'])
  await comparison.locator('.wt-fold').first().click()
  await text("import { layout } from './layout'")
  await button('Swap worktrees').click()
  await text('Differences')
  assert.equal(await right.inputValue(), ari.id)
  assert.equal(await comparison.locator('.wt-cell[data-change="−"]').count(), 3)
  await right.selectOption('')
  await text('Differences')
  await right.selectOption(ari.id)
  await text('Differences')
  await file.selectOption(shared)
  await text('Same text')
  await file.selectOption('logo.png')
  await text('Binary file')
  await file.selectOption('old.ts')
  await text('Deleted locally')
  assert.ok(!calls.some((c) => c.type === 'readFile' && ['old.ts', 'logo.png', '.env'].includes(c.path)))
  await button('Back to Git changes').click()
  await open.and(page.locator(':focus')).waitFor()
  assert.equal(await git.getByLabel('Review comment').inputValue(), 'Still drafting')
  assert.equal(await git.getByLabel('Filter changed files').inputValue(), 'dial')
  assert.equal(await git.getByLabel('Checkout', { exact: true }).inputValue(), ari.id)
  await page.setViewportSize({ width: 320, height: 720 })
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
  await open.click()
  await text('Differences')
  for (const el of [comparison, comparison.locator('.wt-source')])
    assert.ok(
      await el.evaluate(
        (node) =>
          node.scrollWidth <= node.clientWidth + 1 && node.getBoundingClientRect().right <= innerWidth,
      ),
    )
  hold = Promise.withResolvers()
  const pending = page.waitForRequest(
    (r) =>
      r.url().endsWith('api/action') &&
      r.postDataJSON().worker === scout.id &&
      r.postDataJSON().type === 'readFile',
  )
  await button('Next comparison file').click()
  const delayed = await pending
  await button('Previous comparison file').click()
  await text('Differences')
  hold.resolve()
  await delayed.response()
  fail = 'token'
  await file.selectOption(other)
  await text('Checkout changed. Refresh to compare again.')
  assert.ok(
    calls.some(
      (c) =>
        c.type === 'listFiles' &&
        c.worker === scout.id &&
        c.query === other &&
        c.checkoutId === scout.id.repeat(43),
    ),
  )
  fail = undefined
  await file.selectOption(path)
  await text('Differences')
  for (const [reason, message] of [
    ['missing', 'Missing, ignored or private file'],
    ['branch', 'Checkout changed. Refresh to compare again.'],
    ['file', 'File unavailable.'],
    ['partial', 'Partial file · Showing the beginning only'],
    ['checkout', 'Can’t compare worktrees'],
  ]) {
    assert.equal(await file.inputValue(), path)
    fail = reason
    await refresh.click()
    await text(message)
    assert.equal(await comparison.locator('.wt-cell[data-change]').count(), 0)
  }
  fail = undefined
  await button('Try again').click()
  await text('Differences')
  await page.keyboard.press('Escape')
  await open.waitFor()
  clean = true
  await git.getByLabel('Checkout', { exact: true }).selectOption('')
  await git.getByText('No changes', { exact: true }).waitFor()
  await open.click()
  await text('No changed paths to show')
  const input = comparison.getByLabel('Relative file path')
  await input.fill('../outside')
  assert.ok(await button('Compare').isDisabled())
  await input.fill(shared)
  await button('Compare').click()
  await text('Same text')
  assert.ok(
    calls.every((c) => ['changes', 'diff', 'listFiles', 'readFile'].includes(c.type) && c.project === p.id),
  )
  assert.deepEqual(errors, [])
})
