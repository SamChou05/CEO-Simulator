import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const base = '9'.repeat(40)
const sha = 'a'.repeat(40)
const head = 'd'.repeat(40)
const api = {
  task: 'api',
  worker: 'ari',
  attempt: 'a2',
  base,
  revision: sha,
  status: 'missing',
  reason: 'API commit is missing from this checkout.',
}
const ui = {
  task: 'ui',
  worker: 'jen',
  status: 'unverifiable',
  reason: 'No clean checkout observation.',
}
const qa = {
  project: false,
  workers: ['kai'],
  dependents: ['tests'],
  branch: 'qa',
  revision: head,
  items: [api, ui],
}
const requirements = {
  project: 'editor',
  task: 'tests',
  view: 'requirements',
  targets: [qa],
  partial: false,
}
const targets = {
  project: 'editor',
  task: 'api',
  view: 'targets',
  partial: true,
  note: 'Only the first two checkouts were inspected.',
  targets: [
    {
      project: true,
      workers: [],
      dependents: [],
      branch: 'staging',
      revision: sha,
      items: [{ ...api, status: 'present', reason: 'The recorded files are present.' }],
    },
    {
      ...qa,
      workers: ['kai', 'maya'],
      dependents: ['tests', 'smoke'],
      items: [{ ...api, status: 'changed', reason: 'src/app.ts changed after the recorded commit.' }],
    },
  ],
}
function project() {
  const attempt = { status: 'completed', worker: 'ari', cwd: '/fixture/api' }
  const revision = (revision) => ({ branch: 'feature/api', revision, dirty: false })
  const mid = '7'.repeat(40)
  return {
    id: 'editor',
    name: 'Atlas',
    cwd: '/fixture/main',
    branch: 'staging',
    workers: [
      { id: 'ari', name: 'Ari', cwd: '/fixture/api' },
      { id: 'jen', name: 'Jen' },
      { id: 'kai', name: 'Kai', cwd: '/fixture/qa' },
      { id: 'maya', name: 'Maya', cwd: '/fixture/qa' },
    ],
    tasks: [
      {
        id: 'api',
        worker: 'ari',
        title: 'Implement search',
        status: 'completed',
        attempts: [
          { ...attempt, id: 'a1', before: revision(base), after: revision(mid) },
          { ...attempt, id: 'a2', before: revision(mid), after: revision(sha) },
        ],
      },
      { id: 'ui', worker: 'jen', title: 'Implement search', status: 'completed' },
      {
        id: 'tests',
        worker: 'kai',
        title: 'Exercise the search filters',
        status: 'waiting',
        codeDeps: ['api', 'ui'],
      },
      {
        id: 'smoke',
        worker: 'maya',
        title: 'Exercise the search filters',
        status: 'queued',
        codeDeps: ['api'],
      },
    ],
    issues: [],
    messages: [],
    notes: [],
    events: [],
  }
}

