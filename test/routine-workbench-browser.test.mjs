import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const space = 'custom-11111111-1111-4111-8111-111111111111'
const routine = {
  name: 'Weekly client update',
  instructions: 'Summarize the week and list next steps.',
  fields: ['Progress', 'Next steps'],
}
const existing = {
  id: '22222222-2222-4222-8222-222222222222',
  title: 'December 16 update',
  inputs: ['Reviewed the forms', 'Schedule follow-up'],
  output: 'We reviewed the forms this week.',
  createdAt: Date.UTC(2026, 11, 16),
}
const origin = 'https://relay.invalid'
const base = '/api/desks'

async function bundle() {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const { outputFiles } = await build({
    absWorkingDir: root,
    bundle: true,
    write: false,
    format: 'iife',
    outdir: 'memory',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    stdin: {
      loader: 'tsx',
      resolveDir: root,
      contents: `
        import { createRoot } from 'react-dom/client'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import './src/desks/desks.css'
        import Workbench from './src/routines/Workbench'
        const root = createRoot(document.getElementById('root'))
        window.showRoutine = (active = true) => root.render(
          <div className="desk-stage">
            <header className="desk-top"><h1>${routine.name}</h1></header>
            <Workbench
              space="${space}"
              routine={${JSON.stringify(routine)}}
              entries={[${JSON.stringify(existing)}]}
              accounts={[
                { id: 'default', name: 'Default', provider: 'codex', online: true, signedIn: !window.offline },
                { id: 'review', name: 'Review account', provider: 'codex', online: true, signedIn: !window.offline },
              ]}
              active={active}
            />
          </div>,
        )
        window.showRoutine()
      `,
    },
  })
  return {
    '/app.js': outputFiles.find((file) => file.path.endsWith('.js')).text,
    '/app.css': outputFiles.find((file) => file.path.endsWith('.css')).text,
  }
}

