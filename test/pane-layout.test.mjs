import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const origin = 'https://relay.invalid/'
const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/panes/layout.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'iife',
  globalName: 'paneLayout',
})
const bundle = outputFiles[0].text
const { paneLayout } = await import(
  'data:text/javascript,' + encodeURIComponent(`${bundle}\nexport { paneLayout }`)
)
const { applyCommand, freshLayout, panes, validLayout } = paneLayout
const activeProject = (layout) => layout.projects.find(({ id }) => id === layout.current)
const allTabs = (project) => [...panes(project.root).flatMap(({ tabs }) => tabs), ...project.parked]

function command(base, action) {
  const before = structuredClone(base)
  const next = applyCommand(base, action)
  assert.deepEqual(base, before, `${action.type} changed its input layout`)
  assert.equal(next.revision, base.revision, action.type)
  assert.equal(validLayout(next, base.space), true, action.type)
  return next
}

test('splits in both directions, resizes, moves, and restores the same chat', () => {
  const base = freshLayout('today')
  const { root: workspacePane } = activeProject(base)
  const [workspace] = workspacePane.tabs
  let layout = command(base, { type: 'split', pane: workspacePane.id, axis: 'row', kind: 'chat' })
  const row = activeProject(layout).root
  assert.equal(row.type, 'split')
  assert.equal(row.axis, 'row')
  assert.equal(row.first.id, workspacePane.id)
  const chatPane = panes(row).find(({ id }) => id !== workspacePane.id)
  const [chat] = chatPane.tabs
  assert.equal(chat.kind, 'chat')
  assert.ok(chat.threadId)

  layout = command(layout, { type: 'split', pane: chatPane.id, axis: 'column', kind: 'document' })
  const nested = activeProject(layout).root
  assert.equal(nested.id, row.id)
  assert.equal(nested.second.type, 'split')
  assert.equal(nested.second.axis, 'column')
  assert.equal(panes(nested).length, 3)
  const docPane = panes(nested).find(({ id }) => id !== workspacePane.id && id !== chatPane.id)
  const [doc] = docPane.tabs

  layout = command(layout, { type: 'resize', split: row.id, ratio: 0.61 })
  assert.equal(activeProject(layout).root.ratio, 0.61)
  layout = command(layout, { type: 'resize', split: nested.second.id, ratio: 2 })
  assert.equal(activeProject(layout).root.second.ratio, 0.85)
  layout = command(layout, { type: 'move', tab: chat.id, pane: docPane.id })
  const moved = activeProject(layout)
  assert.equal(moved.focus, docPane.id)
  assert.equal(moved.root.id, row.id)
  assert.equal(moved.root.ratio, 0.61)
  assert.deepEqual(
    panes(moved.root).map(({ id }) => id),
    [workspacePane.id, docPane.id],
  )
  assert.equal(moved.root.second.active, chat.id)
  assert.deepEqual(
    moved.root.second.tabs.find(({ id }) => id === chat.id),
    chat,
  )

  layout = command(layout, { type: 'close', tab: chat.id })
  assert.deepEqual(activeProject(layout).parked, [chat])
  assert.equal(activeProject(layout).root.second.active, doc.id)
  layout = command(layout, { type: 'focus', pane: workspacePane.id })
  layout = command(layout, { type: 'restore', tab: chat.id })
  const restored = activeProject(layout)
  assert.deepEqual(restored.parked, [])
  assert.equal(restored.root.first.active, chat.id)
  assert.deepEqual(restored.root.first.tabs, [workspace, chat])

  layout = command(layout, { type: 'maximize', pane: docPane.id })
  layout = command(layout, { type: 'close', tab: doc.id })
  const collapsed = activeProject(layout)
  assert.equal(collapsed.root.id, workspacePane.id)
  assert.equal(collapsed.focus, workspacePane.id)
  assert.equal(collapsed.maximized, undefined)
  assert.deepEqual(collapsed.root.tabs, [workspace, chat])
  assert.deepEqual(collapsed.parked, [doc])
})

