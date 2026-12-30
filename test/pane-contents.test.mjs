import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const origin = 'https://relay.invalid/'
const { outputFiles } = await build({
  absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
  stdin: {
    contents: `export * from './src/panes/layout'; export * from './src/panes/contents'`,
    resolveDir: fileURLToPath(new URL('..', import.meta.url)),
    sourcefile: 'pane-contents-tests.js',
  },
  bundle: true,
  write: false,
  format: 'iife',
  globalName: 'paneStore',
})
const bundle = outputFiles[0].text
const { paneStore } = await import(
  'data:text/javascript,' + encodeURIComponent(`${bundle}\nexport { paneStore }`)
)

async function browserContext(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!String(error).includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium for pane content storage checks')
    return
  }
  t.after(() => browser.close())
  const context = await browser.newContext({ offline: true })
  await context.route(origin, (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
  return context
}

async function open(context) {
  const page = await context.newPage()
  await page.goto(origin)
  await page.addScriptTag({ content: bundle })
  return page
}

const call = (page, key, ...args) => page.evaluate(({ key, args }) => paneStore[key](...args), { key, args })
const attempt = (page, key, ...args) =>
  page.evaluate(
    async ({ key, args }) => {
      try {
        return { ok: true, value: await paneStore[key](...args) }
      } catch (error) {
        return { ok: false, name: error.name, message: error.message }
      }
    },
    { key, args },
  )

async function reject(page, key, ...args) {
  const result = await attempt(page, key, ...args)
  assert.equal(result.ok, false, `Expected ${key} to reject`)
  return result
}

const space = 'today'
const activeProject = (layout) => layout.projects.find(({ id }) => id === layout.current)
const openTabs = (project) => paneStore.panes(project.root).flatMap(({ tabs }) => tabs)
const byKind = (layout, kind) => openTabs(activeProject(layout)).find((tab) => tab.kind === kind)
const content = ({ id }, extra = {}) => ({ tab: id, revision: 0, text: '', url: '', messages: [], ...extra })
const edit = ({ tab, revision, text }, after) => ({ tab, revision, before: text, after })

async function start(page, ...kinds) {
  const root = await call(page, 'loadLayout', space)
  const pane = activeProject(root).focus
  const next = kinds.reduce(
    (layout, kind) => paneStore.applyCommand(layout, { type: 'add', pane, kind }),
    root,
  )
  return call(page, 'saveLayout', root, next)
}

async function saveCommand(page, layout, command) {
  const next = paneStore.applyCommand(layout, command)
  assert.notEqual(next, layout)
  return call(page, 'saveLayout', layout, next)
}

test('content saves compare revisions across windows and stay separate from the layout', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const first = await open(context)
  const second = await open(context)
  const base = await start(first, 'document', 'chat')
  const doc = byKind(base, 'document')
  const chat = byKind(base, 'chat')
  const workspace = byKind(base, 'workspace')
  const original = content(doc, { text: 'Draft with exact spacing.\r\n\t' })
  assert.deepEqual(await call(second, 'loadContents', space), {})
  const saved = await call(first, 'saveContent', space, original)
  assert.deepEqual(saved, { ...original, revision: 1 })
  const chatSaved = await call(
    first,
    'saveContent',
    space,
    content(chat, {
      messages: [
        { role: 'user', text: 'Keep the dateline.' },
        { role: 'assistant', text: 'Okay, keeping it.' },
      ],
    }),
  )
  assert.deepEqual(await call(second, 'loadContents', space), { [doc.id]: saved, [chat.id]: chatSaved })

  await call(first, 'loadLayout', 'operations')
  await reject(first, 'saveContent', 'operations', original)
  await reject(first, 'saveContent', space, content({ id: randomUUID() }, { text: 'No tab here.' }))
  await reject(first, 'saveContent', space, content(workspace, { text: 'Workspace tabs hold no content.' }))
  await reject(first, 'saveContent', space, { ...saved, messages: chatSaved.messages })
  assert.deepEqual(await call(first, 'loadContents', 'operations'), {})

  const writes = await Promise.all([
    attempt(first, 'saveContent', space, { ...saved, text: 'First window' }),
    attempt(second, 'saveContent', space, { ...saved, text: 'Second window' }),
  ])
  assert.deepEqual(writes.map(({ ok }) => ok).sort(), [false, true])
  const winner = writes.find(({ ok }) => ok).value
  assert.equal(winner.revision, 2)
  assert.deepEqual(await call(first, 'loadContents', space), { [doc.id]: winner, [chat.id]: chatSaved })
  assert.deepEqual(await call(second, 'loadLayout', space), base)
})

