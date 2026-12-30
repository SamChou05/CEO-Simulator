import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const space = 'custom-11111111-1111-4111-8111-111111111111'
const otherSpace = 'custom-44444444-4444-4444-8444-444444444444'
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
const defaultRecord = { routine, entries: [existing] }
const versionOne = {
  revision: 1,
  routine,
  fieldIds: ['initial-0', 'initial-1'],
  layout: 'columns',
  accent: 'default',
}
const versionTwo = {
  revision: 2,
  routine: { ...routine, fields: ['Next actions', 'Progress'] },
  fieldIds: ['initial-1', 'added-progress'],
  layout: 'writing-first',
  accent: 'teal',
}
const restoredVersion = { ...versionOne, revision: 3 }

function draftTarget(page) {
  return page.evaluate((space) => {
    const copyId = JSON.parse(sessionStorage.getItem('relay:routine-draft:v1:' + space)).recoveryId
    const copy = JSON.parse(localStorage.getItem('relay:routine-recovery:v1:' + space + ':' + copyId))
    return { copyId, updated: copy.updatedAt }
  }, space)
}

function recoveryCopies(page) {
  return page.evaluate(
    (space) =>
      Object.keys(localStorage)
        .filter((key) => key.startsWith('relay:routine-recovery:v1:' + space + ':'))
        .map((key) => JSON.parse(localStorage.getItem(key)).editor),
    space,
  )
}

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
        const reportBusy = (busy) => { window.workbenchBusy = busy }
        const reviewed = () => { window.workbenchReviews = (window.workbenchReviews ?? 0) + 1 }
        window.showRoutine = (active = true, record = window.record, reviewEntry) => root.render(
          <div className="desk-stage">
            <header className="desk-top"><h1>{record.routine.name}</h1></header>
            <Workbench
              space={window.workspaceId}
              {...record}
              accounts={[
                { id: 'default', name: 'Default', provider: 'codex', online: true, signedIn: !window.offline },
                { id: 'review', name: 'Review account', provider: 'codex', online: true, signedIn: !window.offline },
              ]}
              active={active}
              onBusyChange={reportBusy}
              reviewEntry={reviewEntry}
              onReviewed={reviewed}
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

  async function setup(
    t,
    answer,
    { offline = false, record = defaultRecord, legacyDraft, context: persistent } = {},
  ) {
    const context =
      persistent ??
      (await browser.newContext({
        viewport: { width: 390, height: 844 },
        permissions: ['clipboard-read', 'clipboard-write'],
      }))
    if (legacyDraft) {
      await context.addInitScript(
        ({ origin, key, value }) => {
          if (location.origin !== origin) return
          if (!sessionStorage.getItem(key)) sessionStorage.setItem(key, JSON.stringify(value))
        },
        { origin, key: 'relay:routine-draft:v1:' + space, value: legacyDraft },
      )
    }
    let serverRecord = record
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
      if (url.origin === origin && ['/', '/other'].includes(url.pathname)) {
        return route.fulfill({
          contentType: 'text/html',
          body: `<meta name="viewport" content="width=device-width,initial-scale=1">
            <div id="root"></div><link rel="stylesheet" href="/app.css">
            <script>window.offline=${offline}
            window.workspaceId=${JSON.stringify(url.pathname === '/other' ? otherSpace : space)}
            window.record=${JSON.stringify(serverRecord)}</script><script src="/app.js"></script>`,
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
    async function setRecord(record, render = true) {
      serverRecord = record
      if (render) await page.evaluate((record) => window.showRoutine(true, record), record)
    }
    return { context, page, workbench, requests, setRecord }
  }

  await t.test(
    'a bottom-edge save failure stays visible with keyboard retry and the same request',
    async (t) => {
      const { page, workbench, requests } = await setup(t, (route, { body }, count) => {
        if (count === 1)
          return route.fulfill({ status: 503, json: { error: 'Save unavailable. Try again.' } })
        return route.fulfill({ json: { result: { ...body.entry, createdAt: existing.createdAt + 1000 } } })
      })
      await page.setViewportSize({ width: 1024, height: 640 })
      const title = workbench.getByRole('textbox', { name: 'Entry title' })
      const output = workbench.getByRole('textbox', { name: 'Output' })
      const save = workbench.getByRole('button', { name: 'Save entry' })
      await title.fill('Renewals')
      await output.fill('Three permits pending.')
      await save.focus()
      await save.evaluate((element) => element.scrollIntoView({ block: 'end' }))
      await page.keyboard.press('Enter')
      const alert = workbench.getByRole('alert').filter({ hasText: 'Save unavailable' })
      await alert.waitFor()
      await page.waitForFunction(() => document.activeElement?.textContent?.trim() === 'Save entry')
      for (const element of [save, alert]) {
        const box = await element.boundingBox()
        assert.ok(box.y >= 0 && box.y + box.height <= 640, JSON.stringify(box))
      }
      assert.equal(await title.inputValue(), 'Renewals')
      assert.equal(await output.inputValue(), 'Three permits pending.')
      await page.keyboard.press('Enter')
      await workbench.getByText('Entry saved.', { exact: true }).waitFor()
      assert.equal(requests.length, 2)
      assert.deepEqual(requests[0], requests[1])
    },
  )

  await t.test(
    'over-limit input, title and output survive recovery and can be copied and shortened',
    async (t) => {
      const { page, workbench, requests } = await setup(t, (route, { body }) =>
        route.fulfill({ json: { result: { ...body.entry, createdAt: existing.createdAt + 1000 } } }),
      )
      await page.setViewportSize({ width: 840, height: 560 })
      const title = workbench.getByRole('textbox', { name: 'Entry title', exact: true })
      const output = workbench.getByRole('textbox', { name: 'Output', exact: true })
      const progress = workbench.getByRole('textbox', { name: 'Progress', exact: true })
      const save = workbench.getByRole('button', { name: 'Save entry' })
      const tail = ' Keep the final condition.'
      const fields = [
        [progress, 8000],
        [title, 160],
        [output, 16000],
      ]
      for (const [field, limit] of fields) {
        await field.fill('x'.repeat(limit))
        await field.press('Control+End')
        await page.keyboard.insertText(tail)
        assert.equal(await field.inputValue(), 'x'.repeat(limit) + tail)
        assert.equal(await field.getAttribute('aria-invalid'), 'true')
        assert.match(
          await field.evaluate(
            (el) => document.getElementById(el.getAttribute('aria-describedby')).innerText,
          ),
          new RegExp(limit.toLocaleString('en-US') + '-character limit'),
        )
      }
      await workbench.getByRole('button', { name: 'Draft with Codex' }).click()
      assert.equal(await progress.evaluate((el) => el === document.activeElement), true)
      await page.reload()
      assert.equal(await workbench.getByRole('alert').count(), 3)
      await workbench.getByRole('button', { name: 'Copy output' }).click()
      await workbench.getByText('Output copied.', { exact: true }).waitFor()
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'x'.repeat(16000) + tail)
      for (const [field, limit] of fields) {
        assert.equal(await field.inputValue(), 'x'.repeat(limit) + tail)
        await save.click()
        assert.equal(await field.evaluate((el) => el === document.activeElement), true)
        assert.equal(requests.length, 0)
        await field.fill('x'.repeat(limit - tail.length) + tail)
      }
      assert.equal(await workbench.getByRole('alert').count(), 0)
      await save.click()
      await workbench.getByText('Entry saved.', { exact: true }).waitFor()
      assert.equal(requests.length, 1)
      const { entry } = requests[0].body
      assert.equal(entry.inputs[0], await progress.inputValue())
      assert.equal(entry.title, await title.inputValue())
      assert.equal(entry.output, await output.inputValue())
    },
  )

  await t.test(
    'an over-limit retired input stays recoverable through a failed save on a new version',
    async (t) => {
      const { page, workbench, requests, setRecord } = await setup(
        t,
        (route) => route.fulfill({ status: 503, json: { error: 'Please retry.' } }),
        { record: { ...defaultRecord, versions: [versionOne] } },
      )
      const previous = 'a'.repeat(8000) + 'Keep these notes.'
      await workbench.getByRole('textbox', { name: 'Progress', exact: true }).fill(previous)
      await workbench.getByRole('textbox', { name: 'Entry title' }).fill('First week')
      await workbench.getByRole('textbox', { name: 'Output' }).fill('Current output.')
      await setRecord({ ...defaultRecord, versions: [versionTwo, versionOne] })
      const retired = workbench.getByRole('region', { name: 'Retired inputs' }).getByRole('textbox')
      await retired.waitFor()
      const save = workbench.getByRole('button', { name: 'Save entry' })
      await save.click()
      await workbench.getByText('Please retry.').waitFor()
      await page.reload()
      assert.equal(await retired.inputValue(), previous)
      assert.deepEqual(requests[0].body.entry.inputs, ['', ''])
      assert.equal((await recoveryCopies(page))[0].fields[0].value, previous)
      await save.click()
      await workbench.getByText('Please retry.').waitFor()
      assert.deepEqual(requests[0], requests[1])
    },
  )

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
      { offline: true },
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
    const retry = await recoveryCopies(page)
    assert.equal(retry.length, 1)
    assert.equal(retry[0].pending.id, requests[0].body.entry.id)
    await page.reload()
    await button('Save entry').click()
    await workbench.getByText('Entry saved.', { exact: true }).waitFor()
    assert.deepEqual(requests[0], requests[1])
    assert.deepEqual(await recoveryCopies(page), [])
    assert.equal(await workbench.getByRole('region', { name: 'Draft recovery' }).count(), 0)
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
    await page.waitForFunction(() => window.workbenchBusy === true)
    await button('Cancel draft').click()
    await page.waitForFunction(() => window.workbenchBusy === false)
    pending.resolve()
    await finished.promise
    await workbench.getByText('Draft request canceled.', { exact: true }).waitFor()
    assert.equal(await title.inputValue(), 'My title')
    assert.equal(await output.inputValue(), 'My written output')
    assert.equal(await workbench.getByText('Canceled title', { exact: true }).count(), 0)

    await button('Draft with Codex').click()
    await button('Review draft').click()
    assert.equal(await page.evaluate(() => window.workbenchBusy), true)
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
    await page.waitForFunction(() => window.workbenchBusy === false)
    assert.equal(await title.inputValue(), result.title)
    assert.equal(await output.inputValue(), result.output)
    assert.equal(await progress.inputValue(), 'Edited input')
    assert.deepEqual(
      requests,
      Array.from({ length: 2 }, () => ({
        path: base + '/routine-assist',
        body: { mode: 'draft', space, revision: 1, routine, inputs: ['First input', ''], account: 'review' },
      })),
    )
  })

  await t.test(
    'migrates legacy drafts by field ID, reads original history, and recovers stale saves',
    async (t) => {
      const oldEntry = { ...existing, revision: 1 }
      const prior = { routine: versionTwo.routine, entries: [oldEntry], versions: [versionTwo, versionOne] }
      const restored = { routine, entries: [oldEntry], versions: [restoredVersion, versionTwo, versionOne] }
      const legacyDraft = {
        title: 'Private draft',
        output: 'Written before customization',
        inputs: ['Original progress', 'Original next steps'],
      }
      const saveRejected = Promise.withResolvers()
      const allowRemove = Promise.withResolvers()
      t.after(() => {
        saveRejected.resolve()
        allowRemove.resolve()
      })
      const { page, workbench, requests, setRecord } = await setup(
        t,
        async (route, request) => {
          if (request.path === base + '/routine-assist') {
            return route.fulfill({
              json: { result: { title: 'Suggestion', output: 'Drafted from active inputs.' } },
            })
          }
          if (request.body.action === 'save' && request.body.revision === 2) {
            await saveRejected.promise
            return route.fulfill({
              status: 409,
              json: { error: 'This routine has changed. Open the latest version before trying again.' },
            })
          }
          if (request.body.action === 'remove') {
            await allowRemove.promise
            return route.fulfill({ json: { result: { id: request.body.id } } })
          }
          return route.fulfill({
            json: {
              result: {
                ...request.body.entry,
                revision: request.body.revision,
                createdAt: existing.createdAt + 1000,
              },
            },
          })
        },
        { record: prior, legacyDraft },
      )
      const inputs = workbench.getByRole('region', { name: 'Inputs', exact: true })
      const retired = workbench.getByRole('region', { name: 'Retired inputs', exact: true })
      const title = workbench.getByRole('textbox', { name: 'Entry title', exact: true })
      const button = (name) => workbench.getByRole('button', { name, exact: true })
      const field = (section, name) => section.getByRole('textbox', { name, exact: true })

      await page.setViewportSize({ width: 1220, height: 900 })
      assert.equal(await workbench.getAttribute('data-layout'), 'writing-first')
      assert.equal(await workbench.getAttribute('data-accent'), 'teal')
      assert.equal(
        await workbench.locator('.routine-layout > :first-child').getAttribute('class'),
        'routine-writing',
      )
      assert.equal(
        await button('Save entry').evaluate((el) => getComputedStyle(el).backgroundColor),
        'rgb(15, 118, 110)',
      )
      assert.equal(await title.inputValue(), legacyDraft.title)
      assert.equal(await field(inputs, 'Next actions').inputValue(), 'Original next steps')
      assert.equal(await field(inputs, 'Progress').inputValue(), '')
      assert.equal(await field(retired, 'Progress').inputValue(), 'Original progress')

      await button('Open ' + existing.title).click()
      const savedEntry = page.getByRole('dialog', { name: 'Saved entry', exact: true })
      assert.equal(await field(savedEntry, 'Progress').inputValue(), existing.inputs[0])
      assert.equal(await field(savedEntry, 'Next steps').inputValue(), existing.inputs[1])
      assert.equal(await field(savedEntry, 'Output').inputValue(), existing.output)
      await savedEntry.getByRole('button', { name: 'Close', exact: true }).click()
      assert.equal(await title.inputValue(), legacyDraft.title)

      await field(inputs, 'Progress').fill('New field draft')
      await button('Draft with Codex').click()
      await button('Dismiss draft').waitFor()
      assert.deepEqual(requests[0], {
        path: base + '/routine-assist',
        body: {
          mode: 'draft',
          space,
          revision: 2,
          routine: versionTwo.routine,
          inputs: ['Original next steps', 'New field draft'],
        },
      })
      await button('Dismiss draft').click()
      await button('Save entry').click()
      await page.waitForFunction(() => window.workbenchBusy === true)
      await setRecord(restored, false)
      saveRejected.resolve()
      await workbench
        .getByRole('alert')
        .getByText(/Reload this page/)
        .waitFor()
      await page.waitForFunction(() => window.workbenchBusy === false)
      assert.equal(await button('Save entry').isDisabled(), true)
      assert.equal(await button('Draft with Codex').isDisabled(), true)
      assert.equal(requests[1].body.revision, 2)
      assert.deepEqual(requests[1].body.entry.inputs, ['Original next steps', 'New field draft'])

      await page.reload()
      assert.equal(await field(inputs, 'Progress').inputValue(), 'Original progress')
      assert.equal(await field(inputs, 'Next steps').inputValue(), 'Original next steps')
      assert.equal(await field(retired, 'Progress').inputValue(), 'New field draft')
      assert.equal(await title.inputValue(), legacyDraft.title)
      await button('Save entry').click()
      await workbench.getByText('Entry saved.', { exact: true }).waitFor()
      assert.equal(requests[2].body.revision, 3)
      assert.notEqual(requests[2].body.entry.id, requests[1].body.entry.id)
      assert.deepEqual(requests[2].body.entry.inputs, legacyDraft.inputs)
      assert.equal(await field(retired, 'Progress').inputValue(), 'New field draft')
      const retained = await recoveryCopies(page)
      assert.equal(retained.length, 1)
      assert.equal(retained[0].pending, undefined)
      assert.equal(retained[0].entryId, requests[2].body.entry.id)
      assert.ok(retained[0].fields.some((field) => field.value === 'New field draft'))

      const versionFour = { ...restoredVersion, revision: 4, layout: 'stacked', accent: 'amber' }
      const incoming = {
        ...oldEntry,
        id: '33333333-3333-4333-8333-333333333333',
        title: 'Another saved entry',
        revision: 4,
      }
      const latest = {
        ...restored,
        versions: [versionFour, ...restored.versions],
        entries: [incoming, oldEntry],
      }
      await setRecord(latest)
      await button('Open ' + incoming.title).waitFor()
      await button('Open ' + legacyDraft.title).waitFor()
      assert.equal(await workbench.getAttribute('data-layout'), 'stacked')
      assert.equal(
        await workbench
          .locator('.routine-layout')
          .evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length),
        1,
      )
      assert.equal(await field(retired, 'Progress').inputValue(), 'New field draft')

      await button('Remove ' + existing.title).click()
      await page
        .getByRole('dialog', { name: 'Remove saved entry?' })
        .getByRole('button', { name: 'Remove entry' })
        .click()
      await page.waitForFunction(() => window.workbenchBusy === true)
      allowRemove.resolve()
      await page.waitForFunction(() => window.workbenchBusy === false)
      await setRecord(latest)
      assert.equal(await button('Open ' + existing.title).count(), 0)
      assert.equal(await title.inputValue(), legacyDraft.title)
    },
  )

  await t.test(
    'two windows keep separate drafts and recover or discard only after explicit review',
    async (t) => {
      const { context, page, requests } = await setup(t, (route) => route.abort())
      const textbox = (page, name) => page.getByRole('textbox', { name, exact: true })
      const button = (page, name) => page.getByRole('button', { name, exact: true })
      const review = (page) => page.getByRole('dialog', { name: 'Review browser draft' })
      const recovery = (page) => page.getByRole('region', { name: 'Draft recovery' })
      const popup = context.waitForEvent('page')
      await page.evaluate(() => window.open(location.href, '_blank', 'popup,noopener'))
      const other = await popup
      await textbox(other, 'Entry title').waitFor()

      await textbox(page, 'Entry title').fill('Window one')
      await textbox(page, 'Output').fill('Only in the first window')
      await button(other, 'Review draft: Window one').waitFor()
      assert.equal(await textbox(other, 'Output').inputValue(), '')
      await textbox(other, 'Entry title').fill('Window two')
      await textbox(other, 'Output').fill('Only in the second window')
      await button(page, 'Review draft: Window two').waitFor()
      assert.equal(await textbox(page, 'Output').inputValue(), 'Only in the first window')

      await other.reload()
      assert.equal(await textbox(other, 'Output').inputValue(), 'Only in the second window')
      assert.equal(await recovery(other).getByRole('button').count(), 1)
      await button(other, 'Review draft: Window one').click()
      assert.equal(await textbox(review(other), 'Output').inputValue(), 'Only in the first window')
      assert.equal(await other.locator('.routine-entry textarea').inputValue(), 'Only in the second window')

      await textbox(page, 'Output').fill('First window edited after review')
      await button(review(other), 'Reopen draft').click()
      await review(other)
        .getByRole('alert')
        .getByText(/changed or was cleared/)
        .waitFor()
      await button(review(other), 'Close').click()
      await page.close()

      await button(other, 'Review draft: Window one').click()
      assert.equal(await textbox(review(other), 'Output').inputValue(), 'First window edited after review')
      await button(review(other), 'Reopen draft').click()
      assert.equal(await textbox(other, 'Output').inputValue(), 'First window edited after review')
      await button(other, 'Review draft: Window two').click()
      assert.equal(await textbox(review(other), 'Output').inputValue(), 'Only in the second window')
      await button(review(other), 'Discard draft').click()
      await button(
        other.getByRole('dialog', { name: 'Discard this browser draft?' }),
        'Discard draft',
      ).click()
      await recovery(other).waitFor({ state: 'hidden' })

      const isolated = await context.newPage()
      await isolated.goto(origin + '/other')
      assert.equal(await textbox(isolated, 'Output').inputValue(), '')
      assert.equal(await recovery(isolated).count(), 0)
      assert.deepEqual(requests, [])
    },
  )

  await t.test(
    'reopens a closed browser profile and remaps active and retired values by field ID',
    async (t) => {
      const profile = await mkdtemp(join(tmpdir(), 'relay-routine-profile-'))
      let firstContext
      let secondContext
      try {
        firstContext = await chromium.launchPersistentContext(profile)
        const first = await setup(t, (route) => route.abort(), {
          context: firstContext,
          record: { ...defaultRecord, versions: [versionOne] },
        })
        await first.page.getByRole('textbox', { name: 'Entry title', exact: true }).fill('Before closing')
        await first.page.getByRole('textbox', { name: 'Output', exact: true }).fill('Unsubmitted writing')
        await first.page.getByRole('textbox', { name: 'Progress', exact: true }).fill('Retired progress')
        await first.page.getByRole('textbox', { name: 'Next steps', exact: true }).fill('Kept steps')
        await firstContext.close()

        secondContext = await chromium.launchPersistentContext(profile)
        const revised = { ...defaultRecord, routine: versionTwo.routine, versions: [versionTwo, versionOne] }
        const reopened = await setup(t, (route) => route.abort(), { context: secondContext, record: revised })
        const { page, workbench } = reopened
        await workbench.getByRole('button', { name: 'Review draft: Before closing', exact: true }).waitFor()
        const output = workbench.getByRole('textbox', { name: 'Output', exact: true })
        assert.equal(await output.inputValue(), '')
        await workbench.getByRole('button', { name: 'Review draft: Before closing', exact: true }).click()
        const review = page.getByRole('dialog', { name: 'Review browser draft' })
        assert.equal(
          await review.getByRole('textbox', { name: 'Progress', exact: true }).inputValue(),
          'Retired progress',
        )
        await review.getByRole('button', { name: 'Reopen draft', exact: true }).click()
        assert.equal(await output.inputValue(), 'Unsubmitted writing')
        const inputs = workbench.getByRole('region', { name: 'Inputs', exact: true })
        const retired = workbench.getByRole('region', { name: 'Retired inputs', exact: true })
        assert.equal(
          await inputs.getByRole('textbox', { name: 'Next actions', exact: true }).inputValue(),
          'Kept steps',
        )
        assert.equal(await inputs.getByRole('textbox', { name: 'Progress', exact: true }).inputValue(), '')
        assert.equal(
          await retired.getByRole('textbox', { name: 'Progress', exact: true }).inputValue(),
          'Retired progress',
        )

        await reopened.setRecord({ ...defaultRecord, versions: [restoredVersion, versionTwo, versionOne] })
        await retired.waitFor({ state: 'hidden' })
        assert.equal(
          await inputs.getByRole('textbox', { name: 'Progress', exact: true }).inputValue(),
          'Retired progress',
        )
        await workbench.getByRole('button', { name: 'Clear for next', exact: true }).click()
        await page
          .getByRole('dialog', { name: 'Clear this draft?' })
          .getByRole('button', { name: 'Clear draft' })
          .click()
        const fresh = await secondContext.newPage()
        await fresh.goto(origin)
        assert.equal(await fresh.getByRole('textbox', { name: 'Output', exact: true }).inputValue(), '')
        assert.equal(await fresh.getByRole('region', { name: 'Draft recovery' }).count(), 0)
        assert.deepEqual(first.requests, [])
        assert.deepEqual(reopened.requests, [])
      } finally {
        await firstContext?.close()
        await secondContext?.close()
        await rm(profile, { recursive: true, force: true })
      }
    },
  )

  await t.test('Today reviews an exact browser draft and preserves the current edit', async (t) => {
    const { context, page, workbench, requests } = await setup(t, (route) => route.abort())
    const other = await context.newPage()
    await other.goto(origin)
    const field = (root, name) => root.getByRole('textbox', { name, exact: true })
    const dialog = page.getByRole('dialog', { name: 'Review browser draft' })
    const entry = workbench.getByRole('form', { name: 'Entry', exact: true })
    await field(entry, 'Entry title').fill('Draft in this tab')
    await field(entry, 'Output').fill('Keep my current writing')
    await field(other, 'Entry title').fill('Draft selected in Today')
    await field(other, 'Output').fill('The exact saved copy')
    await page.getByRole('button', { name: 'Review draft: Draft selected in Today', exact: true }).waitFor()

    const target = await draftTarget(other)
    const show = (reviewEntry, active = true, name = routine.name) =>
      page.evaluate(
        ({ reviewEntry, active, name }) =>
          window.showRoutine(
            active,
            { ...window.record, routine: { ...window.record.routine, name } },
            reviewEntry,
          ),
        { reviewEntry, active, name },
      )
    const acknowledged = (count) => page.waitForFunction((n) => window.workbenchReviews === n, count)

    await show(target, false)
    await workbench.waitFor({ state: 'hidden' })
    assert.equal(await dialog.count(), 0)
    assert.equal(await page.evaluate(() => window.workbenchReviews ?? 0), 0)
    await show(target)
    await dialog.waitFor()
    await acknowledged(1)
    assert.equal(await field(dialog, 'Output').inputValue(), 'The exact saved copy')
    assert.equal(await field(entry, 'Output').inputValue(), 'Keep my current writing')
    await dialog.getByRole('button', { name: 'Close', exact: true }).click()
    await show(target, true, 'Routine re-rendered')
    await page.getByRole('heading', { name: 'Routine re-rendered', exact: true }).waitFor()
    assert.equal(await dialog.count(), 0)
    assert.equal(await page.evaluate(() => window.workbenchReviews), 1)

    await show({ ...target, updated: target.updated - 1 })
    await workbench
      .getByRole('alert')
      .getByText(/draft changed or was cleared/i)
      .waitFor()
    await acknowledged(2)
    assert.equal(await dialog.count(), 0)
    assert.equal(await field(entry, 'Output').inputValue(), 'Keep my current writing')

    await show(target)
    await dialog.getByRole('button', { name: 'Reopen draft', exact: true }).click()
    await acknowledged(3)
    assert.equal(await field(entry, 'Output').inputValue(), 'The exact saved copy')
    await workbench.getByRole('button', { name: 'Review draft: Draft in this tab', exact: true }).waitFor()

    await show(undefined, true, 'Target acknowledged')
    await page.getByRole('heading', { name: 'Target acknowledged', exact: true }).waitFor()
    await workbench.getByRole('button', { name: 'Copy output', exact: true }).focus()
    await show(target)
    await workbench.getByRole('status').getByText('This draft is already open in this tab.').waitFor()
    await acknowledged(4)
    assert.equal(await field(entry, 'Entry title').evaluate((el) => document.activeElement === el), true)
    assert.equal(await dialog.count(), 0)

    const copyOutput = workbench.getByRole('button', { name: 'Copy output', exact: true })
    await copyOutput.focus()
    await show({ ...target, updated: target.updated - 1 })
    await workbench
      .getByRole('alert')
      .getByText(/draft changed or was cleared/i)
      .waitFor()
    await acknowledged(5)
    assert.equal(await copyOutput.evaluate((el) => document.activeElement === el), true)
    assert.equal(await dialog.count(), 0)
    assert.deepEqual(requests, [])
  })

  await t.test('save shortcuts respect the focused entry, frozen preview and hidden workspace', async (t) => {
    const record = { routine: versionTwo.routine, versions: [versionTwo, versionOne], entries: [existing] }
    const { page, workbench, requests, setRecord } = await setup(t, (r) => r.abort(), { record })
    await page.setViewportSize({ width: 1180, height: 780 })
    const output = workbench.getByRole('textbox', { name: 'Output', exact: true })
    const open = workbench.getByRole('button', { name: 'Open ' + existing.title })
    const preview = page.getByRole('dialog', { name: 'Save a copy' })
    const original = page.getByRole('dialog', { name: 'Saved entry' })
    const edit = 'Unfinished work on a different project'
    await output.fill(edit)
    const recovery = await draftTarget(page)
    await open.press('Meta+s')
    assert.equal(await preview.locator('pre').textContent(), existing.output)
    await preview.getByText('Saved output', { exact: true }).waitFor()
    await page.keyboard.press('Escape')
    await preview.waitFor({ state: 'hidden' })
    assert.ok(await open.evaluate((el) => document.activeElement === el))

    await open.click()
    await original.getByRole('button', { name: 'Save a copy', exact: true }).click()
    assert.equal(await preview.locator('pre').textContent(), existing.output)
    await preview.getByRole('button', { name: 'Cancel' }).click()
    await original.getByRole('button', { name: 'Close' }).click()
    assert.equal(await output.inputValue(), edit)

    await output.press('Control+s')
    await preview.getByText('Current output', { exact: true }).waitFor()
    await setRecord({ ...record, entries: [] })
    await workbench.locator('.routine-history li').waitFor({ state: 'detached' })
    assert.equal(await preview.locator('pre').textContent(), edit)
    await page.evaluate(() => window.showRoutine(false))
    await preview.waitFor({ state: 'hidden' })
    const handled = await page.evaluate(() =>
      ['f', 's'].map(
        (key) =>
          !window.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: true, cancelable: true })),
      ),
    )
    assert.deepEqual(handled, [false, false])
    await page.evaluate(() => window.showRoutine())
    assert.equal(await output.inputValue(), edit)
    assert.deepEqual(await draftTarget(page), recovery)
    assert.equal(await preview.count(), 0)
    assert.deepEqual(requests, [])
  })

  await t.test('a delayed receipt matches every input before replacing a pending review', async (t) => {
    const { context, page, workbench, setRecord, requests } = await setup(t, (route) => route.abort())
    const field = (root, name) => root.getByRole('textbox', { name, exact: true })
    const click = (root, name) => root.getByRole('button', { name, exact: true }).click()
    const other = await context.newPage()
    await other.goto(origin)
    await field(page, 'Output').fill('Separate unfinished request')
    await field(other, 'Entry title').fill('Warehouse move')
    await field(other, 'Progress').fill('14 shipments')
    await field(other, 'Output').fill('Delivery receipt attached.')
    await click(other, 'Save entry')
    await other.locator('.routine-entry [role=alert]').waitFor()
    const target = await draftTarget(other)
    await other.close()
    await workbench.getByRole('button', { name: 'Review draft: Warehouse move' }).waitFor()
    await page.evaluate((copy) => window.showRoutine(true, window.record, copy), target)
    const draft = page.getByRole('dialog', { name: 'Review browser draft' })
    await draft.waitFor()
    const saved = { ...requests[0].body.entry, createdAt: existing.createdAt + 1000 }
    await setRecord({ routine, entries: [{ ...saved, inputs: ['12 shipments', ''] }] })
    await workbench
      .locator('.routine-history li')
      .filter({ hasText: saved.title })
      .waitFor({ state: 'attached' })
    assert.equal(await field(draft, 'Progress').inputValue(), '14 shipments')
    assert.equal((await recoveryCopies(page)).length, 2)
    await setRecord({ routine, entries: [saved] })
    const receipt = page.getByRole('dialog', { name: 'Saved entry' })
    assert.equal(await field(receipt, 'Progress').inputValue(), '14 shipments')
    await click(receipt, 'Open entry')
    await click(page.getByRole('dialog', { name: 'Open saved entry?' }), 'Open entry')
    assert.equal(await field(workbench, 'Output').inputValue(), saved.output)
    assert.deepEqual(
      (await recoveryCopies(page)).map((copy) => copy.output),
      ['Separate unfinished request'],
    )
    assert.equal(requests.length, 1)
  })

  await t.test('Today waits for a pending save before reviewing a browser draft', async (t) => {
    const allowSave = Promise.withResolvers()
    const { context, page, workbench, requests } = await setup(t, async (route, request) => {
      await allowSave.promise
      return route.fulfill({
        json: { result: { ...request.body.entry, createdAt: existing.createdAt + 1000 } },
      })
    })
    const other = await context.newPage()
    await other.goto(origin)
    await other.getByRole('textbox', { name: 'Entry title', exact: true }).fill('Saved elsewhere')
    await workbench.getByRole('button', { name: 'Review draft: Saved elsewhere', exact: true }).waitFor()
    const target = await draftTarget(other)
    const dialog = page.getByRole('dialog', { name: 'Review browser draft' })
    await workbench.getByRole('textbox', { name: 'Entry title', exact: true }).fill('Saving now')
    await workbench.getByRole('textbox', { name: 'Output', exact: true }).fill('Save first')
    await workbench.getByRole('button', { name: 'Save entry', exact: true }).click()
    await page.waitForFunction(() => window.workbenchBusy)
    try {
      await page.evaluate((target) => {
        const record = { ...window.record, routine: { ...window.record.routine, name: 'Save in progress' } }
        window.showRoutine(true, record, target)
      }, target)
      await page.getByRole('heading', { name: 'Save in progress', exact: true }).waitFor()
      assert.equal(await dialog.count(), 0)
      assert.equal(await page.evaluate(() => window.workbenchReviews ?? 0), 0)
    } finally {
      allowSave.resolve()
    }
    await dialog.getByRole('heading', { name: 'Saved elsewhere', exact: true }).waitFor()
    await page.waitForFunction(() => window.workbenchReviews === 1)
    assert.equal(await workbench.locator('.routine-entry input').inputValue(), 'Saving now')
    assert.deepEqual(
      requests.map(({ body }) => body.action),
      ['save'],
    )
  })
})
