import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

const digest = (fields) => createHash('sha256').update(JSON.stringify(fields)).digest('hex')
const path = 'src/price list:2.ts'
const original = 'first\nsecond\nthird'
const citation = path + '#L2-L3'

test('thread verifies a selected checkout pin before editing only the active token', async (t) => {
  const app = await chatProject(t, ({ scout }) => {
    scout.cwd = '/fixture/review'
    scout.branch = 'review'
  })
  if (!app) return
  const { page, p, scout, button, errors, actions } = app
  const draft = page.getByRole('textbox', { name: 'Message Scout Park', exact: true })
  const option = page.getByRole('option', { name: citation, exact: true })
  const checkoutId = 's'.repeat(43)
  const calls = []
  let text = original,
    branch = scout.branch,
    truncated = false,
    hold
  const scope = (id, cwd, branch) =>
    'relay:files:lines:v1:' + digest([p.id, false, p.cwd, id, cwd, branch, null])
  const key = scope(scout.id, scout.cwd, scout.branch)
  const pin = (start, end) => ({
    path,
    start,
    end,
    hash: digest([path, start, end, original.length, original]),
  })
  const save = (key, pins) =>
    page.evaluate(([k, v]) => localStorage.setItem(k, JSON.stringify(v)), [key, pins])
  await save(key, [pin(1, 1), pin(2, 3)])
  await save(scope('', p.cwd, p.branch), [pin(3, 3)])
  await page.route('**/api/action', async (route) => {
    const a = route.request().postDataJSON()
    if (!['listFiles', 'readFile'].includes(a.type)) return route.fallback()
    calls.push(a.type)
    if (a.project !== p.id || a.worker !== scout.id) errors.push(a)
    if (a.type === 'listFiles')
      return route.fulfill({ json: { result: { files: [{ path }], checkoutId, branch, truncated: false } } })
    if (a.checkoutId !== checkoutId || a.path !== path) errors.push(a)
    if (hold) await hold.promise
    return route.fulfill({ json: { result: { path, text, size: text.length, truncated, binary: false } } })
  })
  await button('Open Scout Park conversation').click()
  await draft.fill('See  now')
  await draft.evaluate((el) => el.setSelectionRange(4, 4))
  await draft.pressSequentially('@line:price')
  await option.waitFor()
  assert.equal(await page.getByRole('option').count(), 2)
  await draft.press('ArrowDown')
  await draft.press('ControlOrMeta+Enter')
  assert.deepEqual(calls, ['listFiles'])
  await draft.press('Tab')
  await page.waitForFunction((value) => document.activeElement?.value === value, 'See ' + citation + ' now')
  assert.equal(await draft.evaluate((el) => el.selectionStart), 4 + citation.length)
  assert.deepEqual(calls, ['listFiles', 'readFile'])

  async function open() {
    await draft.fill('')
    await draft.pressSequentially('@line:')
  }
  await open()
  const list = page.getByRole('listbox', { name: 'Pinned lines' })
  const first = list.getByRole('option', { name: path + '#L1', exact: true })
  await first.waitFor()
  hold = Promise.withResolvers()
  const beforeCheck = calls.length
  await draft.press('Enter')
  await page.getByText('Verifying pinned lines…').waitFor()
  assert.equal(await list.getAttribute('aria-busy'), 'true')
  await draft.press('ArrowDown')
  await draft.dispatchEvent('keydown', { key: 'Enter', repeat: true })
  assert.equal(await first.getAttribute('aria-selected'), 'true')
  assert.equal(await option.getAttribute('aria-selected'), 'false')
  hold.resolve()
  await page.waitForFunction((v) => document.activeElement?.value === v, path + '#L1')
  await draft.dispatchEvent('keydown', { key: 'Enter', repeat: true })
  assert.deepEqual(calls.slice(beforeCheck), ['readFile'])

  await open()
  await first.waitFor()
  hold = Promise.withResolvers()
  const edited = page.waitForResponse((r) => r.request().postDataJSON()?.type === 'readFile')
  await draft.press('Enter')
  await page.getByText('Verifying pinned lines…').waitFor()
  await draft.pressSequentially('price')
  hold.resolve()
  await edited
  await draft.press('Escape')
  assert.equal(await draft.inputValue(), '@line:price')

  branch = 'wrong'
  await open()
  await page.getByText('Checkout changed. Reopen the picker.').waitFor()
  assert.equal(await option.count(), 0)
  branch = scout.branch
  for (const failure of ['edited', 'truncated', 'unpinned', 'bounds']) {
    text = failure === 'edited' ? original.replace('first', 'FIRST') : original
    truncated = failure === 'truncated'
    await save(key, [failure === 'bounds' ? pin(2, 4) : pin(2, 3)])
    await open()
    await page.getByRole('option').waitFor()
    if (failure === 'unpinned') await save(key, [])
    const before = calls.length
    await draft.press('Enter')
    await page.getByText(/Could not verify these pinned lines/).waitFor()
    assert.equal(await draft.inputValue(), '@line:')
    assert.deepEqual(calls.slice(before), failure === 'unpinned' ? [] : ['readFile'])
  }

  await save(key, [pin(2, 3)])
  await open()
  await option.waitFor()
  hold = Promise.withResolvers()
  const response = page.waitForResponse((r) => r.request().postDataJSON()?.type === 'readFile')
  await draft.press('Enter')
  await page.getByText('Verifying pinned lines…').waitFor()
  await draft.press('Escape')
  hold.resolve()
  await response
  await draft.pressSequentially('plain')
  assert.equal(await draft.inputValue(), '@line:plain')

  await open()
  await option.waitFor()
  hold = Promise.withResolvers()
  const delayed = page.waitForResponse((r) => r.request().postDataJSON()?.type === 'readFile')
  await draft.press('Enter')
  await page.getByText('Verifying pinned lines…').waitFor()
  scout.cwd = '/fixture/replacement'
  await app.publish()
  await option.waitFor({ state: 'hidden' })
  hold.resolve()
  await delayed
  await draft.pressSequentially('review')
  assert.equal(await draft.inputValue(), '@line:review')
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})
