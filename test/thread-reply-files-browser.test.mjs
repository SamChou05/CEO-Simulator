// Production UI, offline snapshots, a simulated listing and a disposable Git checkout.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { filesAction } from '../server/files/index.mjs'
import { temporaryRepository } from './temporary-repository.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'
const file = 'src/SignIn.tsx'
const ref = file + ':3:4'
const root = '/work/garden'
const text = [
  'Check `' + ref + '` and [package.json](package.json).',
  'The updated interface is in [Form.tsx](' + root + '/src/Form.tsx#L2-L4).',
  'Try `./src/Input.tsx` next.',
  'Do not follow `../outside.ts`, `/outside/file.ts:2`, `.env`, `.ssh/secret.ts`, `https://example.test/app.ts`, `rm src/app.ts`, `src/file.ts:0`, `/work/garden-two/app.ts` or `npm test`.',
  '[Different.ts](src/hidden.ts) and [`src/hidden.ts`](https://example.test/)',
  '```js\nsrc/Example.ts:1\n```',
].join('\n\n')
const checkoutId = 'd'.repeat(43)

async function fixture(t) {
  const app = await chatProject(t, ({ scout, ari }) => {
    scout.cwd = root
    scout.branch = 'review/button'
    for (const agent of [scout, ari])
      agent.chat = [
        { id: 'you', role: 'user', text: 'Read `src/Mine.ts`', at: 1 },
        { id: 'complete', role: 'agent', text, at: 2, completedReply: true },
        { id: 'partial', role: 'agent', text: 'Pending `src/Partial.ts`', at: 3 },
      ]
  })
  if (!app) return
  const { page, p, scout, actions, errors, button } = app
  const probe = { calls: [], extra: [], truncated: false, branch: '', replace: false, wait: undefined }
  await page.route('**/api/action', async (route) => {
    const { type, project, key, ...args } = route.request().postDataJSON()
    if (!['listFiles', 'readFile'].includes(type)) return route.fallback()
    probe.calls.push({ type, ...args })
    if (project !== p.id || !['', scout.id].includes(args.worker)) errors.push(args)
    const branch = probe.branch || (args.worker ? scout.branch : p.branch)
    const files = [file, 'src/Form.tsx', 'src/Input.tsx', 'package.json', ...probe.extra].map((path) => ({
      path,
    }))
    if (probe.wait) await probe.wait
    const source = 'const active = true\n\n   return active\n// end\n'
    const result =
      type === 'listFiles'
        ? {
            branch,
            checkoutId: probe.replace && args.checkoutId ? 'z'.repeat(43) : checkoutId,
            files,
            total: files.length,
            truncated: probe.truncated,
          }
        : { path: args.path, text: source, binary: false, truncated: false, size: source.length }
    await route.fulfill({ json: { result } })
  })
  t.after(() => {
    assert.deepEqual(actions, [])
    assert.deepEqual(errors, [])
  })
  const path = (name = ref) => button('Open in Files · ' + name)
  return { ...app, path, probe }
}

test('only deliberate clicks on completed reply paths open a verified file, line, column or range in the agent checkout', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, path, button, probe, scout } = app
  await button('Open Scout Park conversation').click()
  const draft = page.getByRole('textbox', { name: 'Message Scout Park', exact: true })
  await draft.fill('Keep this chat draft')
  assert.deepEqual(await page.locator('.rd-reply-path').allInnerTexts(), [
    ref,
    'package.json',
    'Form.tsx',
    './src/Input.tsx',
  ])
  assert.deepEqual(probe.calls, [])
  await path().press('Enter')
  await button('Line 3').and(page.locator(':focus')).waitFor()
  const picker = page.getByLabel('Checkout', { exact: true })
  assert.equal(await picker.inputValue(), scout.id)
  assert.ok(await picker.isDisabled())
  assert.equal(await page.getByRole('region', { name: 'Source code' }).locator('mark').innerText(), 'r')
  assert.deepEqual(probe.calls, [
    { type: 'listFiles', worker: scout.id, query: file },
    { type: 'listFiles', worker: scout.id, query: '', checkoutId },
    { type: 'readFile', worker: scout.id, path: file, checkoutId },
  ])
  await button('Back').click()
  await path().and(page.locator(':focus')).waitFor()
  await path('src/Form.tsx#L2-L4').click()
  await button('Line 4').and(page.locator(':focus')).waitFor()
  assert.equal(await page.getByLabel('Start line').inputValue(), '2')
  assert.equal(await page.getByLabel('End line').inputValue(), '4')
  await button('Back').click()
  assert.equal(await draft.inputValue(), 'Keep this chat draft')
  await button('Close').click()
  await button('Open Ari conversation').click()
  await page.setViewportSize({ width: 320, height: 640 })
  assert.equal(await path('src/Form.tsx#L2-L4').count(), 0)
  await path('package.json').click()
  await button('Line 1').waitFor()
  assert.deepEqual(probe.calls.at(-1), { type: 'readFile', worker: '', path: 'package.json', checkoutId })
})