test('routine workbench in Chromium with mocked desk endpoints', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for routine workbench tests')
  }
  t.after(() => browser.close())
  const assets = await bundle()

  async function setup(t, answer, offline = false) {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      permissions: ['clipboard-read', 'clipboard-write'],
    })
    const requests = []
    const unexpected = []
    const errors = []
    context.on('weberror', (error) => errors.push(error.error().message))
    t.after(async () => {
      await context.close()
      assert.deepEqual(errors, [])
      assert.deepEqual(unexpected, [])
    })
    await context.route('**/*', async (route) => {
      const url = new URL(route.request().url())
      if (url.origin === origin && url.pathname === '/') {
        return route.fulfill({
          contentType: 'text/html',
          body: `<meta name="viewport" content="width=device-width,initial-scale=1">
            <div id="root"></div><link rel="stylesheet" href="/app.css">
            <script>window.offline=${offline}</script><script src="/app.js"></script>`,
        })
      }
      if (url.origin === origin && Object.hasOwn(assets, url.pathname)) {
        return route.fulfill({
          contentType: url.pathname.endsWith('.js') ? 'text/javascript' : 'text/css',
          body: assets[url.pathname],
        })
      }
      if (url.origin === origin && [base + '/routines', base + '/routine-assist'].includes(url.pathname)) {
        const request = { path: url.pathname, body: route.request().postDataJSON() }
        requests.push(request)
        return answer(route, request, requests.length)
      }
      unexpected.push(url.href)
      return route.abort()
    })
    const page = await context.newPage()
    await page.goto(origin)
    const workbench = page.getByRole('region', { name: 'Routine workbench' })
    await workbench.waitFor()
    return { page, workbench, requests }
  }

  await t.test('manual writing, tab restoration, idempotent retry, and history', async (t) => {
    const { page, workbench, requests } = await setup(
      t,
      (route, request, count) => {
        if (request.body.action === 'save') {
          if (count === 1)
            return route.fulfill({ status: 503, json: { error: 'Save unconfirmed. Try again.' } })
          return route.fulfill({
            json: { result: { ...request.body.entry, createdAt: existing.createdAt + 1000 } },
          })
        }
        return route.fulfill({ json: { result: { id: request.body.id } } })
      },
      true,
    )
    const button = (name) => workbench.getByRole('button', { name, exact: true })
    const title = workbench.getByRole('textbox', { name: 'Entry title', exact: true })
    const output = workbench.getByRole('textbox', { name: 'Output', exact: true })
    const progress = workbench.getByRole('textbox', { name: 'Progress', exact: true })
    assert.ok(await button('Draft with Codex').isDisabled())
    assert.equal(
      await workbench
        .locator('.routine-layout')
        .evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length),
      1,
    )
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
    await page.setViewportSize({ width: 1220, height: 900 })
    assert.equal(
      await workbench
        .locator('.routine-layout')
        .evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length),
      2,
    )
    await workbench.getByText('Routine instructions', { exact: true }).click()
    await workbench.getByText(routine.instructions, { exact: true }).waitFor()

    await progress.fill('Delivered the first review')
    await title.fill('December 23 update')
    await output.fill('We delivered the first review.')
    await button('Open ' + existing.title).click()
    const openDialog = page.getByRole('dialog', { name: 'Open saved entry?' })
    await openDialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    assert.equal(await output.inputValue(), 'We delivered the first review.')
    await page.evaluate(() => window.showRoutine(false))
    await workbench.waitFor({ state: 'hidden' })
    await page.evaluate(() => window.showRoutine())
    assert.equal(await progress.inputValue(), 'Delivered the first review')
    await page.reload()
    assert.equal(await title.inputValue(), 'December 23 update')
    assert.equal(await output.inputValue(), 'We delivered the first review.')
    assert.equal(requests.length, 0)

    await button('Copy output').click()
    await workbench.getByText('Output copied.', { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'We delivered the first review.')
    await button('Clear for next').click()
    await page.keyboard.press('Escape')
    await page.getByRole('dialog').waitFor({ state: 'hidden' })
    assert.equal(await title.inputValue(), 'December 23 update')

    await button('Save entry').click()
    await workbench.getByRole('alert').getByText('Save unconfirmed. Try again.').waitFor()
    await page.reload()
    await button('Save entry').click()
    await workbench.getByText('Entry saved.', { exact: true }).waitFor()
    assert.deepEqual(requests[0], requests[1])
    assert.match(
      requests[1].body.entry.id,
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    )
    assert.deepEqual(requests[1].body.entry.inputs, ['Delivered the first review', ''])
    assert.equal(await button('Save entry').isDisabled(), true)
    await button('Clear for next').click()
    assert.equal(await output.inputValue(), '')
    await button('Open ' + existing.title).click()
    assert.equal(await output.inputValue(), existing.output)
    assert.equal(await progress.inputValue(), existing.inputs[0])
    assert.equal(await button('Save entry').isDisabled(), true)

    await button('Remove ' + existing.title).click()
    const removeDialog = page.getByRole('dialog', { name: 'Remove saved entry?' })
    await removeDialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    assert.equal(requests.length, 2)
    await button('Remove ' + existing.title).click()
    await removeDialog.getByRole('button', { name: 'Remove entry', exact: true }).click()
    await button('Open ' + existing.title).waitFor({ state: 'hidden' })
    assert.equal(await output.inputValue(), existing.output)
    assert.deepEqual(requests[2], {
      path: base + '/routines',
      body: { action: 'remove', space, id: existing.id },
    })
  })

  await t.test('explicit Codex disclosure, cancellation, and review without overwriting edits', async (t) => {
    const result = { title: 'Suggested title', output: 'Suggested paragraphs.' }
    const pending = Promise.withResolvers()
    const finished = Promise.withResolvers()
    t.after(pending.resolve)
    const { page, workbench, requests } = await setup(t, async (route, _request, count) => {
      if (count === 1) {
        await pending.promise
        await route
          .fulfill({ json: { result: { title: 'Canceled title', output: 'Canceled result.' } } })
          .catch(() => {})
        finished.resolve()
      } else {
        await route.fulfill({ json: { result } })
      }
    })
    const button = (name) => workbench.getByRole('button', { name, exact: true })
    const title = workbench.getByRole('textbox', { name: 'Entry title', exact: true })
    const output = workbench.getByRole('textbox', { name: 'Output', exact: true })
    const progress = workbench.getByRole('textbox', { name: 'Progress', exact: true })
    const picker = workbench.getByRole('combobox', { name: 'Codex account' })
    await picker.selectOption('review')
    await title.fill('My title')
    await output.fill('My written output')
    await progress.fill('First input')
    assert.equal(requests.length, 0)
    const describedBy = await button('Draft with Codex').getAttribute('aria-describedby')
    assert.match(
      await page.getByText('Drafting sends the routine name', { exact: false }).textContent(),
      /field labels and current inputs/,
    )
    assert.equal(
      await page.getByText('Drafting sends the routine name', { exact: false }).getAttribute('id'),
      describedBy,
    )

    const sent = page.waitForRequest((request) => request.url() === origin + base + '/routine-assist')
    await button('Draft with Codex').click()
    await sent
    await button('Cancel draft').click()
    pending.resolve()
    await finished.promise
    await workbench.getByText('Draft request canceled.', { exact: true }).waitFor()
    assert.equal(await title.inputValue(), 'My title')
    assert.equal(await output.inputValue(), 'My written output')
    assert.equal(await workbench.getByText('Canceled title', { exact: true }).count(), 0)

    await button('Draft with Codex').click()
    await button('Review draft').click()
    await workbench.getByRole('region', { name: 'Codex draft' }).getByText(result.output).waitFor()
    await progress.fill('Edited input')
    await workbench.getByText('Your inputs have changed since you requested this draft.').waitFor()
    assert.equal(await output.inputValue(), 'My written output')
    await button('Use draft').click()
    const replaceDialog = page.getByRole('dialog', { name: 'Replace title and output?' })
    await replaceDialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    assert.equal(await output.inputValue(), 'My written output')
    await button('Use draft').click()
    await replaceDialog.getByRole('button', { name: 'Replace with draft', exact: true }).click()
    assert.equal(await title.inputValue(), result.title)
    assert.equal(await output.inputValue(), result.output)
    assert.equal(await progress.inputValue(), 'Edited input')
    assert.deepEqual(
      requests,
      Array.from({ length: 2 }, () => ({
        path: base + '/routine-assist',
        body: { mode: 'draft', routine, inputs: ['First input', ''], account: 'review' },
      })),
    )
  })
})