test('keeps the workspace tab unique and projects and chat threads independent', () => {
  const base = freshLayout('coding')
  const initial = activeProject(base)
  const [workspace] = allTabs(initial)
  assert.equal(workspace.kind, 'workspace')
  for (const action of [
    { type: 'close', tab: workspace.id },
    { type: 'add', kind: 'workspace', pane: initial.focus },
    { type: 'split', kind: 'workspace', pane: initial.focus, axis: 'column' },
    { type: 'focus', pane: randomUUID() },
    { type: 'switch', project: randomUUID() },
  ]) {
    assert.deepEqual(command(base, action), base)
  }

  let layout = command(base, { type: 'project', name: 'Second project' })
  const second = activeProject(layout)
  const [firstChat] = allTabs(second)
  assert.equal(second.name, 'Second project')
  assert.equal(firstChat.kind, 'chat')
  assert.deepEqual(layout.projects[0], initial)
  layout = command(layout, { type: 'add', kind: 'chat', pane: second.focus, title: 'Draft outline' })
  const [original, added] = allTabs(activeProject(layout))
  assert.deepEqual(original, firstChat)
  assert.notEqual(added.threadId, firstChat.threadId)
  assert.equal(added.title, 'Draft outline')

  layout = command(layout, { type: 'activate', tab: firstChat.id })
  assert.equal(activeProject(layout).root.active, firstChat.id)
  layout = command(layout, { type: 'rename', tab: firstChat.id, title: 'Interview notes' })
  const renamed = { ...firstChat, title: 'Interview notes' }
  assert.deepEqual(allTabs(activeProject(layout))[0], renamed)
  layout = command(layout, { type: 'maximize', pane: second.focus })
  assert.equal(activeProject(layout).maximized, second.focus)
  layout = command(layout, { type: 'maximize', pane: second.focus })
  assert.equal(activeProject(layout).maximized, undefined)
  layout = command(layout, { type: 'sidebar' })
  assert.equal(layout.collapsed, !base.collapsed)

  layout = command(layout, { type: 'close', tab: added.id })
  layout = command(layout, { type: 'close', tab: firstChat.id })
  const empty = activeProject(layout)
  assert.equal(empty.root.id, second.root.id)
  assert.deepEqual(empty.root.tabs, [])
  assert.equal(empty.root.active, '')
  assert.deepEqual(empty.parked, [added, renamed])
  layout = command(layout, { type: 'restore', tab: added.id })
  assert.deepEqual(activeProject(layout).root.tabs, [added])
  assert.deepEqual(activeProject(layout).parked, [renamed])
  layout = command(layout, { type: 'switch', project: initial.id })
  assert.deepEqual(activeProject(layout), initial)
})

test('rejects duplicate new names while keeping previously saved collisions usable by ID', () => {
  const base = freshLayout('today')
  const first = command(base, { type: 'project', name: 'Café Launch' })
  for (const name of [
    'Café Launch',
    '  CAFÉ   launch ',
    'Cafe\u0301 Launch',
    'Café\u200b Launch',
    'Ｍａｉｎ',
    '\u200b',
    'a'.repeat(81),
  ]) {
    assert.equal(command(first, { type: 'project', name }), first)
  }
  const older = command(first, { type: 'project', name: 'Cafe Launch' })
  assert.equal(older.projects.length, 3)
  older.projects[2].name = older.projects[1].name
  assert.ok(validLayout(older, 'today'))
  for (const project of older.projects.slice(1)) {
    const switched = command(older, { type: 'switch', project: project.id })
    assert.deepEqual(activeProject(switched), project)
    assert.equal(command(switched, { type: 'project', name: 'café launch' }), switched)
    const next = command(switched, { type: 'project', name: 'a'.repeat(80) })
    assert.deepEqual(next.projects.slice(0, 3), older.projects)
    assert.equal(activeProject(next).name, 'a'.repeat(80))
  }
  assert.equal(
    activeProject(command(freshLayout('coding'), { type: 'project', name: 'Café Launch' })).name,
    'Café Launch',
  )
})