test('review reads only selected visible sources in the same snapshot as their layout', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const page = await open(context)
  const other = await open(context)
  const layout = await start(page, 'document', 'chat')
  const doc = byKind(layout, 'document')
  const chat = byKind(layout, 'chat')
  const first = await call(page, 'saveContent', space, content(doc, { text: 'Private outline' }))
  await call(page, 'saveContent', space, content(chat, { text: 'Unsent note' }))
  const inspect = (...ids) => call(other, 'loadReviewSources', space, ids)
  assert.deepEqual(await inspect(doc.id), { layout, rows: {} })
  const activated = await saveCommand(page, layout, { type: 'activate', tab: doc.id })
  assert.deepEqual(await inspect(chat.id, doc.id), { layout: activated, rows: { [doc.id]: first } })
  const separate = await saveCommand(page, activated, { type: 'project', name: 'Separate client' })
  assert.deepEqual(await inspect(chat.id, doc.id), { layout: separate, rows: {} })
  await reject(other, 'loadReviewSources', space, ['bad id'])
})

test('reviews require exact source revisions and before text, including for an unsaved document', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const page = await open(context)
  const firstLayout = await start(page, 'document', 'chat')
  const firstProject = activeProject(firstLayout)
  const outsideProject = paneStore.applyCommand(firstLayout, { type: 'project', name: 'Another project' })
  const outsideDocLayout = paneStore.applyCommand(outsideProject, {
    type: 'add',
    pane: activeProject(outsideProject).focus,
    kind: 'document',
  })
  const outsideDoc = content(byKind(outsideDocLayout, 'document'))
  const base = await call(
    page,
    'saveLayout',
    firstLayout,
    paneStore.applyCommand(outsideDocLayout, {
      type: 'switch',
      project: firstProject.id,
    }),
  )
  const doc = content(byKind(base, 'document'))
  const chat = content(byKind(base, 'chat'))
  const proposed = edit(doc, 'Reviewed first draft.\n')

  await reject(page, 'applyReview', firstLayout, [], [proposed], [doc, chat])
  await reject(page, 'applyReview', base, [], [{ ...proposed, before: 'Different snapshot' }], [doc, chat])
  await reject(page, 'applyReview', base, [], [edit(outsideDoc, 'Wrong project')], [outsideDoc])
  assert.equal(await call(page, 'canUndoReview', space), false)
  assert.deepEqual(await call(page, 'loadContents', space), {})
  const applied = await call(page, 'applyReview', base, [], [proposed], [doc, chat])
  const saved = await call(page, 'loadContents', space)
  assert.deepEqual(saved[doc.tab], { ...doc, revision: 1, text: proposed.after })
  assert.equal(saved[chat.tab], undefined)
  assert.deepEqual(await call(page, 'loadLayout', space), applied)

  const newerChat = await call(page, 'saveContent', space, { ...chat, text: 'An independent draft' })
  await reject(
    page,
    'applyReview',
    applied,
    [],
    [edit(saved[doc.tab], 'Must not land')],
    [saved[doc.tab], chat],
  )
  assert.deepEqual(await call(page, 'loadContents', space), { ...saved, [chat.tab]: newerChat })
  const undone = await call(page, 'undoReview', applied)
  const afterUndo = await call(page, 'loadContents', space)
  assert.equal(afterUndo[doc.tab]?.text ?? '', '')
  assert.deepEqual(afterUndo[chat.tab], newerChat)
  assert.deepEqual(await call(page, 'loadLayout', space), undone)
  assert.equal(await call(page, 'canUndoReview', space), false)
})

