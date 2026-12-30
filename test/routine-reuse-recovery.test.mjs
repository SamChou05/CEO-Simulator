import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const origin = 'https://relay.invalid'
const space = 'custom-11111111-1111-4111-8111-111111111111'
const prefix = 'relay:routine-recovery:v1:' + space + ':'
const sessionKey = 'relay:routine-draft:v1:' + space
const definition = { name: 'Follow-up', instructions: 'Draft a follow-up.', fields: ['Notes'] }
const id = 'aaaabbbb-4444-4444-8444-111111111111'
const saved = { title: 'Previous entry', output: 'Previous output', inputs: ['Previous notes'], id }
const fields = (value) => [{ id: 'initial-0', label: 'Notes', value }]
const unfinished = {
  title: 'Unfinished follow-up',
  output: 'My private draft output',
  fields: fields('My private working notes'),
  entryId: id,
  pending: { id: 'aaaabbbb-5555-4555-8555-111111111111', revision: 1 },
}
const repeated = { title: '', output: '', fields: fields(saved.inputs[0]) }
const fromSaved = { title: saved.title, output: saved.output, fields: fields(saved.inputs[0]), entryId: id }

const root = fileURLToPath(new URL('..', import.meta.url))
const { outputFiles } = await build({
  absWorkingDir: root,
  bundle: true,
  write: false,
  stdin: {
    resolveDir: root,
    contents: `
      import React, { useEffect } from 'react'
      import { createRoot } from 'react-dom/client'
      import { useWorkspaceDrafts } from './src/routines/workspaceDrafts'
      import { routineDraftChanged, useRoutineDraft } from './src/routines/workbench/recovery'
      import { initialVersion } from './src/routines/workbench/model'
      const space = ${JSON.stringify(space)}
      const definition = ${JSON.stringify(definition)}
      const spaces = [{ id: space, name: definition.name, routine: true }]
      const version = initialVersion(definition)
      window.changedCopies = []
      window.addEventListener(routineDraftChanged, (event) => window.changedCopies.push(event.detail))
      function Harness() {
        const recovery = useRoutineDraft(space, version)
        const index = useWorkspaceDrafts(spaces, true)
        useEffect(() => { window.recovery = recovery; window.index = index })
        return null
      }
      createRoot(document.body).render(React.createElement(Harness))
    `,
  },
})

async function fixture(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium for routine recovery checks')
    return
  }
  t.after(() => browser.close())
  const context = await browser.newContext({ offline: true })
  await context.route(origin + '/', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }),
  )
  await context.addInitScript({
    content: `document.addEventListener('DOMContentLoaded', () => {
    ${outputFiles[0].text}
  })`,
  })
  return async () => {
    const page = await context.newPage()
    page.setDefaultTimeout(5000)
    await page.goto(origin)
    await page.waitForFunction(() => !!window.recovery)
    return page
  }
}

const write = (page, editor, keep = true) =>
  page.evaluate(({ editor, keep }) => window.recovery.write(editor, keep), { editor, keep })
const start = (page, editor, keep = true) =>
  page.evaluate(({ editor, keep }) => window.recovery.startDraft(editor, keep), { editor, keep })
const active = (page) => page.evaluate(() => window.recovery.recoveryId)
const editor = (page) => page.evaluate(() => window.recovery.editor)
const stored = (page) => page.evaluate((key) => sessionStorage.getItem(key), sessionKey)
const copies = (page) =>
  page.evaluate(
    (prefix) =>
      Object.fromEntries(
        Object.keys(localStorage)
          .filter((key) => key.startsWith(prefix))
          .map((key) => [key.slice(prefix.length), JSON.parse(localStorage.getItem(key))]),
      ),
    prefix,
  )
const waitForCopies = (page, ids) =>
  page.waitForFunction(
    (ids) =>
      window.index.drafts
        .map(({ copyId }) => copyId)
        .sort()
        .join() === ids.toSorted().join(),
    ids,
  )
const blockBackupWrites = (page) =>
  page.evaluate((prefix) => {
    const write = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (this === localStorage && key.startsWith(prefix))
        throw new DOMException('Full', 'QuotaExceededError')
      return write.call(this, key, value)
    }
  }, prefix)

