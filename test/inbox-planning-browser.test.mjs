import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

// The two repositories deliberately reuse task, proposal, review and chat IDs.
function project(name, goal, title, stage) {
  const id = name.toLowerCase()
  const worker = id + '-lead'
  const fields = { deps: [], codeDeps: [], expected: 'Confirm timing', context: '', files: '', review: true }
  const steps = [{ ...fields, id: 'first', worker, title: stage }]
  const proposal = { id: 'draft', worker, at: 20, message: 'raw', attempt: 'turn', goal, steps }
  const chat = [{ id: 'raw', role: 'agent', at: 19, text: JSON.stringify({ goal, steps }) }]
  const lead = { id: worker, name: name === 'Atlas' ? 'Ari' : 'Bea', role: 'Lead', lead: true, skin: 1, chat }
  const plan = { id: 'plan', worker, at: 10, deps: [], planOnly: true, title, status: 'blocked' }
  const review = { id: 'review', worker, task: plan.id, at: 20, kind: 'review', proposalId: proposal.id }
  return {
    id,
    name,
    branch: 'main',
    events: [],
    messages: [],
    notes: [],
    workers: [lead],
    tasks: [{ ...plan, proposal, result: '1 proposed stage · ' + goal }],
    issues: [{ ...review, title: 'Review proposed mission' }],
  }
}

const atlas = project('Atlas', 'Maple lifetime migration', 'Plan the token cutover', 'Mint token envelope')
const harbor = project('Harbor', 'Tidal rollover inventory', 'Plan the audit', 'Count migration keys')
const launched = structuredClone(atlas)
const declined = structuredClone(harbor)
launched.issues[0].closed = 'Mission launched'
launched.tasks[0].status = 'completed'
launched.tasks[0].proposal.mission = 'run'
const run = { id: 'run', goal: 'Edited goal', at: 30, proposal: { task: 'plan', id: 'draft' } }
launched.missions = [{ ...run, steps: [{ id: 'first', task: 'stage' }] }]
launched.tasks.push({
  id: 'stage',
  worker: 'atlas-lead',
  title: 'Revised launch scope',
  deps: [],
  status: 'working',
})
declined.issues[0].closed = 'Declined proposal'
declined.tasks[0].status = 'cancelled'
declined.tasks[0].proposal.declinedAt = 30

async function mount(page) {
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import {createRoot} from 'react-dom/client'
        import {flushSync} from 'react-dom'
        import '@fontsource-variable/inter/index.css'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import {defaults} from './src/preferences'
        import {Work} from './src/Work'
        import {QuickOpen} from './src/QuickOpen'
        const root = createRoot(document.querySelector('main'))
        window.calls = []
        const jump = (p, panel) => window.calls.push([p.id,panel])
        window.show = ([quick, ...projects]) => flushSync(() => root.render(quick
          ? <QuickOpen projects={projects} active={projects[0]} prefs={defaults} jump={jump} />
          : <Work page="inbox" p={projects[0]} projects={projects} ui={{prefs:defaults}} history={{}} go={(panel,p)=>jump(p,panel)} />
        ))
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    loader: { '.woff2': 'dataurl' },
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  await page.setContent('<!doctype html><div class="app"><main></main></div>')
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
}

