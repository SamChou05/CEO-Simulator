import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { assignmentState } from '../server/github/related.mjs'

const github = { repo: 'garden/picker', kind: 'pr', number: 42 }
const fork = { ...github, repo: 'fork/picker' }
const task = { id: 't1', github, worker: 'one', title: 'Existing repair', status: 'working', at: 1 }
const project = {
  id: 'garden',
  cwd: '/fixture',
  name: 'Garden',
  workers: [
    { id: 'one', name: 'Ari' },
    { id: 'two', name: 'Bea' },
  ],
  tasks: [task, { ...task, id: 't2', github: fork, title: 'Fork repair' }],
}

function detail(oid, failed, body = 'Initial review') {
  const checksState = failed ? 'FAILURE' : 'SUCCESS'
  const reviewDecision = failed ? 'CHANGES_REQUESTED' : 'APPROVED'
  return {
    kind: 'pr',
    number: 42,
    title: 'Fix keyboard focus',
    body: 'Private description',
    author: 'contributor',
    state: 'OPEN',
    updatedAt: '2026-12-01T12:00:00Z',
    labels: [],
    head: 'fix',
    base: 'main',
    oid,
    checksState,
    reviewDecision,
    checks: [
      { name: 'Focus regression', state: checksState },
      { name: 'Passing noise', state: 'SUCCESS' },
    ],
    reviews: [
      { author: 'reviewer', state: reviewDecision, oid, body },
      { author: 'prior', state: 'COMMENTED', oid: 'f'.repeat(40), body: 'Different head body' },
      { author: 'unknown', state: 'COMMENTED', body: 'Unbound review body' },
    ],
  }
}