test('reusing inputs gives the new draft its own copy and keeps the exact prior edit', async (t) => {
  const open = await fixture(t)
  if (!open) return
  const page = await open()
  await write(page, unfinished)
  const prior = await active(page)
  assert.ok(prior)
  const before = await copies(page)
  assert.equal(await start(page, repeated), true)
  const next = await active(page)
  assert.ok(next)
  assert.notEqual(next, prior)
  const after = await copies(page)
  assert.deepEqual(Object.keys(after).sort(), [prior, next].sort())
  assert.deepEqual(after[prior], before[prior])
  assert.deepEqual(after[next].editor, repeated)
  assert.equal(after[next].replaces, undefined)
  assert.deepEqual(await page.evaluate(() => window.recovery.copies.map(({ id }) => id)), [prior])
  await waitForCopies(page, [prior, next])
  assert.deepEqual(await page.evaluate(() => window.changedCopies), [prefix + prior, prefix + next])
  await page.reload()
  await page.waitForFunction((id) => window.recovery?.recoveryId === id, next)
  assert.deepEqual(await editor(page), repeated)

  assert.equal(await start(page, fromSaved, false), true)
  assert.equal(await active(page), undefined)
  assert.deepEqual(await editor(page), fromSaved)
  assert.deepEqual(await copies(page), after)
})

test('a replaced cross-window snapshot is preserved once when starting or opening another entry', async (t) => {
  const open = await fixture(t)
  if (!open) return
  const one = await open()
  await write(one, unfinished)
  const old = await active(one)
  const two = await open()
  const three = await open()
  for (const page of [two, three]) {
    assert.equal(await page.evaluate((id) => window.recovery.resume(id, false), old), 'resumed')
  }
  const newer = { ...unfinished, output: 'A new edit from the other tab' }
  await write(two, newer)
  const other = await active(two)
  const before = await copies(one)
  assert.equal(before[old], undefined)
  assert.equal(before[other].replaces, old)

  assert.equal(await start(one, fromSaved), true)
  assert.equal(await active(one), undefined)
  assert.deepEqual(await editor(one), fromSaved)
  const after = await copies(one)
  const [preserved] = Object.keys(after).filter((id) => id !== other)
  assert.ok(preserved)
  assert.notEqual(preserved, old)
  assert.deepEqual(after[preserved].editor, unfinished)
  assert.equal(after[preserved].replaces, undefined)
  assert.deepEqual(after[other], before[other])
  await waitForCopies(one, [preserved, other])

  assert.equal(await start(three, repeated), true)
  const next = await active(three)
  const complete = await copies(three)
  assert.deepEqual(Object.keys(complete).sort(), [preserved, other, next].sort())
  assert.deepEqual(complete[preserved], after[preserved])
  assert.deepEqual(complete[other], before[other])
  await waitForCopies(three, [preserved, other, next])
})

test('recovering a failed edit after reload supersedes only the original snapshot', async (t) => {
  const open = await fixture(t)
  if (!open) return
  const page = await open()
  const newer = { ...unfinished, output: 'Newer text from the session' }
  await write(page, unfinished)
  const prior = await active(page)
  const snapshot = (await copies(page))[prior]
  await blockBackupWrites(page)
  await write(page, newer)
  assert.equal(JSON.parse(await stored(page)).pendingRecovery, snapshot.updatedAt)
  assert.deepEqual((await copies(page))[prior], snapshot)
  await page.reload()
  await page.waitForFunction(() => !!window.recovery)
  assert.deepEqual(await editor(page), newer)
  await page.evaluate(() => window.recovery.ensureCopy())
  const recovered = await active(page)
  assert.ok(recovered)
  assert.notEqual(recovered, prior)
  assert.deepEqual((await copies(page))[recovered].editor, newer)
  assert.equal((await copies(page))[prior], undefined)
  await waitForCopies(page, [recovered])
  assert.equal(await start(page, fromSaved), true)
  await waitForCopies(page, [recovered])
})