test('document undo survives inspection and restores only the text in its own project', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const page = await open(context)
  const startLayout = await start(page, 'document')
  const main = startLayout.current
  const other = await saveCommand(page, startLayout, { type: 'project', name: 'Separate client' })
  const back = await saveCommand(page, other, { type: 'switch', project: main })
  const first = activeProject(back).focus
  const base = await saveCommand(page, back, { type: 'split', pane: first, axis: 'row', kind: 'chat' })
  const doc = await call(page, 'saveContent', space, content(byKind(base, 'document'), { text: 'Original' }))
  const applied = await call(page, 'applyReview', base, [], [edit(doc, 'Changed')], [doc])
  const focused = await saveCommand(page, applied, { type: 'focus', pane: first })
  assert.equal(await call(page, 'canUndoReview', space), true)
  assert.equal((await reject(page, 'undoReview', applied)).name, 'StaleLayoutError')
  const activated = await saveCommand(page, focused, { type: 'activate', tab: byKind(base, 'workspace').id })
  const full = await saveCommand(page, activated, { type: 'maximize', pane: first })
  const collapsed = await saveCommand(page, full, { type: 'sidebar' })
  const switched = await saveCommand(page, collapsed, { type: 'switch', project: other.current })
  assert.equal(await call(page, 'canUndoReview', space), false)
  await reject(page, 'undoReview', switched)
  const returned = await saveCommand(page, switched, { type: 'switch', project: main })
  const added = await saveCommand(page, returned, { type: 'add', pane: first, kind: 'chat' })
  const chat = activeProject(added).root.first.tabs.at(-1)
  const draft = await call(page, 'saveContent', space, content(chat, { text: 'Unsent follow-up' }))
  const current = await saveCommand(page, added, { type: 'rename', tab: doc.tab, title: 'Launch plan' })
  const reopened = await open(context)
  assert.deepEqual(await call(reopened, 'undoDetails', space), {
    revision: current.revision,
    label: 'Undo in Main · Launch plan',
  })
  assert.equal(await call(reopened, 'canUndoReview', space), true)
  const undone = await call(reopened, 'undoReview', current)
  assert.deepEqual(undone, { ...current, revision: current.revision + 1 })
  assert.deepEqual((await call(page, 'loadContents', space))[doc.tab], { ...doc, revision: 3 })
  assert.deepEqual((await call(page, 'loadContents', space))[chat.id], draft)
  assert.equal(await call(page, 'canUndoReview', space), false)
})

test('undo restores approved edits and parks tabs added by the review without dropping drafts', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const page = await open(context)
  const base = await start(page, 'document')
  const doc = await call(
    page,
    'saveContent',
    space,
    content(byKind(base, 'document'), { text: 'Before review.' }),
  )
  const target = activeProject(base).focus
  const next = await call(
    page,
    'applyReview',
    base,
    [{ type: 'split', pane: target, axis: 'column', kind: 'chat' }],
    [edit(doc, 'Approved replacement.')],
    [doc],
  )
  assert.equal(await call(page, 'canUndoReview', space), true)
  assert.equal(next.revision, base.revision + 1)
  assert.equal(paneStore.panes(activeProject(next).root).length, 2)
  const added = byKind(next, 'chat')
  const draft = await call(page, 'saveContent', space, content(added, { text: 'Keep this new chat draft.' }))
  const changed = (await call(page, 'loadContents', space))[doc.tab]
  assert.equal(changed.text, 'Approved replacement.')
  const inspected = await saveCommand(page, next, { type: 'focus', pane: target })
  assert.equal(await call(page, 'canUndoReview', space), true)
  const undone = await call(page, 'undoReview', inspected)
  assert.deepEqual(activeProject(undone).root, activeProject(base).root)
  assert.deepEqual(activeProject(undone).parked, [added])
  const contents = await call(page, 'loadContents', space)
  assert.equal(contents[doc.tab].text, doc.text)
  assert.ok(contents[doc.tab].revision > changed.revision)
  assert.deepEqual(contents[added.id], draft)
  assert.equal(await call(page, 'canUndoReview', space), false)
  await reject(page, 'undoReview', undone)
  const reopened = await call(
    page,
    'saveLayout',
    undone,
    paneStore.applyCommand(undone, { type: 'restore', tab: added.id }),
  )
  assert.deepEqual(byKind(reopened, 'chat'), added)
  assert.deepEqual((await call(page, 'loadContents', space))[added.id], draft)
})

