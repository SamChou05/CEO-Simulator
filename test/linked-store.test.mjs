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
  entryPoints: [fileURLToPath(new URL('../src/linked/store.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'iife',
  globalName: 'linkedStore',
})

const item = (extra = {}) => ({
  id: randomUUID(),
  revision: 1,
  kind: 'task',
  title: 'Review launch notes',
  body: 'Keep the exact notes.\r\n\t📝',
  date: '2028-02-29',
  owner: 'Alex',
  status: 'Ready',
  links: [],
  ...extra,
})
const change = ({ id, revision }, patch) => ({ id, revision, patch, reason: 'Approved for launch' })

async function routed(context) {
  await context.route(origin, (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
  return context
}

async function open(context) {
  const page = await context.newPage()
  page.setDefaultTimeout(5000)
  await page.goto(origin)
  await page.addScriptTag({ content: outputFiles[0].text })
  return page
}

async function browserContext(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!String(error).includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium for linked project storage checks')
    return
  }
  t.after(() => browser.close())
  return routed(await browser.newContext({ offline: true }))
}

const call = (page, key, ...args) =>
  page.evaluate(({ key, args }) => linkedStore[key](...args), { key, args })
const attempt = (page, key, ...args) =>
  page.evaluate(
    async ({ key, args }) => {
      try {
        return { ok: true, value: await linkedStore[key](...args) }
      } catch (error) {
        return { ok: false, code: error.code, message: error.message }
      }
    },
    { key, args },
  )
async function rejects(page, key, code, ...args) {
  const result = await attempt(page, key, ...args)
  assert.equal(result.ok, false)
  assert.equal(result.code, code, result.message)
}

test('selective changes and view labels are atomic and undo restores only the last batch', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const page = await open(context)
  const plan = item({ kind: 'plan', title: 'Launch plan' })
  const task = item({
    links: [plan.id],
    source: { file: 'Brief.md', row: 4, text: '# Keep the original line' },
  })
  const original = await call(page, 'createProject', 'Spring launch', [plan, task])
  assert.match(original.id, /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i)
  assert.deepEqual(original.items, [plan, task])
  assert.equal(original.revision, 1)
  assert.deepEqual(
    original.views.map(({ name, layout }) => [name, layout]),
    [
      ['All work', 'list'],
      ['Timeline', 'timeline'],
      ['Tasks', 'board'],
      ['Updates', 'list'],
    ],
  )
  assert.deepEqual(await call(page, 'listProjects'), [original])
  assert.equal(await call(page, 'undoInfo', original), undefined)

  const initial = await call(page, 'applyChanges', original, [change(plan, { status: 'Approved' })])
  const approvedViews = [{ ...initial.views[1], labels: { date: 'Launch date', status: 'Stage' } }]
  const merged = await call(page, 'applyChanges', initial, [change(task, { status: 'Done' })], approvedViews)
  assert.equal(merged.revision, 3)
  assert.deepEqual(merged.items[0], { ...plan, revision: 2, status: 'Approved' })
  assert.deepEqual(merged.items[1], { ...task, revision: 2, status: 'Done' })
  assert.deepEqual(merged.views, approvedViews)
  assert.equal(await call(page, 'undoInfo', initial), undefined)
  assert.deepEqual(await call(page, 'undoInfo', merged), { ids: [task.id], views: true })

  const same = await call(
    page,
    'applyChanges',
    merged,
    [change(merged.items[1], { status: 'Done' })],
    approvedViews,
  )
  assert.deepEqual(same, merged)
  assert.deepEqual(await call(page, 'undoInfo', merged), { ids: [task.id], views: true })
  await rejects(page, 'undoLast', 'dirty', merged, [task.id])
  assert.deepEqual(await call(page, 'loadProject', original.id), merged)
  const restored = await call(page, 'undoLast', merged, [plan.id])
  assert.equal(restored.revision, 4)
  assert.deepEqual(restored.items, [initial.items[0], { ...task, revision: 3 }])
  assert.deepEqual(restored.views, original.views)
  assert.equal(await call(page, 'undoInfo', restored), undefined)
  await rejects(page, 'undoLast', 'no-undo', restored, [])
})

test('compare and write serialize across windows and reject outdated item approvals', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const first = await open(context)
  const second = await open(context)
  const plan = item({ kind: 'plan' })
  const task = item()
  const base = await call(first, 'createProject', 'Cross-window launch', [plan, task])
  const other = await call(second, 'loadProject', base.id)
  const raced = await Promise.all([
    attempt(first, 'applyChanges', base, [change(plan, { body: 'First window' })]),
    attempt(second, 'applyChanges', other, [change(task, { body: 'Second window' })]),
  ])
  assert.deepEqual(raced.map(({ ok }) => ok).sort(), [false, true])
  assert.equal(raced.find(({ ok }) => !ok).code, 'stale')
  const committed = raced.find(({ ok }) => ok).value
  assert.equal(committed.revision, 2)
  assert.deepEqual(await call(second, 'loadProject', base.id), committed)
  assert.equal(committed.items.filter(({ revision }) => revision === 2).length, 1)

  const changed = committed.items.find(({ revision }) => revision === 2)
  const unchanged = committed.items.find(({ revision }) => revision === 1)
  const outdated = base.items.find(({ id }) => id === changed.id)
  await rejects(second, 'applyChanges', 'stale', committed, [
    change(unchanged, { body: 'Must not be partially written' }),
    change(outdated, { status: 'Outdated approval' }),
  ])
  const wrongBase = { ...committed, items: base.items }
  assert.equal(await call(first, 'undoInfo', wrongBase), undefined)
  await rejects(first, 'undoLast', 'stale', wrongBase, [])
  assert.deepEqual(await call(first, 'loadProject', base.id), committed)

  // Matching text cannot revive an undo approval from an earlier revision.
  const edited = await call(second, 'applyChanges', committed, [change(changed, { body: 'Intermediate' })])
  const restored = await call(second, 'applyChanges', edited, [
    change(
      edited.items.find(({ id }) => id === changed.id),
      { body: changed.body },
    ),
  ])
  assert.equal(await call(first, 'undoInfo', committed), undefined)
  await rejects(first, 'undoLast', 'stale', committed, [])
  assert.deepEqual(await call(first, 'loadProject', base.id), restored)
})

