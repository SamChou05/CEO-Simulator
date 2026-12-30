import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/frontends/draftStore.ts', import.meta.url))],
  bundle: true,
  format: 'iife',
  globalName: 'draftStore',
  write: false,
})

async function browserContext(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium for local draft storage checks')
    return
  }
  t.after(() => browser.close())
  const context = await browser.newContext({ offline: true })
  await context.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
  await context.addInitScript({ content: outputFiles[0].text + '\nglobalThis.draftStore = draftStore' })
  return context
}

async function workspacePage(context) {
  const page = await context.newPage()
  await page.goto('https://relay.invalid/')
  return page
}

test('local drafts retain exact values across reloads and remain separate by canvas and workspace', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const [first, second] = await Promise.all([workspacePage(context), workspacePage(context)])
  const suffix = '\r\n \t\u0000🧪e\u0301\ud800 '
  const long = 'x'.repeat(128 * 1024 - suffix.length) + suffix
  const original = await first.evaluate((value) => {
    const draft = {
      id: crypto.randomUUID(),
      app: 'Editorial planner',
      stamp: 100,
      preview: false,
      updated: 101,
      fields: [
        { key: 'notes', label: 'Notes', kind: 'textarea', value },
        { key: 'approve', label: 'Approved', kind: 'checkbox', value: 'on', checked: false },
        { key: 'empty', label: '', kind: 'text', value: '' },
      ],
    }
    return { draft, written: draftStore.writeDraft('today', draft) }
  }, long)
  assert.equal(original.written, true)
  assert.equal(original.draft.fields[0].value, long)
  assert.deepEqual(await second.evaluate(() => draftStore.listDrafts('today')), [original.draft])

  const preview = await second.evaluate(() => {
    const draft = {
      id: crypto.randomUUID(),
      app: 'Editorial planner',
      stamp: 0,
      preview: true,
      updated: 102,
      fields: [{ key: 'notes', label: 'Notes', kind: 'textarea', value: 'Preview input' }],
    }
    return { draft, written: draftStore.writeDraft('today', draft) }
  })
  assert.equal(preview.written, true)
  await first.reload()
  const custom = 'custom-11111111-1111-4111-8111-111111111111'
  const coding = 'coding:22222222-2222-4222-8222-222222222222'
  const projectDraft = { ...original.draft, app: 'Coding notes', fields: [] }
  const reload = await first.evaluate(
    ({ draft, custom, coding, projectDraft }) => {
      const next = { ...draft, id: crypto.randomUUID(), updated: 103, fields: [] }
      return {
        next,
        today: draftStore.writeDraft('today', next),
        other: draftStore.writeDraft(custom, draft),
        demo: draftStore.writeDraft('coding:demo', draft),
        project: draftStore.writeDraft(coding, projectDraft),
        invalid: ['coding', 'coding:unknown', 'custom-unknown'].map((space) =>
          draftStore.writeDraft(space, draft),
        ),
        keys: localStorage.length,
      }
    },
    { draft: original.draft, custom, coding, projectDraft },
  )
  assert.equal(reload.today, true)
  assert.equal(reload.other, true)
  assert.equal(reload.demo, true)
  assert.equal(reload.project, true)
  assert.deepEqual(reload.invalid, [false, false, false])
  assert.equal(reload.keys, 6)
  assert.equal(new Set([original.draft.id, preview.draft.id, reload.next.id]).size, 3)
  assert.deepEqual(await second.evaluate(() => draftStore.listDrafts('today')), [
    reload.next,
    preview.draft,
    original.draft,
  ])
  assert.deepEqual(await first.evaluate((space) => draftStore.listDrafts(space), custom), [original.draft])
  assert.deepEqual(
    await second.evaluate((id) => draftStore.getDraft('today', id), original.draft.id),
    original.draft,
  )
  assert.equal(
    await second.evaluate((id) => draftStore.getDraft('content', id), original.draft.id),
    undefined,
  )
  assert.deepEqual(await first.evaluate(() => draftStore.listDrafts('coding:demo')), [original.draft])
  assert.deepEqual(await first.evaluate((space) => draftStore.listDrafts(space), coding), [projectDraft])
  assert.deepEqual(
    await second.evaluate(({ coding, id }) => draftStore.getDraft(coding, id), {
      coding,
      id: projectDraft.id,
    }),
    projectDraft,
  )
  assert.deepEqual(await first.evaluate(() => draftStore.listDrafts('coding')), [])
  assert.deepEqual(await first.evaluate(() => draftStore.listDrafts('content')), [])
})