test('review transactions roll back open panes, edited content, and undo on a storage failure', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const page = await open(context)
  const base = await start(page, 'document')
  const doc = await call(
    page,
    'saveContent',
    space,
    content(byKind(base, 'document'), { text: 'Committed draft.' }),
  )
  const commands = [{ type: 'split', pane: activeProject(base).focus, axis: 'row', kind: 'chat' }]
  const edits = [edit(doc, 'Must roll back.')]
  const failed = await page.evaluate(
    async ({ base, commands, edits, doc }) => {
      const original = IDBObjectStore.prototype.put
      let called = false
      IDBObjectStore.prototype.put = function (...args) {
        if (this.name === 'undo') {
          called = true
          throw new DOMException('Injected undo write failure', 'QuotaExceededError')
        }
        return original.apply(this, args)
      }
      try {
        const rejected = await paneStore.applyReview(base, commands, edits, [doc]).then(
          () => false,
          () => true,
        )
        return { called, rejected }
      } finally {
        IDBObjectStore.prototype.put = original
      }
    },
    { base, commands, edits, doc },
  )
  assert.deepEqual(failed, { called: true, rejected: true })
  assert.deepEqual(await call(page, 'loadLayout', space), base)
  assert.deepEqual(await call(page, 'loadContents', space), { [doc.tab]: doc })
  assert.equal(await call(page, 'canUndoReview', space), false)

  const applied = await call(page, 'applyReview', base, commands, [edit(doc, 'Approved edit.')], [doc])
  const split = activeProject(applied).root.id
  const resized = await saveCommand(page, applied, { type: 'resize', split, ratio: 0.65 })
  assert.equal((await call(page, 'undoDetails', space)).partial, true)
  const inspectedAgain = await saveCommand(page, resized, { type: 'resize', split, ratio: 0.5 })
  assert.equal((await call(page, 'undoDetails', space)).partial, true)
  await reject(page, 'undoReview', applied)
  const newerLayout = await call(page, 'undoReview', inspectedAgain)
  assert.deepEqual(newerLayout, { ...inspectedAgain, revision: inspectedAgain.revision + 1 })
  assert.deepEqual(await call(page, 'loadLayout', space), newerLayout)
  assert.equal((await call(page, 'loadContents', space))[doc.tab].text, doc.text)
  const currentDoc = (await call(page, 'loadContents', space))[doc.tab]
  const latestReview = await call(
    page,
    'applyReview',
    newerLayout,
    [],
    [edit(currentDoc, 'Another reviewed edit.')],
    [currentDoc],
  )
  const latestDoc = (await call(page, 'loadContents', space))[doc.tab]
  const later = await call(page, 'saveContent', space, { ...latestDoc, text: 'Newer direct edit.' })
  const inspected = await saveCommand(page, latestReview, { type: 'sidebar' })
  assert.equal(await call(page, 'canUndoReview', space), false)
  assert.equal((await reject(page, 'undoReview', inspected)).name, 'StaleContentError')
  assert.deepEqual(await call(page, 'loadContents', space), { [doc.tab]: later })
  assert.deepEqual(await call(page, 'loadLayout', space), inspected)
})

