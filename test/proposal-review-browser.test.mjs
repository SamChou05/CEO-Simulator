import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

function fixture() {
  const steps = [
    { id: 'schema', worker: 'Bo', title: 'Design schema', deps: [], codeDeps: [], review: true },
    { id: 'preview', worker: 'Cy', title: 'Build preview', deps: ['schema'], codeDeps: [] },
    { id: 'ship', worker: 'Bo', title: 'Verify rollout', deps: ['schema', 'preview'], codeDeps: ['schema'] },
  ].map((step) => ({
    expected: 'Updated calendar',
    context: 'Use UTC',
    files: 'calendar.ts',
    review: false,
    ...step,
  }))
  const proposal = {
    id: 'plan',
    at: 2000,
    attempt: 'attempt',
    worker: 'Ada',
    goal: 'Fix calendar sync',
    steps,
  }
  const task = {
    id: 'source',
    worker: 'Ada',
    title: 'Plan calendar changes',
    at: 10,
    status: 'blocked',
    planOnly: true,
    deps: [],
    proposal,
    attempts: [
      { id: proposal.attempt, worker: 'Ada', startedAt: 1000, status: 'completed', cwd: '/fixture' },
    ],
  }
  const issue = {
    id: 'review',
    kind: 'review',
    worker: task.worker,
    task: task.id,
    proposalId: proposal.id,
    title: 'Review mission proposal',
    at: 2100,
  }
  const project = {
    id: 'project',
    name: 'Calendar',
    branch: 'main',
    cwd: '/fixture',
    workers: ['Ada', 'Bo', 'Cy'].map((name, skin) => ({
      id: name,
      name,
      skin,
      role: 'Developer',
      lead: name === 'Ada',
      archived: name === 'Cy',
      chat: [],
    })),
    tasks: [task],
    issues: [issue],
    notes: [],
    events: [],
    messages: [],
  }
  return { project, issue, task, proposal }
}

async function mount(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium for proposal review')
    return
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
        import { Details } from './src/Details'
        const root = createRoot(document.querySelector('.modal'))
        window.commands = []
        const act = async (type, data) => window.commands.push({type, data})
        const open = panel => window.commands.push({open: panel})
        const close = () => window.commands.push({closed:true})
        window.show = (p, panel) => flushSync(() => root.render(
          <Details p={p} panel={panel} open={open} act={act} close={close}/>
        ))
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  t.after(() => assert.deepEqual(errors, []))
  await page.setContent('<div class="shade"><div class="modal"></div></div>')
  const get = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.addStyleTag({ content: get('.css') })
  await page.addScriptTag({ content: get('.js') })
  const show = (project, kind = 'issue') =>
    page.evaluate(
      ([p, panel]) => window.show(p, panel),
      [project, { kind, id: kind === 'issue' ? 'review' : 'source' }],
    )
  const commands = () => page.evaluate(() => window.commands.splice(0))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const ordinary = page.getByRole('button', { name: /^Accept result$|^Send back$/ })
  const edit = button('Edit and launch…')
  const decline = button('Decline proposal')
  return { page, show, commands, button, ordinary, edit, decline }
}

