// Production UI, generated messages, simulated listings and no provider.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

const filename = 'src/SignIn.tsx'
const reference = filename + '#L2-L4'
const checkoutId = 'm'.repeat(43)
const branch = 'review/sign-in'
const files = [
  reference,
  'package.json',
  '/garden-review/src/SignIn.tsx:3:2',
  '../hidden.ts',
  '/etc/my.ts',
  '.env',
  'src/password.json',
  'https://example.test/app.ts',
  'src/app.ts:0',
  'npm test',
  '\x60src/Shell.tsx\x60',
].join(', ')
async function fixture(t) {
  const app = await chatProject(t, ({ p, scout, ari }) => {
    scout.cwd = '/garden-review'
    scout.branch = branch
    p.messages = [
      {
        id: 'review',
        at: Date.now(),
        state: 'received',
        from: scout.id,
        to: ari.id,
        kind: 'handoff',
        text: 'Please check the sign-in dialog.',
        files,
        remaining: 'Run the browser check.',
      },
    ]
  })
  if (!app) return
  const { page, button, p, scout, errors } = app
  const probe = { calls: [], files: [filename, 'package.json'], truncated: false }
  await page.route('**/api/action', async (route) => {
    const { type, project, key, ...args } = route.request().postDataJSON()
    if (!['listFiles', 'readFile'].includes(type)) return route.fallback()
    if (project !== p.id || args.worker !== scout.id) errors.push(args)
    probe.calls.push({ type, ...args })
    if (probe.wait) await probe.wait
    const text = '// file\nexport function login() {\n  return true\n}\n'
    const result =
      type === 'listFiles'
        ? {
            branch: probe.branch || branch,
            checkoutId,
            files: probe.files.map((path) => ({ path })),
            total: probe.files.length,
            truncated: probe.truncated,
          }
        : { path: args.path, text, binary: false, truncated: false, size: text.length }
    await route.fulfill({ json: { result } })
  })
  t.after(() => {
    assert.deepEqual(errors, [])
  })
  const path = (address = reference) => button('Open in Files · Scout Park · ' + address)
  async function receipt() {
    await button('Replay messages').click()
    await button('Sequence diagram').click()
    await button('Open receipt for step 1').click()
    await page.getByText('Relevant files', { exact: true }).waitFor()
  }
  return { ...app, probe, path, receipt }
}
test('a handoff links only explicit file references into the current sender checkout, with Back to the same receipt and replay', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, button, probe, path, receipt, p, publish, actions } = app
  await receipt()
  await path().waitFor()
  assert.deepEqual(await page.locator('.receipt-files button').allInnerTexts(), [
    reference,
    'package.json',
    '/garden-review/src/SignIn.tsx:3:2',
  ])
  assert.equal(await page.locator('.receipt-files').textContent(), files)
  assert.deepEqual(probe.calls, [])
  await path().click()
  await button('Line 4').and(page.locator(':focus')).waitFor()
  assert.equal(await page.getByLabel('Start line').inputValue(), '2')
  assert.equal(await page.getByLabel('End line').inputValue(), '4')
  assert.deepEqual(probe.calls.at(-1), { type: 'readFile', worker: 's', path: filename, checkoutId })
  await button('Back').click()
  await path().and(page.locator(':focus')).waitFor()
  await page.setViewportSize({ width: 320, height: 680 })
  await path('src/SignIn.tsx:3:2').click()
  await button('Line 3').waitFor()
  await button('Back').click()
  await path().waitFor()
  p.messages[0].withdrawnAt = Date.now()
  await publish()
  await path().waitFor({ state: 'hidden' })
  assert.deepEqual(actions, [])
})
test('ambiguous labels, replacement receipts and changed checkouts stop a pending handoff file request before read', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, button, probe, path, receipt, p, publish, actions } = app
  await receipt()
  for (const [settings, reason] of [
    [{ files: [filename, reference] }, /location is ambiguous/],
    [{ truncated: true }, /location is ambiguous/],
    [{ branch: 'main' }, /checkout changed/],
  ]) {
    Object.assign(probe, { files: [filename], truncated: false, branch }, settings)
    await path().click()
    await page.getByText(reason).waitFor()
    await button('Back to receipt').click()
    await path().waitFor()
  }
  probe.branch = branch
  let release
  probe.wait = new Promise((resolve) => (release = resolve))
  const called = page.waitForRequest(
    (req) => req.url().endsWith('/api/action') && req.postDataJSON().type === 'listFiles',
  )
  await path().click()
  await called
  p.messages[0].files = 'package.json'
  await publish()
  await page.getByText(/message or checkout changed/).waitFor()
  release()
  p.messages[0].files = files
  await publish()
  await button('Close project files').click()
  await path().waitFor()
  assert.ok(probe.calls.every((item) => item.type === 'listFiles'))
  await page.keyboard.press('Escape')
  await button('Open receipt for step 1').waitFor()
  assert.deepEqual(actions, [])
})