test('read-only code inspection keeps checkouts distinct and invalidates late and mismatched reads', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium to exercise the code review')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
        import { createRoot } from 'react-dom/client'
        import { flushSync } from 'react-dom'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import './src/details.css'
        import { Context } from './src/details/context'
        import { CodeReview } from './src/details/CodeReview'
        const root = createRoot(document.querySelector('.modal'))
        window.reads = []
        window.events = []
        const open = panel => window.events.push(panel)
        Object.defineProperty(navigator, 'clipboard', {value: {writeText(value) {
          if (window.fail) throw Error('denied')
          window.events.push({copy:value})
        }}})
        window.show = ([p,tab]) => {
          const panel = {kind:'codeReview',id:tab==='consumer'?'tests':'api',tab}
          const act = (type,data) => new Promise((resolve,reject) => window.reads.push({type,data,resolve,reject}))
          flushSync(() => root.render(
            <Context.Provider value={{p,panel,act,open,run:async (type,data,done)=>{
              window.events.push({type,data})
              done()
              return true
            }}}>
              <div className="rd rd-modal"><CodeReview /></div>
            </Context.Provider>
          ))
        }
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true, reducedMotion: 'reduce' })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.setContent('<!doctype html><div class="shade panel-codeReview"><div class="modal"></div></div>')
  const code = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.addStyleTag({ content: code('.css') })
  await page.addScriptTag({ content: code('.js') })
  const show = (p, tab = 'consumer') => page.evaluate((args) => window.show(args), [p, tab])
  const requests = () => page.evaluate(() => window.reads.map(({ type, data }) => ({ type, data })))
  // React starts each read in an effect, which may run after the keypress
  // returns. Wait for the actual request before driving its response.
  const waitForRead = (index) => page.waitForFunction((i) => window.reads.length > i, index)
  async function reply(index, data) {
    await waitForRead(index)
    await page.evaluate(([index, data]) => window.reads[index].resolve(data), [index, data])
  }
  const events = () => page.evaluate(() => window.events.splice(0))
  const button = (name) => page.getByRole('button', { name })
  const refresh = () => button('Refresh inspection').press('Enter')
  const record = page.locator('.cr-recorded summary')
  const compare = button('Compare recorded commits')
  const fits = async () => {
    assert.deepEqual(
      await page
        .locator('.modal, .cr-body, .cr-checkout, .cr-body button:visible, .cr-body code:visible')
        .evaluateAll((els) =>
          els.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.outerHTML.slice(0, 120)),
        ),
      [],
    )
    // The app header is fixed height. Checkout headers must instead grow
    // with branch names, long worktree paths and inspection reasons.
    assert.equal(
      await page
        .locator('.cr-checkout > *')
        .evaluateAll((els) => els.every((el) => el.scrollHeight <= el.clientHeight + 1)),
      true,
    )
  }
  const consumer = { type: 'reviewIntegration', data: { task: 'tests', view: 'requirements' } }
  const producer = { type: 'reviewIntegration', data: { task: 'api', view: 'targets' } }
  const p = project()
  p.tasks[0].review = true
  p.issues.push({
    id: 'approval',
    worker: 'ari',
    task: 'api',
    kind: 'review',
    closed: 'Accept result',
    acceptance: { attempt: 'a2', revision: sha },
  })
  await show({ ...p, demo: true })
  await show({ ...p, tasks: [...p.tasks, p.tasks[2]] })
  await show(p, 'unknown')
  assert.deepEqual(await requests(), [])
  await show(p)
  await refresh() // blocked while already loading
  await show({ ...p, events: [{ id: 'unrelated' }] })
  assert.deepEqual(await requests(), [consumer])
  await reply(0, requirements)
  await page.getByText(api.reason).waitFor()
  await page.getByText(ui.reason).waitFor()
  assert.equal(await record.count(), 1)
  await record.press('Enter')
  await page.getByText('/fixture/api').waitFor()
  await page.getByText('/fixture/qa').waitFor()
  await fits()
  await page.keyboard.press('Tab')
  assert.match(
    await page.evaluate(() => document.activeElement.getAttribute('aria-label')),
    /^Copy recorded commit/,
  )
  await page.keyboard.press('Enter')
  await page.getByText('Copied', { exact: true }).waitFor()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await button('View review receipt').press('Enter')
  await button(/Implement search.*Jen/).press('Enter')
  assert.deepEqual(await events(), [
    { copy: sha },
    { kind: 'git', worker: 'ari', source: base, target: sha },
    { kind: 'issue', id: 'approval' },
    { kind: 'task', id: 'ui' },
  ])

  // Start a new read, change assignment while it is pending, then return
  // to the original snapshot. Neither old success may become current.
  await refresh()
  await show({ ...p, tasks: p.tasks.map((t) => (t.id === 'tests' ? { ...t, assignmentVersion: 'new' } : t)) })
  await page.getByRole('alert').waitFor()
  await show(p)
  await refresh()
  const dirty = {
    ...requirements,
    targets: [
      { ...qa, items: [{ ...api, status: 'dirty', reason: 'Commit your local changes first.' }, ui] },
    ],
  }
  await reply(2, dirty)
  await page.getByText('Uncommitted changes', { exact: true }).waitFor()
  await reply(1, requirements)
  assert.equal(await page.getByText(api.reason).count(), 0)
  await show({ ...p, workers: p.workers.map((w) => (w.id === 'kai' ? { ...w, cwd: '/elsewhere' } : w)) })
  assert.equal(await record.count(), 0)
  await page.getByRole('alert').waitFor()
  await show(p)
  await refresh()
  await reply(3, { ...requirements, project: 'another' })
  await page.getByRole('alert').waitFor()
  await refresh()
  await reply(4, { ...requirements, targets: [{ ...qa, items: [{ ...api, attempt: 'old' }, ui] }] })
  await page.getByRole('alert').waitFor()
  assert.equal(await record.count(), 0)
  await refresh()
  await waitForRead(5)
  await page.evaluate(() => window.reads[5].reject(Error('Checkout unavailable')))
  await page.getByText('Checkout unavailable', { exact: true }).waitFor()
  await refresh()

  // A different panel opens while the previous request is still in flight.
  await page.setViewportSize({ width: 320, height: 568 })
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'dark'
    document.documentElement.style.setProperty('--accent', '#ad9cff')
    window.fail = true
  })
  const narrow = project()
  narrow.workers[2].cwd = narrow.workers[3].cwd = '/fixture/' + 'x'.repeat(150)
  await show(narrow, 'producer')
  await reply(7, targets)
  await page.getByText('Partial inspection').waitFor()
  await page.getByText(targets.note).waitFor()
  await page.getByText('Files changed').waitFor()
  await page.getByText('Present', { exact: true }).waitFor()
  assert.equal(await page.getByText('Agent checkout').count(), 1)
  await reply(6, requirements)
  await record.press('Enter')
  await button(/Copy recorded commit/).press('Enter')
  await page.getByText(/Copy unavailable/).waitFor()
  await fits()
  await button(/Exercise the search filters.*Maya/).press('Enter')
  assert.deepEqual(await events(), [{ kind: 'task', id: 'smoke' }])
  await show({ ...narrow, workers: [...narrow.workers, narrow.workers[0]] }, 'producer')
  await refresh()
  await reply(8, targets)
  await page.getByText('Present', { exact: true }).waitFor()
  assert.equal(await record.count(), 0)
  assert.equal(await compare.count(), 0)
  await refresh()
  await reply(9, { ...targets, targets: [{ ...targets.targets[1], dependents: ['ui'] }] })
  await page.getByRole('alert').waitFor()
  assert.equal(await page.locator('.cr-task').count(), 0)

  // A shared target with an unverifiable local history can still expose
  // historical source evidence. No acceptance can be inferred by title.
  p.workers[2].cwd = undefined
  p.issues[0].acceptance.attempt = 'a1'
  await show(p)
  await reply(10, {
    ...requirements,
    targets: [
      {
        ...qa,
        project: true,
        branch: 'staging',
        items: [{ ...api, status: 'unverifiable', reason: 'Cannot read the shared checkout.' }, ui],
      },
    ],
  })
  await page.getByText('Cannot read the shared checkout.').waitFor()
  await page.getByText('/fixture/main').waitFor()
  await record.press('Enter')
  await compare.waitFor()
  await fits()
  assert.equal(await button('View review receipt').count(), 0)
  assert.deepEqual(await events(), [])
  assert.deepEqual(await requests(), [...Array(7).fill(consumer), producer, producer, producer, consumer])

  // The browser may already be a snapshot behind when the review opens.
  // Every returned edge is real, but the second dependent is missing.
  const complete = { ...targets, partial: false, note: undefined }
  const [root, group] = targets.targets
  let next = (await requests()).length
  await show(project(), 'producer')
  for (const dependents of [['tests'], ['tests', 'tests']]) {
    const old = { ...group, workers: ['kai'], dependents }
    await reply(next++, { ...complete, targets: [root, old] })
    await page.getByRole('alert').waitFor()
    assert.equal(await page.locator('.cr-task').count(), 0)
    await refresh()
  }
  await reply(next++, { ...targets, targets: [root] })
  await page.getByText('Partial inspection').waitFor()
  await refresh()
  await reply(next++, complete)
  await page.getByText('Files changed').waitFor()
  assert.equal(await page.locator('.cr-task').count(), 2)
  const split = project()
  split.workers[3].cwd = '/fixture/other'
  await show(split, 'producer')
  await refresh()
  await reply(next++, complete)
  await page.getByRole('alert').waitFor()
  assert.equal(await page.locator('.cr-task').count(), 0)

  // Previewing or cancelling never authorizes a checkout update. A divergent
  // target exposes overlapping files but no action, even on a narrow panel.
  await show(project())
  await reply(next++, requirements)
  const inspect = () => button('Preview integration').press('Enter')
  const approve = button('Approve fast-forward')
  await inspect()
  const preview = {
    source: { branch: 'feature/api', revision: sha },
    target: { branch: 'qa', revision: head },
    base,
    files: ['api.ts'],
    diff: '+export const answer = 42',
  }
  await reply(next++, { ...preview, reason: 'Integrate manually.', overlaps: ['api.ts'] })
  await page.getByText('Changed on both branches · api.ts').waitFor()
  assert.equal(await approve.count(), 0)
  await button('Cancel').press('Enter')
  await inspect()
  const merge = button('Approve merge')
  const editor = page.getByRole('textbox', { name: 'Resolve api.ts' })
  const submit = button('Preview resolution')
  const marked = '<<<<<<< Destination\nlocal\n=======\nincoming\n>>>>>>> Incoming\n'
  await reply(next++, {
    ...preview,
    reason: 'Resolve conflicts manually.',
    overlaps: ['api.ts'],
    conflictReview: 'conflict',
    conflicts: [{ path: 'api.ts', text: marked }],
  })
  await editor.waitFor()
  assert.equal(await editor.inputValue(), marked)
  assert.equal(await submit.isDisabled(), true)
  assert.equal(await merge.count(), 0)
  await fits()
  const text = 'local\nincoming\n'
  await editor.fill(text)
  await submit.press('Enter')
  const resolved = {
    ...preview,
    overlaps: ['api.ts'],
    resolved: ['api.ts'],
    tree: 'f'.repeat(40),
    combinedDiff: ' local\n+incoming',
    overlapDiff: '+local\n+incoming',
    review: 'merge-approved',
  }
  await reply(next++, resolved)
  assert.deepEqual((await requests()).at(-1).data.resolutions, [{ path: 'api.ts', text }])
  assert.equal((await requests()).at(-1).data.conflictReview, 'conflict')
  await page.getByLabel('Combined changes').waitFor()
  assert.equal(await page.getByLabel('Merged files compared with base').innerText(), resolved.overlapDiff)
  await fits()
  await button('Edit resolution').press('Enter')
  assert.equal(await editor.inputValue(), text)
  assert.equal(await merge.count(), 0)
  await submit.press('Enter')
  await reply(next++, { ...resolved, review: 'final' })
  assert.deepEqual(await events(), [])
  await merge.press('Enter')
  assert.deepEqual(await events(), [
    { type: 'integrateCommit', data: { task: 'tests', review: 'final' } },
    { kind: 'task', id: 'tests', tab: 'checks' },
  ])
  await refresh()
  await reply(next++, { ...requirements, targets: [{ ...qa, revision: base }] })
  await inspect()
  const reviewed = { ...preview, target: { ...preview.target, revision: base }, review: 'approved' }
  await reply(next++, reviewed)
  await page.getByText(preview.diff).waitFor()
  await fits()
  await button('Cancel').press('Enter')
  assert.deepEqual(await events(), [])
  await inspect()
  await reply(next++, reviewed)
  assert.deepEqual((await requests()).at(-1), {
    type: 'previewIntegration',
    data: {
      task: 'tests',
      producer: 'api',
      attempt: 'a2',
      sourceRevision: sha,
      branch: 'qa',
      revision: base,
    },
  })
  await approve.press('Enter')
  assert.deepEqual(await events(), [
    { type: 'integrateCommit', data: { task: 'tests', review: 'approved' } },
    { kind: 'task', id: 'tests', tab: 'checks' },
  ])
  assert.deepEqual(errors, [])
})