test('tracked PR follow-up confirms exactly the reviewed evidence and guards late reads', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for browser tests')
  }
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, viewport: { width: 390, height: 844 } })
  page.setDefaultTimeout(4000)
  const errors = []
  const origin = 'https://relay.invalid/'
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', (route) => {
    if (route.request().url() === origin)
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><div class="shade panel-github"><div class="modal" id="root"></div></div>',
      })
    errors.push(route.request().url())
    return route.abort()
  })
  await page.goto(origin)
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import {StrictMode} from 'react'
        import {flushSync} from 'react-dom'
        import {createRoot} from 'react-dom/client'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import GitHub from './src/github/GitHub'

        const root = createRoot(document.querySelector('#root'))
        window.drafts = []
        window.opened = []
        window.calls = []
        async function act(type, args) {
          window.calls.push({ type, ...args })
          if (type === 'saveTrackedRepair') return 'saved'
          if (type === 'launchTrackedRepair') return 'repair-task'
          if (type !== 'githubDetail') throw Error('Unexpected action')
          if (window.fail) {
            window.fail = false
            throw Error('Synthetic read failure')
          }
          const url = 'https://github.com/' + args.repo + '/pull/' + args.number
          const item = { ...window.item, url }
          if (window.pause) {
            window.pause = false
            await new Promise(resolve => window.release = resolve)
          }
          return { repo: args.repo, item }
        }
        window.show = (p, github) => flushSync(() => root.render(<StrictMode>
          <GitHub p={p} panel={{kind:'github', github}} act={act} close={() => {}}
            open={panel => window.drafts.push(panel)} onOpenTask={id => window.opened.push(id)}/>
        </StrictMode>))
      `,
    },
    bundle: true,
    write: false,
    jsx: 'automatic',
    outdir: 'memory',
  })
  await page.addStyleTag({ content: outputFiles.find((f) => f.path.endsWith('.css')).text })
  await page.addScriptTag({ content: outputFiles.find((f) => f.path.endsWith('.js')).text })
  const setItem = (item) =>
    page.evaluate((item) => {
      window.item = item
    }, item)
  const show = (ref, p = project) => page.evaluate(([p, ref]) => window.show(p, ref), [p, ref])
  const press = (name) => page.getByRole('button', { name }).click()
  const review = () => press('Review follow-up')
  const confirm = page.getByRole('button', { name: 'Refresh & draft separate task' })
  async function holdConfirmation(button = confirm) {
    await page.evaluate(() => {
      delete window.release
      window.pause = true
    })
    await button.click()
    await page.waitForFunction(() => !!window.release)
  }
  const storage = () => page.evaluate(() => JSON.stringify(localStorage))
  const drafts = () => page.evaluate(() => window.drafts)

  await setItem(detail('a'.repeat(40), false))
  await show(github)
  await page.getByLabel('Tracking owner').selectOption('two')
  await press('Track locally')
  await page.getByRole('button', { name: 'Stop tracking' }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Review follow-up' }).count(), 0)
  await setItem(detail('b'.repeat(40), true, 'Prior comment'))
  await press('Refresh from GitHub')
  await review()
  await press('Cancel')
  await show(github, { ...project, workers: [project.workers[0], { ...project.workers[1], archived: true }] })
  assert.equal(await page.getByRole('button', { name: 'Review follow-up' }).count(), 0)
  await show(github)
  await review()
  await press(/Existing repair/)
  assert.equal(await page.getByRole('button', { name: /Fork repair/ }).count(), 0)
  assert.deepEqual(await page.evaluate(() => window.opened), ['t1'])
  assert.equal(await page.evaluate(() => window.calls.length), 2)
  assert.deepEqual(await drafts(), [])

  // Retrying a failed verification only refreshes the item, never the draft.
  await page.evaluate(() => {
    window.fail = true
  })
  await confirm.click()
  await page.getByText('Synthetic read failure').waitFor()
  await press('Try again')
  await review()
  assert.deepEqual(await drafts(), [])

  // Even a body-only change with identical review metadata invalidates approval.
  const oid = 'c'.repeat(40)
  for (const body of ['Prior comment', 'Revised comment']) {
    await setItem(detail(oid, true, body))
    await confirm.click()
    await page
      .getByText(/PR changed/)
      .first()
      .waitFor()
    assert.deepEqual(await drafts(), [])
    await review()
  }
  const reference = await page.locator('pre').textContent()
  for (const expected of [
    'https://github.com/garden/picker/pull/42',
    oid,
    'Focus regression',
    'Revised comment',
  ])
    assert.ok(reference.includes(expected), expected)
  assert.doesNotMatch(
    reference,
    /Passing noise|Private description|Prior comment|Different head body|Unbound review body/,
  )

  async function changeTasksWhileReading(tasks, button = confirm) {
    await holdConfirmation(button)
    await show(github, { ...project, tasks })
    await page.evaluate(() => window.release())
    await page
      .getByRole('alert')
      .filter({ hasText: /linked work/ })
      .waitFor()
    assert.deepEqual(await drafts(), [])
  }
  // A settings-only update to the same owner also consumes a pending approval.
  await holdConfirmation()
  await show(github, {
    ...project,
    workers: [project.workers[0], { ...project.workers[1], missionVersion: 'new-settings' }],
  })
  await page.evaluate(() => window.release())
  await page
    .getByRole('alert')
    .filter({ hasText: /linked work/ })
    .waitFor()
  assert.deepEqual(await drafts(), [])
  await show(github)
  await review()

  // An assignment can change in another tab while confirmation is pending.
  await changeTasksWhileReading([{ ...task, worker: 'two' }, project.tasks[1]])

  // A repair can start and finish during the read. The unfinished set and
  // reference warning are unchanged, but the read began before completion.
  const firstDraft = page.getByRole('button', { name: 'Refresh & draft', exact: true })
  await show(github, { ...project, tasks: [] })
  await review()
  await holdConfirmation(firstDraft)
  await show(github, { ...project, tasks: [task] })
  await show(github, { ...project, tasks: [{ ...task, status: 'completed' }] })
  await page.evaluate(() => window.release())
  await page.getByText(/A linked task completed/).waitFor()
  assert.deepEqual(await drafts(), [])
  await page
    .getByRole('alert')
    .filter({ hasText: /linked work/ })
    .waitFor()

  // The next read includes that completion. Newly matching evidence still changes the warning.
  const evidence = { kind: 'github', text: reference, edited: false }
  await review()
  await changeTasksWhileReading([{ ...task, status: 'completed', evidence }], firstDraft)
  await review()
  await page.getByText(/A linked task already has this reference/).waitFor()
  await holdConfirmation()
  await show(fork)
  await page.getByRole('button', { name: /Fork repair/ }).waitFor()
  await page.evaluate(async () => {
    window.release()
    await new Promise(requestAnimationFrame)
  })
  assert.deepEqual(await drafts(), [])

  // A fresh read that began after a completion can still open a draft.
  const previous = { ...task, id: 'previous', status: 'completed' }
  await show(github, { ...project, tasks: [...project.tasks, previous] })
  await review()
  const unacknowledged = await storage()
  await confirm.evaluate((button) => {
    button.click()
    button.click()
  })
  await page.waitForFunction(() => window.drafts.length > 0)
  assert.deepEqual(await drafts(), [
    {
      kind: 'task',
      worker: 'two',
      github,
      expectedGitHub: assignmentState(project, github).scope,
      evidenceKind: 'github',
      contextDraft: reference,
      watchSignals: JSON.parse(JSON.parse(unacknowledged)['relay:github-watch:v1:garden:garden/picker'])[0]
        .current,
    },
  ])
  const read = { type: 'githubDetail', ...github }
  assert.deepEqual(await page.evaluate(() => window.calls), [
    ...Array(11).fill(read),
    { type: 'githubDetail', ...fork },
    read,
    read,
  ])
  assert.equal(await storage(), unacknowledged, 'Opening a draft must not acknowledge the change')
  assert.doesNotMatch(unacknowledged, /regression|comment|description/i)
  const current = detail('e'.repeat(40), true)
  current.truncated = false
  current.draft = false
  current.checks.forEach((row, i) => {
    row.id = 'job' + i
  })
  const repairProject = {
    ...project,
    workers: project.workers.map((w) => ({ ...w, missionVersion: 'profile-' + w.id })),
    tasks: [],
  }
  await show(github, repairProject)
  await setItem(current)
  await press('Refresh from GitHub')
  await review()
  const save = page.getByRole('button', { name: 'Save repair draft' })
  assert.equal(await save.isDisabled(), true)
  await page.getByLabel('Repair owner').selectOption('profile-two')
  await save.click()
  const saved = await page.evaluate(() => window.calls.at(-1))
  assert.equal(saved.type, 'saveTrackedRepair')
  assert.deepEqual(saved.failed, ['job0'])
  assert.equal(saved.owner, 'two')
  assert.doesNotMatch(JSON.stringify(saved), /comment|regression|Private/i)
  const row = {
    ...saved,
    id: 'saved',
    event: 'digest',
    account: 'default',
    branch: 'main',
    cwd: project.cwd,
    count: 1,
  }
  await show(github, { ...repairProject, trackedRepairs: [row] })
  await press('Cancel')
  await press('Start one-turn repair')
  const launch = await page.evaluate(() => window.calls.at(-1))
  assert.equal(launch.type, 'launchTrackedRepair')
  assert.equal(launch.draft, 'saved')
  assert.equal(launch.event, 'digest')
  assert.deepEqual((await drafts()).at(-1), { kind: 'task', id: 'repair-task' })
  assert.deepEqual(errors, [])
})