test('local drafts reject stale removal, tolerate malformed entries and preserve earlier data at quota', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const page = await workspacePage(context)
  const result = await page.evaluate(() => {
    const space = 'operations'
    const field = { key: 'notes', label: 'Notes', kind: 'textarea', value: 'first edit' }
    const older = {
      id: crypto.randomUUID(),
      app: 'Tasks',
      stamp: 10,
      preview: false,
      updated: 20,
      fields: [field],
    }
    const neighbor = { ...older, id: crypto.randomUUID(), updated: 19 }
    const newer = { ...older, fields: [{ ...field, value: 'same millisecond, later edit' }] }
    const writes = [older, neighbor, newer].map((draft) => draftStore.writeDraft(space, draft))
    const staleDelete = draftStore.deleteDraft(space, older)
    const before = JSON.stringify(draftStore.listDrafts(space))
    const key = Object.keys(localStorage).find((key) => key.endsWith(newer.id))
    const malformedKey = key.slice(0, -newer.id.length) + crypto.randomUUID()
    const mismatchedKey = key.slice(0, -newer.id.length) + crypto.randomUUID()
    localStorage.setItem(malformedKey, '{bad')
    localStorage.setItem(mismatchedKey, localStorage.getItem(key))
    const malformed = [
      { ...newer, id: '../draft' },
      { ...newer, app: 10 },
      { ...newer, updated: Infinity },
      { ...newer, stamp: 0 },
      { ...newer, preview: true },
      { ...newer, fields: [{ ...field, checked: 1 }] },
      { ...newer, fields: [{ ...field, value: 'x'.repeat(128 * 1024 + 1) }] },
      { ...newer, fields: Array(1) },
    ].map((draft) => draftStore.writeDraft(space, draft))
    let quotaReached = false
    for (let size = 1024 * 1024; size >= 1; size /= 2) {
      for (let count = 0; count < 8; count++) {
        try {
          localStorage.setItem(`filler-${size}-${count}`, 'x'.repeat(size))
        } catch (error) {
          if (error.name !== 'QuotaExceededError') throw error
          quotaReached = true
          break
        }
      }
    }
    const huge = { ...newer, updated: 21, fields: [{ ...field, value: 'x'.repeat(128 * 1024) }] }
    const quotaReplace = draftStore.writeDraft(space, huge)
    const quotaInsert = draftStore.writeDraft(space, { ...huge, id: crypto.randomUUID() })
    const intact = before === JSON.stringify(draftStore.listDrafts(space))
    const skipsInvalid =
      localStorage.getItem(malformedKey) === '{bad' && localStorage.getItem(mismatchedKey) !== null
    const invalidReads = [
      draftStore.getDraft(space, 'bad-id'),
      draftStore.getDraft(space, mismatchedKey.slice(-36)),
    ]

    const exactDelete = draftStore.deleteDraft(space, draftStore.listDrafts(space)[0])
    const alreadyDeleted = draftStore.deleteDraft(space, newer)
    const deletedRead = draftStore.getDraft(space, newer.id)
    const remaining = draftStore.listDrafts(space)
    Object.defineProperty(window, 'localStorage', {
      get: () => {
        throw new DOMException('Storage denied', 'SecurityError')
      },
    })
    const denied = [
      draftStore.writeDraft(space, newer),
      draftStore.deleteDraft(space, newer),
      draftStore.listDrafts(space),
      draftStore.getDraft(space, newer.id),
    ]
    return {
      writes,
      staleDelete,
      malformed,
      quotaReached,
      quotaReplace,
      quotaInsert,
      intact,
      skipsInvalid,
      invalidReads,
      exactDelete,
      alreadyDeleted,
      deletedRead,
      remaining,
      neighbor,
      denied,
    }
  })
  assert.deepEqual(result.writes, [true, true, true])
  assert.equal(result.staleDelete, false)
  assert.ok(result.malformed.every((value) => value === false))
  assert.equal(result.quotaReached, true)
  assert.equal(result.quotaReplace, false)
  assert.equal(result.quotaInsert, false)
  assert.equal(result.intact, true)
  assert.equal(result.skipsInvalid, true)
  assert.deepEqual(result.invalidReads, [undefined, undefined])
  assert.equal(result.exactDelete, true)
  assert.equal(result.alreadyDeleted, false)
  assert.equal(result.deletedRead, undefined)
  assert.deepEqual(result.remaining, [result.neighbor])
  assert.deepEqual(result.denied, [false, false, [], undefined])
})

test('reviewed fields are separate, immutable and cannot be read as older automatic drafts', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const first = await workspacePage(context)
  const second = await workspacePage(context)
  const copy = await first.evaluate(() => {
    const draft = {
      id: crypto.randomUUID(),
      app: 'Reports',
      stamp: 11,
      preview: false,
      updated: 12,
      fields: [{ key: 'summary', label: 'Summary', kind: 'text', value: 'Reviewed' }],
      reviewed: true,
    }
    const normal = { ...draft, id: crypto.randomUUID() }
    delete normal.reviewed
    const saved = draftStore.writeDraft('operations', draft)
    const attempts = [
      draftStore.writeDraft('operations', { ...draft, updated: 15 }),
      draftStore.writeDraft('operations', { ...normal, id: draft.id }),
      draftStore.writeDraft('operations', { ...normal, reviewed: false }),
      draftStore.deleteDraft('operations', { ...normal, id: draft.id }),
    ]
    return {
      saved,
      attempts,
      draft,
      legacy: localStorage.getItem('relay:frontend-draft:1:operations:' + draft.id),
    }
  })
  assert.ok(copy.saved)
  assert.equal(copy.legacy, null)
  assert.deepEqual(copy.attempts, [false, false, false, false])
  assert.deepEqual(
    await second.evaluate((id) => draftStore.getDraft('operations', id), copy.draft.id),
    copy.draft,
  )
  assert.deepEqual(await second.evaluate(() => draftStore.listDrafts('operations')), [copy.draft])
  assert.equal(await second.evaluate((d) => draftStore.deleteDraft('operations', d), copy.draft), true)
  assert.deepEqual(await first.evaluate(() => draftStore.listDrafts('operations')), [])
})