test('a failed edit opens independently when another window has already replaced its predecessor', async (t) => {
  const open = await fixture(t)
  if (!open) return
  const page = await open()
  const other = await open()
  await write(page, unfinished)
  const prior = await active(page)
  assert.equal(await other.evaluate((id) => window.recovery.resume(id, false), prior), 'resumed')
  await blockBackupWrites(page)
  const failedEdit = { ...unfinished, output: 'Only in the failed session' }
  await write(page, failedEdit)
  await write(other, { ...unfinished, output: 'An edit made in the other window' })
  const otherId = await active(other)
  const otherCopy = (await copies(page))[otherId]
  assert.equal(otherCopy.replaces, prior)
  await page.reload()
  await page.waitForFunction(() => !!window.recovery)
  assert.equal(await start(page, fromSaved), true)
  const after = await copies(page)
  const [preserved] = Object.keys(after).filter((id) => id !== otherId)
  assert.ok(preserved)
  assert.deepEqual(after[preserved].editor, failedEdit)
  assert.equal(after[preserved].replaces, undefined)
  assert.deepEqual(after[otherId], otherCopy)
  await waitForCopies(page, [otherId, preserved])
})

test('a failed local or session write rolls back only staged copies and leaves the active edit', async (t) => {
  const open = await fixture(t)
  if (!open) return
  const page = await open()
  await write(page, repeated)
  await write(page, unfinished, false)
  const beforeSession = await stored(page)
  // Leave an unrelated durable copy in place to verify rollback never removes it.
  const other = await open()
  await write(other, { ...repeated, fields: fields('Other window draft') })
  const otherId = await active(other)
  const before = await copies(page)
  assert.equal(Object.keys(before).length, 1)
  await page.evaluate(
    ({ prefix, sessionKey }) => {
      const setItem = Storage.prototype.setItem
      window.failDraftWrite = (where) => {
        let localWrites = 0
        Storage.prototype.setItem = function (key, value) {
          if (
            (where === 'local' && this === localStorage && key.startsWith(prefix) && ++localWrites === 2) ||
            (where === 'session' && this === sessionStorage && key === sessionKey)
          )
            throw new DOMException('Test quota failure', 'QuotaExceededError')
          return setItem.call(this, key, value)
        }
      }
      window.restoreDraftWrites = () => {
        Storage.prototype.setItem = setItem
      }
      window.changedCopies.length = 0
    },
    { prefix, sessionKey },
  )

  for (const where of ['local', 'session']) {
    await page.evaluate((where) => window.failDraftWrite(where), where)
    assert.equal(await start(page, repeated), false)
    assert.deepEqual(await editor(page), unfinished)
    assert.equal(await stored(page), beforeSession)
    assert.deepEqual(await copies(page), before)
  }
  assert.equal(await start(page, fromSaved), false)
  assert.deepEqual(await editor(page), unfinished)
  assert.deepEqual(await copies(page), before)
  assert.deepEqual(await page.evaluate(() => window.changedCopies), [])
  await page.evaluate(() => window.restoreDraftWrites())
  await waitForCopies(page, [otherId])
  assert.equal(await start(page, repeated), true)
  assert.notEqual(await active(page), otherId)
  assert.deepEqual((await copies(page))[otherId], before[otherId])
})

test('invalid drafts leave the browser session and recovery untouched', async (t) => {
  const open = await fixture(t)
  if (!open) return
  const page = await open()
  await write(page, unfinished)
  const beforeSession = await stored(page)
  const before = await copies(page)
  const invalid = [
    { ...repeated, fields: [] },
    { ...repeated, output: 'a'.repeat(16001) },
    { ...repeated, fields: [...fields('First'), ...fields('Duplicate')] },
    { ...repeated, pending: unfinished.pending },
    { ...repeated, entryId: 'bad-id' },
    { ...fromSaved, output: '' },
  ]
  for (const draft of invalid) assert.equal(await start(page, draft), false)
  assert.deepEqual(await editor(page), unfinished)
  assert.equal(await stored(page), beforeSession)
  assert.deepEqual(await copies(page), before)
})