test('resize undo preserves navigation in every project and the unsent chat across reload', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const page = await open(context)
  const main = await start(page, 'document')
  const other = await saveCommand(page, main, { type: 'project', name: 'Separate client' })
  const chat = byKind(other, 'chat')
  const opened = await saveCommand(page, other, {
    type: 'add',
    pane: activeProject(other).focus,
    kind: 'document',
  })
  const back = await saveCommand(page, opened, { type: 'switch', project: main.current })
  const first = activeProject(back).focus
  const two = await saveCommand(page, back, { type: 'split', pane: first, axis: 'row', kind: 'document' })
  const base = await saveCommand(page, two, {
    type: 'split',
    pane: activeProject(two).focus,
    axis: 'column',
    kind: 'chat',
  })
  const split = activeProject(base).root.second
  const applied = await call(
    page,
    'applyReview',
    base,
    [{ type: 'resize', split: split.id, ratio: 0.66 }],
    [],
    [],
  )
  assert.equal(activeProject(applied).root.second.ratio, 0.66)
  const switched = await saveCommand(page, applied, { type: 'switch', project: other.current })
  const selected = await saveCommand(page, switched, { type: 'activate', tab: chat.id })
  const draft = await call(page, 'saveContent', space, content(chat, { text: 'Unsent follow-up' }))
  assert.equal(await call(page, 'canUndoReview', space), false)
  const returned = await saveCommand(page, selected, { type: 'switch', project: main.current })
  const collapsed = await saveCommand(page, returned, { type: 'sidebar' })
  const current = await saveCommand(page, collapsed, { type: 'activate', tab: byKind(base, 'workspace').id })
  const reopened = await open(context)
  assert.equal(await call(reopened, 'canUndoReview', space), true)
  assert.equal((await reject(page, 'undoReview', applied)).name, 'StaleLayoutError')
  const expected = structuredClone(current)
  activeProject(expected).root.second.ratio = split.ratio
  expected.revision++
  assert.deepEqual(await call(reopened, 'undoReview', current), expected)
  const latest = await open(context)
  assert.deepEqual(await call(latest, 'loadLayout', space), expected)
  assert.deepEqual((await call(latest, 'loadContents', space))[chat.id], draft)
  assert.equal(await call(latest, 'canUndoReview', space), false)
})

test('layout undo reverts reviewed navigation but keeps later choices on surviving panes', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const page = await open(context)
  const main = await start(page, 'document', 'chat')
  const first = activeProject(main).focus
  const split = await saveCommand(page, main, { type: 'split', pane: first, axis: 'row', kind: 'dashboard' })
  const second = activeProject(split).focus
  const base = await saveCommand(page, split, { type: 'maximize', pane: second })
  const commands = [{ type: 'sidebar' }, { type: 'activate', tab: byKind(base, 'document').id }]
  const reviewed = await call(page, 'applyReview', base, commands, [], [])
  assert.equal(activeProject(reviewed).maximized, undefined)
  assert.equal(activeProject(reviewed).focus, first)
  const undone = await call(page, 'undoReview', reviewed)
  assert.deepEqual(undone, { ...base, revision: reviewed.revision + 1 })
  const again = await call(page, 'applyReview', undone, commands, [], [])
  const selected = await saveCommand(page, again, { type: 'activate', tab: byKind(again, 'workspace').id })
  const latest = await saveCommand(page, selected, { type: 'maximize', pane: first })
  const restored = await call(page, 'undoReview', latest)
  assert.deepEqual(restored, { ...latest, collapsed: base.collapsed, revision: latest.revision + 1 })
})

test('undo falls back to a surviving pane when the newly selected tab and maximized pane are removed', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const page = await open(context)
  const base = await start(page, 'document')
  const pane = activeProject(base).focus
  const applied = await call(
    page,
    'applyReview',
    base,
    [
      { type: 'add', pane, kind: 'chat' },
      { type: 'activate', tab: byKind(base, 'workspace').id },
      { type: 'split', pane, axis: 'row', kind: 'dashboard' },
    ],
    [],
    [],
  )
  const chat = byKind(applied, 'chat')
  const selected = await saveCommand(page, applied, { type: 'activate', tab: chat.id })
  const current = await saveCommand(page, selected, { type: 'maximize', pane: activeProject(applied).focus })
  const restored = await call(page, 'undoReview', current)
  assert.deepEqual(activeProject(restored), {
    ...activeProject(base),
    parked: [chat, byKind(applied, 'dashboard')],
  })
})