test('view-only changes are undoable and the approved input is captured before storage opens', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const page = await open(context)
  const task = item()
  const base = await call(page, 'createProject', 'Release tracking', [task])
  const revised = await page.evaluate(
    async ({ base, edits, views }) => {
      const result = linkedStore.applyChanges(base, edits, views)
      views[0].labels.status = 'Unapproved replacement'
      edits[0].patch.status = 'Unapproved status'
      base.items[0].revision = 102
      return result
    },
    {
      base,
      edits: [change(task, { status: task.status })],
      views: [{ ...base.views[0], labels: { status: 'Stage' } }],
    },
  )
  assert.equal(revised.revision, 2)
  assert.deepEqual(revised.items, [task])
  assert.deepEqual(revised.views[0].labels, { status: 'Stage' })
  assert.deepEqual(await call(page, 'undoInfo', revised), { ids: [], views: true })
  const undone = await call(page, 'undoLast', revised, [task.id])
  assert.deepEqual(undone, { ...base, revision: 3 })
})

test('strict validation rejects invalid records, patch keys, dates and view labels without writes', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const page = await open(context)
  const task = item()
  for (const invalid of [
    [item({ date: '2027-02-29' })],
    [item({ date: '2028-04-31' })],
    [item({ revision: 2 })],
    [item({ title: 'Invalid\nTitle' })],
    [item({ title: 'Invalid\u2028Title' })],
    [item({ body: 'Invalid\0body' })],
    [item({ body: 'Invalid\u202ebody' })],
    [item({ status: 'x'.repeat(101) })],
    [item({ source: { file: '../Brief.md', row: 1, text: 'Source' } })],
    [item({ source: { file: 'Brief.md', row: 0, text: 'Source' } })],
    [item({ source: { file: 'Brief.md', row: 1, text: 'x'.repeat(100001) } })],
    [item({ links: [task.id] })],
    [{ ...task, links: [task.id] }],
    [task, task],
    Array.from({ length: 101 }, () => item()),
  ])
    await rejects(page, 'createProject', 'invalid', 'Launch', invalid)
  await rejects(page, 'createProject', 'invalid', '  ', [task])
  await rejects(page, 'createProject', 'invalid', 'x'.repeat(49), [task])
  assert.deepEqual(await call(page, 'listProjects'), [])
  const base = await call(page, 'createProject', 'Launch', [task])
  for (const edits of [
    [change(task, { body: 'safe' }), change(task, { title: 'Duplicate approval' })],
    [change(task, { kind: 'update' })],
    [change(task, { links: [] })],
    [change(task, { date: '2028-13-01' })],
    [change(task, { title: 'x'.repeat(161) })],
    [change(task, { body: 'x'.repeat(16001) })],
    [{ ...change(task, { owner: 'Valid' }), reason: 'x'.repeat(1001) }],
    [change(task, {})],
  ])
    await rejects(page, 'applyChanges', 'invalid', base, edits)
  for (const views of [
    [{ ...base.views[0], labels: { title: ' ' } }],
    [{ ...base.views[0], labels: { followup: 'Unknown field' } }],
    [{ ...base.views[0], labels: { body: 'Two\nlines' } }],
    [{ ...base.views[0], labels: { date: 'x'.repeat(49) } }],
    [{ ...base.views[0], kinds: ['task', 'task'] }],
    [base.views[0], { ...base.views[0], name: 'all work' }],
    Array.from({ length: 7 }, (_, i) => ({ ...base.views[0], name: 'View ' + i })),
  ])
    await rejects(page, 'applyChanges', 'invalid', base, [], views)
  assert.deepEqual(await call(page, 'loadProject', base.id), base)
  assert.equal(await call(page, 'undoInfo', base), undefined)
  await rejects(page, 'loadProject', 'missing', randomUUID())
})