test('reply links stop before a file read for ambiguous names, truncated results and replacement checkouts', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, path, button, probe, publish, scout } = app
  await button('Open Scout Park conversation').click()
  for (const [settings, reason] of [
    [{ extra: [ref] }, /location is ambiguous/],
    [{ extra: [file + ':3'] }, /location is ambiguous/],
    [{ truncated: true }, /location is ambiguous/],
    [{ branch: 'main' }, /checkout changed/],
    [{ replace: true }, /checkout changed/],
  ]) {
    Object.assign(probe, { truncated: false, extra: [], branch: '', replace: false }, settings)
    await path().click()
    await page.getByText(reason).waitFor()
    await button('Back to thread').click()
    await path().waitFor()
  }
  probe.replace = false
  let release
  probe.wait = new Promise((done) => (release = done))
  const count = probe.calls.length
  await path().click()
  await page.getByText(/Checking file in/).waitFor()
  for (let i = 0; i < 80 && count === probe.calls.length; i++) await page.waitForTimeout(10)
  assert.equal(probe.calls.length, count + 1)
  scout.branch = 'different'
  await publish()
  await page.getByText(/thread’s checkout changed/).waitFor()
  release()
  scout.branch = 'review/button'
  await publish()
  await button('Close project files').click()
  assert.ok(probe.calls.every((c) => c.type === 'listFiles'))
  assert.equal(probe.calls.length, count + 1)
  scout.archived = true
  await publish()
  await path().waitFor({ state: 'hidden' })
})

test('a reply opens only the intended path in a disposable Git checkout and honors ignore rules and literal names', async (t) => {
  const cwd = temporaryRepository(t)
  mkdirSync(join(cwd, 'src'))
  writeFileSync(join(cwd, file), '// ready\nexport function valid(input) {\n   return Boolean(input)\n}\n')
  writeFileSync(join(cwd, 'src/Private.ts'), 'ignored')
  writeFileSync(join(cwd, '.gitignore'), 'src/Private.ts\n')
  const app = await chatProject(t, ({ p, ari }) => {
    p.cwd = cwd
    ari.chat = [
      {
        id: 'report',
        role: 'agent',
        completedReply: true,
        at: 1,
        text: 'See `' + ref + '` and `src/Private.ts`.',
      },
    ]
  })
  if (!app) return
  const { page, p, button, errors, actions } = app
  const reads = []
  await page.route('**/api/action', async (route) => {
    const data = route.request().postDataJSON()
    if (!['listFiles', 'readFile'].includes(data.type)) return route.fallback()
    if (data.type === 'readFile') reads.push(data.path)
    const result = await filesAction(p, data)
    await route.fulfill({ json: { result } })
  })
  await button('Open Ari conversation').click()
  await button('Open in Files · ' + ref).click()
  await page.getByRole('heading', { name: 'Current checkout' }).waitFor()
  await button('Line 3').and(page.locator(':focus')).waitFor()
  await page
    .getByRole('region', { name: 'Source code' })
    .getByText(/Boolean\(input\)/)
    .waitFor()
  await button('Back').click()
  await button('Open in Files · src/Private.ts').click()
  await page.getByText(/File unavailable/).waitFor()
  await button('Back to thread').click()
  writeFileSync(join(cwd, ref), 'literal name')
  await button('Open in Files · ' + ref).click()
  await page.getByText(/location is ambiguous/).waitFor()
  assert.deepEqual(reads, [file])
  assert.deepEqual(errors, [])
  assert.deepEqual(actions, [])
})