test('a partial approval checks every selected snapshot, including same-revision unsaved work', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const page = await open(context)
  const peer = await open(context)
  const initial = await start(page, 'document')
  const split = await saveCommand(page, initial, {
    type: 'split',
    pane: activeProject(initial).focus,
    axis: 'row',
    kind: 'document',
  })
  const base = await saveCommand(page, split, {
    type: 'split',
    pane: activeProject(split).focus,
    axis: 'column',
    kind: 'chat',
  })
  const [target, source] = openTabs(activeProject(base)).filter((tab) => tab.kind === 'document')
  const chat = byKind(base, 'chat')
  const draft = await call(page, 'saveContent', space, content(target, { text: 'Delivery date' }))
  const reference = await call(peer, 'saveContent', space, content(source, { text: 'Friday' }))
  const transcript = await call(
    peer,
    'saveContent',
    space,
    content(chat, {
      messages: [
        { role: 'user', text: 'Confirmed?' },
        { role: 'assistant', text: 'Yes' },
      ],
    }),
  )
  const selected = [draft, reference, transcript]
  const changes = [edit(draft, 'Deliver on Monday')]
  const original = await call(peer, 'loadContents', space)
  // Pending local work retains its last saved revision until IndexedDB commits.
  const changed = [
    [draft, { ...reference, text: 'Monday' }, transcript],
    [
      draft,
      reference,
      { ...transcript, messages: [transcript.messages[0], { role: 'assistant', text: 'No' }] },
    ],
  ]
  for (const expected of changed) {
    const error = await reject(page, 'applyReview', base, [], changes, expected)
    assert.equal(error.name, 'StaleContentError')
  }
  assert.deepEqual(await call(peer, 'loadContents', space), original)
  assert.deepEqual(await call(peer, 'loadLayout', space), base)
  assert.equal(await call(peer, 'canUndoReview', space), false)
  const versions = ['Deliver on Friday', 'Confirm for Friday']
  const attempts = await Promise.all(
    [page, peer].map((window, index) =>
      attempt(window, 'applyReview', base, [], [edit(draft, versions[index])], selected),
    ),
  )
  const winner = attempts.findIndex(({ ok }) => ok)
  assert.notEqual(winner, -1)
  assert.equal(attempts[1 - winner].name, 'StaleLayoutError')
  const applied = attempts[winner].value
  const after = await call(peer, 'loadContents', space)
  assert.equal(after[draft.tab].text, versions[winner])
  assert.deepEqual(after[reference.tab], reference)
  assert.deepEqual(after[transcript.tab], transcript)
  const newer = await call(peer, 'saveContent', space, { ...after[draft.tab], text: 'Edited elsewhere' })
  assert.equal((await reject(page, 'undoReview', applied)).name, 'StaleContentError')
  assert.deepEqual((await call(peer, 'loadContents', space))[draft.tab], newer)
})

test('a partial approval cannot write an excluded document or ignore a newly saved source', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const page = await open(context)
  const peer = await open(context)
  const initial = await start(page, 'document')
  const base = await saveCommand(page, initial, {
    type: 'split',
    pane: activeProject(initial).focus,
    axis: 'row',
    kind: 'document',
  })
  const [target, source] = openTabs(activeProject(base)).filter((tab) => tab.kind === 'document')
  const draft = await call(page, 'saveContent', space, content(target, { text: 'Original' }))
  const { rows } = await call(page, 'loadReviewSources', space, [target.id, source.id])
  const changes = [edit(draft, 'Updated')]
  const commands = [{ type: 'add', pane: activeProject(base).focus, kind: 'chat' }]
  await reject(page, 'applyReview', base, commands, changes, [rows[source.id]])
  const saved = await call(peer, 'saveContent', space, content(source, { text: 'New source' }))
  assert.equal(
    (await reject(page, 'applyReview', base, commands, changes, Object.values(rows))).name,
    'StaleContentError',
  )
  assert.deepEqual(await call(peer, 'loadContents', space), { [target.id]: draft, [source.id]: saved })
  assert.deepEqual(await call(peer, 'loadLayout', space), base)
  assert.equal(await call(peer, 'canUndoReview', space), false)
  const approved = await call(page, 'applyReview', base, [], changes, [draft])
  assert.equal((await call(peer, 'loadContents', space))[target.id].text, 'Updated')
  await call(peer, 'undoReview', approved)
  assert.deepEqual((await call(page, 'loadContents', space))[source.id], saved)
})