test('Inbox and quick search scope proposal reviews and history', { timeout: 20_000 }, async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for Inbox checks')
  }
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, viewport: { width: 390, height: 844 } })
  page.setDefaultTimeout(3000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await mount(page)
  const show = (...data) => page.evaluate((data) => window.show(data), data)
  const follow = async (row, project, kind, id, extra) => {
    await row.click()
    assert.deepEqual(await page.evaluate(() => window.calls.splice(0)), [[project, { kind, id, ...extra }]])
  }

  const live = [
    ['Maple', 'Maple lifetime migration', 'atlas', 'issue', 'review'],
    ['Count migration keys', 'Tidal rollover inventory', 'harbor', 'issue', 'review'],
  ]
  const history = [
    ['Declined', 'Tidal', 'harbor', 'task', 'plan'],
    ['Launched', 'Maple', 'atlas', 'missions', 'run'],
    ['Edited goal', 'Maple', 'atlas', 'missions', 'run'],
    ['Revised launch scope', 'Maple', 'atlas', 'missions', 'run'],
  ]
  const checkSearch = async (input, row, cases) => {
    for (const [term, goal, ...route] of cases) {
      await input.fill(term)
      await row.filter({ hasText: goal }).filter({ hasText: term }).waitFor()
      assert.match(await row.innerText(), new RegExp(term, 'i'))
      assert.doesNotMatch(await page.locator('.records, [role=listbox]').innerText(), /"goal":|"steps":/)
      await follow(row, ...route)
    }
  }

  const busy = structuredClone(atlas)
  const chat = [{ id: 'raw', role: 'agent', text: 'Ordinary checksum', at: 21 }]
  busy.workers.push({ id: 'ops', name: 'Ops', role: 'Engineer', skin: 2, chat })
  busy.issues.push({ id: 'grant', kind: 'permission', worker: 'ops', at: 1, title: 'Allow expiry check?' })
  busy.tasks.push({ id: 'next', worker: 'ops', title: 'Next', deps: ['plan'], status: 'waiting', at: 21 })
  await show(false, busy, harbor)
  const rows = page.locator('.decision-row')
  assert.equal(await rows.count(), 3)
  assert.match(await rows.first().innerText(), /Allow expiry check/)
  assert.ok(await rows.first().evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight))
  await follow(rows.first(), 'atlas', 'issue', 'grant')

  const query = page.getByRole('searchbox')
  await checkSearch(query, rows, live)
  await query.fill('token cutover')
  assert.match(await rows.innerText(), /Maple lifetime migration/)
  const stale = structuredClone(busy)
  stale.issues[0].task = 'different-plan'
  await show(false, stale, harbor)
  assert.equal(await rows.count(), 0)
  await show(false, busy, harbor)
  await query.clear()
  await page.getByLabel('Filter by agent').selectOption({ label: 'Harbor · Bea' })
  await show(false, busy, declined)
  const blank = page.locator('.records .blank')
  assert.match(await blank.innerText(), /No open decisions match these filters.*2/is)
  await page.getByRole('button', { name: 'Clear filters' }).click()
  assert.equal(await rows.count(), 2)
  await page.getByLabel('Filter by project').selectOption('harbor')
  assert.match(await blank.innerText(), /No open decisions match these filters.*2/is)
  await page.getByRole('button', { name: 'Clear filters' }).click()
  await show(false, launched, declined)
  assert.equal((await blank.innerText()).trim(), 'No open decisions.')
  await page.getByRole('button', { name: 'Resolved', exact: true }).click()
  await checkSearch(query, rows, history)
  const unrelated = structuredClone(launched)
  unrelated.missions[0].proposal.id = 'other'
  await show(false, unrelated, declined)
  const fallback = [['Launched', 'Maple', 'atlas', 'task', 'plan']]
  await checkSearch(query, rows, fallback)

  // Only fields available on the historical receipt can produce a match.
  // The two projects reuse the same issue, task and prerequisite IDs.
  const cancellation = (project, term) => {
    const p = structuredClone(project)
    const ids = Array.from({ length: 5 }, (_, n) => 'prerequisite-decision-000' + n)
    const entries = ids.map((id, n) => ({ id, title: term + ' stage ' + n, code: n === 4 }))
    const source = p.tasks[0]
    source.title = 'Revised assignment scope'
    p.tasks.push({ ...source, id: ids[4], title: 'Live prerequisite title' })
    p.issues = [
      {
        id: 'review',
        task: source.id,
        worker: source.worker,
        kind: 'dependency',
        title: 'A prerequisite was cancelled',
        closed: 'Skip cancelled prerequisites',
        reason: 'Earlier summary',
        at: 20,
        cancelledPrerequisites: ids,
        cancellationReceipt: { task: source.id, at: 30, title: term + ' archive', entries },
      },
    ]
    return p
  }
  const maple = cancellation(atlas, 'Maple')
  const tide = cancellation(harbor, 'Tidal')
  await show(false, maple, tide)
  await query.fill('mAPLE stage 4')
  await rows.filter({ hasText: 'Require code · Maple stage 4' }).waitFor()
  await follow(rows, 'atlas', 'issue', 'review')
  await query.fill('Tidal archive')
  assert.match(await rows.innerText(), /Recorded assignment · Tidal archive/)
  await query.fill('decision-0004')
  assert.equal(await rows.count(), 2)
  await follow(rows.filter({ hasText: 'Harbor' }), 'harbor', 'issue', 'review')
  for (const hidden of ['Revised assignment scope', 'Live prerequisite title', 'Earlier summary']) {
    await query.fill(hidden)
    assert.equal(await rows.count(), 0)
  }
  const valid = structuredClone(maple)
  const [notice] = maple.issues
  notice.cancellationReceipt.entries[4].id = 'unseen-id'
  await show(false, maple)
  for (const hidden of ['unseen-id', 'Maple stage 4', 'Maple archive', 'Require code']) {
    await query.fill(hidden)
    assert.equal(await rows.count(), 0)
  }
  const recordedIds = notice.cancelledPrerequisites
  delete notice.cancelledPrerequisites
  await show(false, maple)
  await query.fill('decision-0004')
  assert.equal(await rows.count(), 0)
  notice.cancelledPrerequisites = recordedIds
  delete notice.cancellationReceipt
  await show(false, maple)
  await query.fill('Earlier summary')
  assert.match(await rows.innerText(), /Match in original notice/)
  await query.fill('decision-0004')
  assert.match(await rows.innerText(), /Recorded prerequisite ID/)

  const stream = structuredClone(atlas)
  stream.issues = []
  Object.assign(stream.tasks[0], { status: 'working', proposal: undefined, result: undefined })
  stream.workers[0].run = { task: 'plan', turn: 'turn', planningMessage: 'raw' }
  stream.workers[0].chat[0].text = '{"goal":"UnvalidatedMaple'
  await show(true, stream, harbor)
  const input = page.getByRole('combobox', { name: 'Search workspace' })
  const selected = page.getByRole('option', { selected: true })
  const none = page.getByRole('status')
  await input.fill('UnvalidatedMaple')
  await none.waitFor()
  // The final response may arrive before the coordinator validates the proposal.
  stream.workers[0].chat = atlas.workers[0].chat
  await show(true, stream, harbor)
  await input.fill('Tidal')
  await selected.filter({ hasText: 'Tidal' }).waitFor()
  await input.fill('Maple')
  await none.waitFor()
  // An interrupted attempt loses its live message ID. Keep later ordinary
  // JSON replies searchable on the same worker.
  const interrupted = structuredClone(stream)
  const lead = interrupted.workers[0]
  delete lead.run
  interrupted.tasks[0].status = 'interrupted'
  interrupted.tasks[0].attempts = [
    { id: 'a', worker: lead.id, startedAt: 10, endedAt: 20, status: 'interrupted' },
  ]
  lead.chat[0].text = '{"goal":"PartialMaple'
  lead.chat.push({ id: 'next', role: 'agent', text: '{"name":"NormalMaple"}', at: 21 })
  await show(true, interrupted)
  await input.fill('PartialMaple')
  await none.waitFor()
  await input.fill('NormalMaple')
  await selected.filter({ hasText: 'NormalMaple' }).waitFor()
  await input.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.calls.splice(0)), [
    ['atlas', { kind: 'thread', id: lead.id, source: 'next' }],
  ])
  await show(true, busy, harbor)
  await input.fill('Atlas')
  const requests = page.getByRole('option').filter({ has: page.getByText('Open', { exact: true }) })
  await requests.first().filter({ hasText: 'Ops' }).waitFor()
  assert.equal(await requests.count(), 2)
  await checkSearch(input, selected, live)
  await input.fill('"goal":')
  await none.waitFor()
  await input.fill('Ordinary checksum')
  await selected.filter({ hasText: 'Ordinary checksum' }).waitFor()
  await follow(selected, 'atlas', 'thread', 'ops', { source: 'raw' })
  await show(true, launched, declined)
  await checkSearch(input, selected, history)
  unrelated.missions[0].proposal = { task: 'different-plan', id: 'draft' }
  await show(true, unrelated, declined)
  await checkSearch(input, selected, fallback)

  // Quick search and Inbox must agree on verified fields, including a
  // prerequisite omitted from the original notice, across matching IDs.
  await show(true, valid, tide)
  await input.fill('maple stage 4')
  await selected.filter({ hasText: 'Require code · Maple stage 4' }).waitFor()
  await input.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.calls.splice(0)), [
    ['atlas', { kind: 'issue', id: 'review' }],
  ])
  await input.fill('earlier summary')
  await none.waitFor()
  await input.fill('decision-0004')
  const receipts = page.getByRole('option').filter({ hasText: 'Recorded prerequisite ID' })
  await receipts.nth(1).waitFor()
  await follow(receipts.filter({ hasText: 'Harbor' }), 'harbor', 'issue', 'review')
  await show(true, maple)
  await input.fill('Earlier summary')
  await selected.filter({ hasText: 'Match in original notice' }).waitFor()
  await input.fill('maple stage 4')
  await none.waitFor()
  await input.fill('unseen-id')
  await none.waitFor()

  const permissions = structuredClone(valid)
  const source = permissions.tasks[0]
  const ask = {
    id: 'ask',
    kind: 'permission',
    worker: source.worker,
    task: source.id,
    title: 'Allow this command?',
    at: 30,
  }
  permissions.issues = [
    ask,
    { ...ask, id: 'guest', closed: 'Allow once', permissions: { network: { enabled: true } } },
    { ...ask, id: 'single', closed: 'Allow once' },
  ]
  await show(true, permissions)
  await input.fill('Allow this command')
  await selected.filter({ hasText: 'Task · Revised assignment scope' }).waitFor()
  await input.fill('Allow for turn')
  await selected.filter({ hasText: 'Allowed for this turn' }).waitFor()
  assert.equal(await page.getByRole('option').count(), 1)
  await input.fill('Allow once')
  await selected.filter({ hasText: 'Allowed once' }).waitFor()
  assert.equal(await page.getByRole('option').count(), 1)
  assert.deepEqual(errors, [])
})