test('a failed write rolls back the records, views and undo receipt', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const page = await open(context)
  const task = item()
  const original = await page.evaluate(async (task) => {
    window.canQuit = () => window.dispatchEvent(new Event('relay:can-quit', { cancelable: true }))
    const pending = linkedStore.createProject('Rollback check', [task])
    if (window.canQuit()) throw Error('Quit was allowed before transaction completion')
    return pending
  }, task)
  assert.equal(await page.evaluate(() => canQuit()), true)
  const current = await call(page, 'applyChanges', original, [change(task, { status: 'Working' })])
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args)
      this.transaction.abort()
      return request
    }
  })
  await rejects(page, 'applyChanges', 'storage', current, [change(current.items[0], { status: 'Done' })], [])
  await rejects(page, 'undoLast', 'storage', current, [])
  assert.equal(await page.evaluate(() => canQuit()), true)
  assert.deepEqual(await call(page, 'loadProject', current.id), current)
  assert.deepEqual(await call(page, 'undoInfo', current), { ids: [task.id], views: false })
})

test('linked projects and the latest undo survive a fresh Chromium process', async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'relay-linked-project-'))
  let context
  t.after(async () => {
    try {
      await context?.close()
    } finally {
      await rm(profile, { recursive: true, force: true, maxRetries: 3 })
    }
  })
  async function launch() {
    context = await routed(await chromium.launchPersistentContext(profile, { offline: true }))
    return open(context)
  }
  let first
  try {
    first = await launch()
  } catch (error) {
    if (!String(error).includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for linked project storage checks')
  }
  const task = item()
  const base = await call(first, 'createProject', 'Review after quit', [task])
  const current = await call(first, 'applyChanges', base, [
    change(task, { body: 'Reviewed before quitting' }),
  ])
  await context.close()
  context = undefined
  const reopened = await launch()
  assert.deepEqual(await call(reopened, 'listProjects'), [current])
  assert.deepEqual(await call(reopened, 'undoInfo', current), { ids: [task.id], views: false })
  const restored = await call(reopened, 'undoLast', current, [])
  assert.deepEqual(restored.items, [{ ...task, revision: 3 }])
})