test('recovering a parked chat is atomic, project-scoped and cannot duplicate an interrupted save', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const page = await open(context)
  const peer = await open(context)
  const base = await start(page, 'chat')
  const chat = byKind(base, 'chat')
  const original = await call(page, 'saveContent', space, content(chat, { text: 'Current editor' }))
  const copy = content(chat, {
    text: '  Wait for approval.  ',
    messages: [
      { role: 'user', text: 'Which proof?' },
      { role: 'assistant', text: 'The second one.' },
    ],
  })
  const target = randomUUID()
  const parked = await saveCommand(page, base, { type: 'close', tab: chat.id })
  const other = await saveCommand(peer, parked, { type: 'project', name: 'Other client' })
  await reject(page, 'recoverContent', parked, target, copy)
  await reject(page, 'recoverContent', other, target, copy)
  const current = await saveCommand(peer, other, { type: 'switch', project: base.current })
  await reject(page, 'recoverContent', current, target, { ...copy, url: 'https://example.org' })
  assert.deepEqual(await call(page, 'loadContents', space), { [chat.id]: original })
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'layouts') {
        IDBObjectStore.prototype.put = put
        throw Error('Simulated layout write failure')
      }
      return put.apply(this, args)
    }
  })
  await reject(page, 'recoverContent', current, target, copy)
  assert.deepEqual(await call(peer, 'loadLayout', space), current)
  assert.deepEqual(await call(peer, 'loadContents', space), { [chat.id]: original })
  const race = await Promise.all([page, peer].map((p) => attempt(p, 'recoverContent', current, target, copy)))
  assert.equal(race.filter((r) => r.ok).length, 1)
  const next = await call(page, 'loadLayout', space)
  const saved = byKind(next, 'chat')
  assert.equal(saved.id, target)
  assert.notEqual(saved.threadId, chat.threadId)
  assert.deepEqual(activeProject(next).parked, [chat])
  await reject(peer, 'recoverContent', next, target, copy)
  assert.deepEqual(await call(page, 'loadLayout', space), next)
  assert.deepEqual(await call(peer, 'loadContents', space), {
    [chat.id]: original,
    [target]: { ...copy, tab: target, revision: 1 },
  })
})

test('recovery preserves a reviewed layout undo and keeps later changes to the recovered tab', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const page = await open(context)
  const base = await start(page, 'document')
  const doc = byKind(base, 'document')
  const original = await call(page, 'saveContent', space, content(doc, { text: 'Original date' }))
  const commands = [{ type: 'split', pane: activeProject(base).focus, axis: 'row', kind: 'chat' }]
  const applied = await call(
    page,
    'applyReview',
    base,
    commands,
    [edit(original, 'Revised date')],
    [original],
  )
  const id = randomUUID()
  const copy = { ...original, text: 'Private competing edit' }
  const next = await call(page, 'recoverContent', applied, id, copy)
  const saved = await call(page, 'loadContents', space)
  assert.equal(saved[doc.id].text, 'Revised date')
  assert.equal(saved[id].text, copy.text)
  const latest = await call(page, 'saveContent', space, { ...saved[id], text: 'Edited after recovery' })
  const reopened = await open(context)
  assert.equal(await call(reopened, 'canUndoReview', space), true)
  const undone = await call(reopened, 'undoReview', next)
  assert.equal(activeProject(undone).root.type, 'pane')
  assert.equal(activeProject(undone).parked.filter((t) => t.id === id).length, 1)
  const restored = await saveCommand(reopened, undone, { type: 'restore', tab: id })
  assert.equal(activeProject(restored).root.active, id)
  const contents = await call(reopened, 'loadContents', space)
  assert.equal(contents[doc.id].text, original.text)
  assert.deepEqual(contents[id], latest)
})