async function composer(app) {
  const { page, button } = app
  await button('Open Scout Park conversation').click()
  const editor = page.getByRole('textbox', { name: 'Message Scout Park', exact: true })
  await editor.fill('/handoff Ari: The sign-in form is ready.')
  await editor.press('Enter')
  const field = page.getByRole('textbox', { name: 'Relevant files' })
  await field.fill('package.json')
  await page.getByRole('textbox', { name: 'Remaining work' }).fill('Check keyboard navigation.')
  const find = button('Find file')
  const picker = page.getByRole('dialog', { name: 'Add a file path', exact: true })
  const search = picker.getByRole('searchbox')
  return { field, find, picker, search }
}
test('file picker inserts only a reviewed sender path, leaves other fields intact and never sends on Enter', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, button, probe, actions } = app
  const { field, find, picker, search } = await composer(app)
  assert.deepEqual(probe.calls, [])
  probe.files.push('.env', 'src/credentials.json', '../../other', 'src/a, b.ts')
  await find.click()
  await search.and(page.locator(':focus')).waitFor()
  await button('Add path · ' + filename).waitFor()
  assert.equal(await picker.locator('.message-path-choice').count(), 2)
  await search.press('Enter')
  assert.ok(await picker.isVisible())
  await search.fill('SIGNIN')
  await search.press('Enter')
  await field.and(page.locator(':focus')).waitFor()
  assert.equal(await field.inputValue(), 'package.json, ' + filename)
  assert.equal(probe.calls.length, 1)
  await field.press('End')
  await page.keyboard.type('#L2-L4')
  await page.setViewportSize({ width: 320, height: 610 })
  await find.click()
  await button('Add path · ' + filename).waitFor()
  assert.ok(
    await picker.evaluate(
      (el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().bottom <= innerHeight,
    ),
  )
  await search.press('ArrowDown')
  await page.keyboard.press('Escape')
  await find.and(page.locator(':focus')).waitFor()
  assert.equal(await field.inputValue(), 'package.json, ' + reference)
  assert.equal(
    await page.getByRole('textbox', { name: 'Remaining work' }).inputValue(),
    'Check keyboard navigation.',
  )
  assert.deepEqual(actions, [])
  assert.ok(probe.calls.every((c) => c.type === 'listFiles'))
  await button('Send handoff').click()
  await page.waitForFunction(() => !document.querySelector('.message-files-title')?.getClientRects().length)
  assert.equal(actions.length, 1)
  const { from, to, text, files, remaining } = actions[0]
  assert.deepEqual(
    { from, to, text, files, remaining },
    {
      from: 's',
      to: 'a',
      text: 'The sign-in form is ready.',
      files: 'package.json, ' + reference,
      remaining: 'Check keyboard navigation.',
    },
  )
})
test('a sender checkout change closes the picker and ignores a delayed listing', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, button, scout, probe, publish, actions } = app
  const { find, picker, field, search } = await composer(app)
  let release
  probe.wait = new Promise((done) => (release = done))
  const called = page.waitForRequest(
    (req) => req.url().endsWith('/api/action') && req.postDataJSON().type === 'listFiles',
  )
  await find.click()
  await called
  await search.press('Enter')
  scout.branch = 'other'
  await publish()
  await picker.waitFor({ state: 'hidden' })
  release()
  await find.click()
  await picker.getByText(/Checkout changed/).waitFor()
  await button('Close file picker').click()
  await page.getByRole('combobox', { name: 'From', exact: true }).selectOption('')
  assert.equal(await find.count(), 0)
  assert.equal(await field.inputValue(), 'package.json')
  assert.deepEqual(actions, [])
})