test('validates strict layout shapes, supported scopes, IDs, and focus references', () => {
  const base = freshLayout(`custom-${randomUUID()}`)
  const { root } = activeProject(base)
  const layout = command(base, { type: 'add', pane: root.id, kind: 'chat' })
  assert.equal(validLayout(layout, layout.space), true)
  assert.equal(validLayout(layout, 'today'), false)
  assert.equal(validLayout({ ...layout, space: 'coding:demo' }, 'coding:demo'), false)

  const changeSecond = (mutate) => {
    const candidate = structuredClone(layout)
    mutate(activeProject(candidate))
    assert.equal(validLayout(candidate, candidate.space), false)
  }
  changeSecond((project) => {
    project.focus = randomUUID()
  })
  changeSecond((project) => {
    project.maximized = randomUUID()
  })
  changeSecond((project) => {
    project.root.active = randomUUID()
  })
  changeSecond((project) => {
    project.root.tabs[0].id = 'bad-id'
  })
  changeSecond((project) => {
    project.parked.push(project.root.tabs[0])
  })
  changeSecond((project) => {
    const chat = project.root.tabs.find(({ kind }) => kind === 'chat')
    project.parked.push({ ...chat, id: randomUUID() })
  })
  changeSecond((project) => {
    project.root.tabs.find(({ kind }) => kind === 'chat').threadId = undefined
  })
  changeSecond((project) => {
    project.root.tabs.find(({ kind }) => kind === 'chat').contents = 'Unapproved payload'
  })
  changeSecond((project) => {
    project.root.tabs[0].kind = 'chat'
  })
  changeSecond((project) => {
    project.root.tabs[0].title = 'x'.repeat(10_000)
  })
  changeSecond((project) => {
    project.root.tabs.length = 10_000
  })
  assert.equal(validLayout({ ...layout, revision: -1 }, layout.space), false)
  assert.equal(validLayout({ ...layout, current: randomUUID() }, layout.space), false)
  assert.equal(validLayout({ ...layout, extra: {} }, layout.space), false)

  const cyclic = structuredClone(layout)
  const project = activeProject(cyclic)
  const split = { type: 'split', id: randomUUID(), axis: 'row', ratio: 0.5, first: project.root }
  split.second = split
  project.root = split
  assert.equal(validLayout(cyclic, cyclic.space), false)
})