test('another client can review, add panes and undo without retiring the first project’s review', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const page = await open(context)
  const base = await start(page, 'document')
  const first = await call(
    page,
    'saveContent',
    space,
    content(byKind(base, 'document'), { text: 'May launch' }),
  )
  const split = { type: 'split', pane: activeProject(base).focus, axis: 'row', kind: 'chat' }
  const approved = await call(page, 'applyReview', base, [split], [edit(first, 'June launch')], [first])
  const draft = await call(
    page,
    'saveContent',
    space,
    content(byKind(approved, 'chat'), { text: 'Unsent client A note' }),
  )
  const second = await saveCommand(page, approved, { type: 'project', name: 'Willow' })
  assert.equal(await call(page, 'canUndoReview', space), false)
  const other = await saveCommand(page, second, {
    type: 'add',
    pane: activeProject(second).focus,
    kind: 'document',
  })
  const doc = await call(
    page,
    'saveContent',
    space,
    content(byKind(other, 'document'), { text: 'July launch' }),
  )
  const reviewed = await call(
    page,
    'applyReview',
    other,
    [{ ...split, pane: activeProject(other).focus }],
    [edit(doc, 'August launch')],
    [doc],
  )
  const back = await saveCommand(page, reviewed, { type: 'switch', project: base.current })
  const peer = await open(context)
  assert.equal((await call(peer, 'undoDetails', space))?.label, 'Undo in Main · Document, pane layout')
  assert.equal((await reject(page, 'undoReview', reviewed)).name, 'StaleLayoutError')
  const undone = await call(peer, 'undoReview', back)
  assert.deepEqual(activeProject(undone).root, activeProject(base).root)
  assert.deepEqual(undone.projects[1], activeProject(reviewed))
  assert.equal(await call(page, 'canUndoReview', space), false)
  const rows = await call(page, 'loadContents', space)
  assert.equal(rows[first.tab].text, first.text)
  assert.equal(rows[doc.tab].text, 'August launch')
  assert.deepEqual(rows[draft.tab], draft)
  const returned = await saveCommand(page, undone, { type: 'switch', project: other.current })
  assert.equal((await call(peer, 'undoDetails', space))?.label, 'Undo in Willow · Document, pane layout')
  const last = await call(page, 'undoReview', returned)
  assert.deepEqual(activeProject(last).root, activeProject(other).root)
  assert.deepEqual(last.projects[0], activeProject(undone))
  assert.equal((await call(peer, 'loadContents', space))[doc.tab].text, doc.text)
})

test('an already focused pane does not block edits or replace an earlier undo by itself', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const page = await open(context)
  const base = await start(page, 'document')
  const doc = content(byKind(base, 'document'))
  const focus = { type: 'focus', pane: activeProject(base).focus }
  const approved = await call(page, 'applyReview', base, [focus], [edit(doc, 'Revised')], [doc])
  assert.deepEqual(await call(page, 'applyReview', approved, [focus], [], []), approved)
  assert.equal((await call(page, 'undoDetails', space)).label, 'Undo in Main · Document')
  await call(page, 'undoReview', approved)
  assert.equal((await call(page, 'loadContents', space))[doc.tab].text, '')
})

test('a workspace-keyed review stays with its original project and is consumed only once', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const page = await open(context)
  const base = await start(page, 'document')
  const doc = content(byKind(base, 'document'))
  const next = await call(page, 'applyReview', base, [], [edit(doc, 'Saved last month')], [doc])
  await page.evaluate(async (base) => {
    const db = await paneStore.openDatabase()
    const tx = db.transaction('undo', 'readwrite')
    const history = tx.objectStore('undo')
    history.delete([base.space, base.current])
    history.put(
      {
        revision: base.revision + 1,
        previous: base,
        applied: null,
        edits: [{ tab: base.projects[0].root.active, revision: 1, before: '' }],
      },
      base.space,
    )
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve
      tx.onabort = reject
    })
    db.close()
  }, base)
  const other = await saveCommand(page, next, { type: 'project', name: 'New client' })
  assert.equal(await call(page, 'canUndoReview', space), false)
  const after = await call(
    page,
    'applyReview',
    other,
    [{ type: 'add', pane: activeProject(other).focus, kind: 'document' }],
    [],
    [],
  )
  const back = await saveCommand(page, after, { type: 'switch', project: base.current })
  const undo = await call(page, 'undoReview', back)
  assert.equal((await call(page, 'loadContents', space))[doc.tab].text, '')
  assert.equal(await call(page, 'canUndoReview', space), false)
  await saveCommand(page, undo, { type: 'switch', project: other.current })
  assert.equal(await call(page, 'canUndoReview', space), true)
})