test('a proposal opens only its isolated editor, keeps the source and requires explicit decline', async (t) => {
  const ui = await mount(t)
  if (!ui) return
  const { page, show, commands, button, ordinary, edit, decline } = ui
  const { project, proposal, task, issue } = fixture()
  await show(project)
  const region = page.getByRole('region', { name: 'Mission proposal' })
  const stages = region.getByRole('listitem')
  assert.equal(await stages.count(), 3)
  await region.getByText(proposal.goal).waitFor()
  await region.getByText(/Proposed by Ada.*Run 1/).waitFor()
  await region.getByText(/Choose a new owner/).waitFor()
  assert.match(await stages.nth(0).innerText(), /Design schema[\s\S]*Bo[\s\S]*Review required/)
  assert.match(await stages.nth(1).innerText(), /Cy · Archived[\s\S]*No review required/)
  assert.match(await stages.nth(2).innerText(), /Stage 1 \(code required\) · Stage 2 \(result only\)/)
  await stages.nth(0).getByText('Stage context').click()
  for (const text of ['Use UTC', 'calendar.ts', 'Updated calendar'])
    await stages.nth(0).getByText(text).waitFor()
  assert.equal(await ordinary.count(), 0)
  assert.equal(await page.getByLabel('Request changes').count(), 0)
  const editor = { open: { kind: 'missions', proposal: { task: task.id, id: proposal.id } } }
  await edit.click()
  assert.deepEqual(await commands(), [editor])
  await page.setViewportSize({ width: 320, height: 568 })
  assert.ok(await page.locator('.modal').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await show(project, 'task')
  await edit.click()
  assert.deepEqual(await commands(), [editor])
  await decline.click()
  await button('Keep proposal').click()
  assert.deepEqual(await commands(), [])
  await decline.click()
  // A replacement on the same panel must never inherit confirmation.
  proposal.id = issue.proposalId = 'replacement'
  await show(project, 'task')
  assert.equal(await button('Confirm decline').count(), 0)
  await decline.click()
  await button('Confirm decline').click()
  await page.waitForFunction(() => window.commands.at(-1)?.closed)
  assert.deepEqual(await commands(), [
    { type: 'declineProposal', data: { task: task.id, id: 'replacement' } },
    { closed: true },
  ])
  task.status = 'cancelled'
  issue.closed = 'Declined proposal'
  proposal.declinedAt = 5000
  await show(project)
  await region.getByText(/Proposal declined/).waitFor()
  assert.equal(await edit.count(), 0)
  assert.equal(await decline.count(), 0)
  assert.equal(await stages.count(), 3)
})

test('only an unambiguous current planning attempt exposes proposal actions', async (t) => {
  const ui = await mount(t)
  if (!ui) return
  const { show, commands, button, ordinary, edit, decline } = ui
  const { project, task, issue } = fixture()
  const invalid = {
    missing: (p) => p.workers.shift(),
    archived: (p) => {
      p.workers[0].archived = true
    },
    busy: (p) => {
      p.workers[0].run = { turn: 'busy' }
    },
    ambiguousAuthor: (p) => p.workers.push({ ...p.workers[0] }),
    ambiguousTask: (p) => p.tasks.push({ ...p.tasks[0] }),
  }
  const confirm = button('Confirm decline')
  for (const [reason, mutate] of Object.entries(invalid)) {
    const next = structuredClone(project)
    mutate(next)
    await show(project)
    await decline.click()
    await confirm.waitFor()
    await show(next)
    assert.equal(await confirm.count(), 0, reason)
    assert.equal(await edit.count(), 0, reason)
    assert.equal(await decline.count(), 0, reason)
    assert.equal(await ordinary.count(), 0, reason)
    // A later healthy snapshot cannot revive the discarded confirmation.
    await show(project)
    assert.equal(await confirm.count(), 0, reason)
    await decline.waitFor()
  }
  task.attempts.push({ ...task.attempts[0], id: 'newer' })
  await show(project)
  assert.equal(await edit.count(), 0)
  assert.equal(await decline.count(), 0)
  task.attempts.pop()
  project.issues.push({ ...issue, id: 'duplicate' })
  await show(project, 'task')
  assert.equal(await edit.count(), 0)
  assert.equal(await decline.count(), 0)
  project.issues.pop()
  delete task.proposal
  await show(project)
  assert.equal(await ordinary.count(), 0)
  delete issue.proposalId
  delete task.planOnly
  await show(project)
  await button('Accept result').waitFor()
  await button('Send back').waitFor()
  assert.deepEqual(await commands(), [])
})

test('decision changes require review and closed or mismatched proposals cannot launch', async (t) => {
  const ui = await mount(t)
  if (!ui) return
  const { page, show, commands, button, ordinary, edit, decline } = ui
  const { project, proposal, task, issue } = fixture()
  task.decisionRefs = [{ id: 'zone', revision: 1 }]
  issue.reviewChanges = [{ id: 'zone', revision: 2 }]
  const note = {
    id: 'zone',
    decision: true,
    text: 'Use local time',
    revision: 2,
    history: [{ revision: 1, text: 'Use UTC' }],
  }
  project.notes.push(note)
  await show(project)
  assert.ok(await edit.isDisabled())
  const confirm = button('Use v2')
  assert.ok(await confirm.isDisabled())
  task.assignmentVersion = 'before'
  await show(project)
  await confirm.focus()
  await page.keyboard.down('Space')
  task.assignmentVersion = 'after'
  await show(project)
  await page.keyboard.up('Space')
  assert.deepEqual(await commands(), [])
  assert.equal(await confirm.count(), 0)
  await button('Review updated task').click()
  assert.deepEqual(await commands(), [{ open: { kind: 'task', id: task.id } }])
  await show(project, 'task')
  await confirm.click()
  assert.deepEqual(await commands(), [
    {
      type: 'confirmDecision',
      data: {
        task: 'source',
        expectedAssignmentVersion: 'after',
        id: 'zone',
        previousRevision: 1,
        revision: 2,
      },
    },
  ])
  task.decisionRefs = issue.reviewChanges
  issue.reviewChanges = []
  await show(project)
  assert.ok(await edit.isEnabled())
  note.withdrawn = true
  await show(project)
  assert.ok(await edit.isDisabled())
  await page.getByText(/request a new plan/).waitFor()
  assert.ok(await decline.isEnabled())
  issue.proposalId = 'old'
  await show(project)
  await page.getByText(/original proposal is unavailable/).waitFor()
  assert.equal(await ordinary.count(), 0)
  assert.equal(await edit.count(), 0)
  assert.equal(await decline.count(), 0)
  issue.proposalId = proposal.id
  task.status = 'completed'
  proposal.mission = 'launched'
  issue.closed = 'Mission launched'
  await show(project)
  await button('Open mission').click()
  assert.deepEqual(await commands(), [{ open: { kind: 'missions', id: 'launched' } }])
  assert.equal(await decline.count(), 0)
  assert.equal(await edit.count(), 0)
  await page.setViewportSize({ width: 320, height: 568 })
  assert.ok(await page.locator('.modal').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
})