async function routed(context) {
  await context.route(origin, (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
  return context
}

async function panePage(context) {
  const page = await context.newPage()
  await page.goto(origin)
  await page.addScriptTag({ content: bundle })
  return page
}

const call = (page, key, ...args) => page.evaluate(({ key, args }) => paneLayout[key](...args), { key, args })
const attempt = (page, key, ...args) =>
  page.evaluate(
    async ({ key, args }) => {
      try {
        return { ok: true, layout: await paneLayout[key](...args) }
      } catch (error) {
        return { ok: false, name: error.name }
      }
    },
    { key, args },
  )

test('commits one fresh layout and one competing write, then reopens the saved layout', async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'relay-pane-layout-'))
  let context
  t.after(async () => {
    await context?.close()
    await rm(profile, { recursive: true, force: true })
  })
  const launch = () => chromium.launchPersistentContext(profile, { offline: true })
  try {
    context = await routed(await launch())
  } catch (error) {
    if (!String(error).includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium for pane layout storage checks')
    return
  }
  const left = await panePage(context)
  const right = await panePage(context)
  const [base, other] = await Promise.all([
    call(left, 'loadLayout', 'today'),
    call(right, 'loadLayout', 'today'),
  ])
  assert.equal(base.revision, 1)
  assert.deepEqual(other, base)
  const schema = await left.evaluate(async () => {
    const db = await paneLayout.openDatabase()
    try {
      const names = [...db.objectStoreNames]
      const tx = db.transaction(names)
      const stores = names.map((name) => {
        const store = tx.objectStore(name)
        return [name, store.keyPath, store.autoIncrement]
      })
      return { name: db.name, version: db.version, stores }
    } finally {
      db.close()
    }
  })
  assert.deepEqual(schema, {
    name: 'relay-panes',
    version: 1,
    stores: [
      ['contents', null, false],
      ['layouts', 'space', false],
      ['undo', null, false],
    ],
  })
  const first = command(base, { type: 'split', pane: activeProject(base).focus, axis: 'row', kind: 'chat' })
  const second = command(other, { type: 'add', pane: activeProject(other).focus, kind: 'document' })
  const outcomes = await Promise.all([
    attempt(left, 'saveLayout', base, first),
    attempt(right, 'saveLayout', other, second),
  ])
  assert.deepEqual(outcomes.map(({ ok }) => ok).sort(), [false, true])
  assert.equal(outcomes.find(({ ok }) => !ok).name, 'StaleLayoutError')
  const winner = outcomes.find(({ ok }) => ok).layout
  assert.equal(winner.revision, 2)
  assert.deepEqual(await call(right, 'loadLayout', 'today'), winner)

  const latest = command(winner, { type: 'project', name: 'For tomorrow' })
  const [newChat] = allTabs(activeProject(latest))
  const parked = command(latest, { type: 'close', tab: newChat.id })
  const committed = await call(left, 'saveLayout', winner, parked)
  assert.equal(committed.revision, 3)
  await context.close()
  context = await routed(await launch())
  const reopened = await panePage(context)
  assert.deepEqual(await call(reopened, 'loadLayout', 'today'), committed)
  assert.deepEqual(activeProject(committed).parked, [newChat])
  assert.equal((await call(reopened, 'loadLayout', 'operations')).revision, 1)

  const aborted = await reopened.evaluate(async (base) => {
    const original = IDBObjectStore.prototype.put
    let observedWrite = false
    IDBObjectStore.prototype.put = function (...args) {
      const request = original.apply(this, args)
      if (this.name === 'layouts') {
        observedWrite = true
        request.addEventListener('success', () => this.transaction.abort(), { once: true })
      }
      return request
    }
    try {
      const next = paneLayout.applyCommand(base, { type: 'sidebar' })
      const failed = await paneLayout.saveLayout(base, next).then(
        () => false,
        () => true,
      )
      return { failed, observedWrite }
    } finally {
      IDBObjectStore.prototype.put = original
    }
  }, committed)
  assert.deepEqual(aborted, { failed: true, observedWrite: true })
  assert.deepEqual(await call(reopened, 'loadLayout', 'today'), committed)

  const corrupt = await reopened.evaluate(async () => {
    const db = await paneLayout.openDatabase()
    const raw = { space: 'operations', revision: 17, unexpected: 'leave this value intact' }
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction('layouts', 'readwrite')
        tx.objectStore('layouts').put(raw)
        tx.oncomplete = resolve
        tx.onabort = () => reject(tx.error)
      })
      const failed = await paneLayout.loadLayout('operations').then(
        () => false,
        () => true,
      )
      const stored = await new Promise((resolve, reject) => {
        const get = db.transaction('layouts').objectStore('layouts').get('operations')
        get.onsuccess = () => resolve(get.result)
        get.onerror = () => reject(get.error)
      })
      return { failed, stored, raw }
    } finally {
      db.close()
    }
  })
  assert.equal(corrupt.failed, true)
  assert.deepEqual(corrupt.stored, corrupt.raw)
  assert.deepEqual(await call(reopened, 'loadLayout', 'today'), committed)
})
