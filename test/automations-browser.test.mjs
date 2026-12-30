import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const root = fileURLToPath(new URL('..', import.meta.url))
const { outputFiles } = await build({
  absWorkingDir: root,
  stdin: {
    contents: `
      import { useState } from 'react'
      import { createRoot } from 'react-dom/client'
      import './src/style.css'
      import './src/workspace.css'
      import './src/themes.css'
      import PasteLimit from './src/PasteLimit'
      import Automations from './src/automations/Automations'
      const version = {
        revision: Number(sessionStorage.getItem('fixture-revision') || 1),
        fieldIds: ['initial-0', 'initial-1'],
        routine: { name: 'Weekly report', instructions: 'Write a weekly report.', fields: ['Figures', 'Blockers'] },
        layout: 'columns', accent: 'default',
      }
      const accounts = ['default', 'work'].map(id => ({
        id, name: id === 'work' ? 'Work' : 'Default', provider: 'codex', online: true, signedIn: true,
      }))
      function Harness() {
        const [open, show] = useState(true)
        const [host, update] = useState(window.useDefault ? {} : { accounts })
        window.updateConnection = update
        return <>
          <button onClick={() => show(true)}>Open automations</button>
          {open && <Automations space="custom-01800000-0000-4000-8000-000000000001" version={version} {...host}
            close={() => show(false)} useDraft={(job, run) => {
              if (window.failDraft) throw Error('Could not keep both drafts on this device.')
              window.openedDraft = { job: job.id, run: run.id, output: run.output }
              show(false)
            }} />}
        </>
      }
      createRoot(document.getElementById('root')).render(<><PasteLimit /><Harness /></>)
    `,
    loader: 'tsx',
    resolveDir: root,
  },
  bundle: true,
  jsx: 'automatic',
  write: false,
  outdir: 'memory',
})

const origin = 'https://relay.invalid'
const space = 'custom-01800000-0000-4000-8000-000000000001'
const example = '01800000-0000-4000-8000-000000000002'
const other = '01800000-0000-4000-8000-000000000003'
const authored = 'Lead with figures.'
const observation = {
  id: example,
  revision: 1,
  createdAt: 1700000000000,
  title: 'Report May',
  correction: authored,
}
const suggestion = {
  id: 'workflow-pattern',
  revision: 1,
  exampleIds: [example, other],
  instructions: 'Summarize the figures and list blockers.',
  preference: authored,
  reason: 'Two saved reports use the same steps.',
}
const finished = {
  id: 'completed-run',
  at: 1700000001000,
  status: 'complete',
  title: 'Ready to review',
  output: 'Draft report.',
  error: '',
}
const button = (root, name) => root.getByRole('button', { name, exact: true })
const field = (root, name) => root.getByRole('textbox', { name, exact: true })
const checkbox = (root, name) => root.getByRole('checkbox', { name, exact: true })

async function fixture(
  t,
  initial = { learning: { enabled: false, observations: [] }, suggestion: null, jobs: [] },
  profile,
  connection,
) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium for the Automations browser checks')
    return
  }
  t.after(() => browser.close())
  const context = await browser.newContext({ offline: true, viewport: { width: 1280, height: 840 } })
  const page = await context.newPage()
  if (connection) {
    await page.addInitScript(() => {
      window.useDefault = true
    })
    await context.route(origin + '/api/state', (route) => route.fulfill({ json: connection }))
  }
  if (profile) {
    await page.addInitScript(
      ({ space, profile }) => {
        localStorage.setItem('relay:design-account:' + space, profile)
      },
      { space, profile },
    )
  }
  page.setDefaultTimeout(8000)
  const requests = []
  const errors = []
  const state = structuredClone(initial)
  page.on('pageerror', (error) => errors.push(error.message))
  await context.route(origin + '/', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' }),
  )
  await context.route(origin + '/api/desks/automations', async (route) => {
    const body = route.request().postDataJSON()
    requests.push(body)
    const job = state.jobs.find(({ id }) => id === body.id)
    if (['pause', 'resume', 'disable', 'retry', 'cancel', 'supply'].includes(body.action)) {
      if (!job || job.generation !== body.generation) {
        await route.fulfill({
          status: 409,
          json: { error: 'This automation changed. Review it and try again.' },
        })
        return
      }
      job.generation++
    }
    switch (body.action) {
      case 'learning':
        state.learning.enabled = body.enabled
        break
      case 'correct':
        assert.equal(body.expected, state.learning.observations.find(({ id }) => id === body.id).correction)
        state.learning.observations.find(({ id }) => id === body.id).correction = body.correction
        break
      case 'forget':
        state.learning.observations = state.learning.observations.filter(
          ({ id }) => body.id !== '*' && id !== body.id,
        )
        break
      case 'dismiss':
        state.suggestion = null
        break
      case 'once':
      case 'schedule':
        if (!job)
          state.jobs.push({
            id: body.id,
            reviewId: body.reviewId,
            generation: 1,
            revision: body.revision,
            plan: { ...body.plan, inputs: body.action === 'once' ? [] : body.plan.inputs },
            dueAt: body.dueAt,
            status: body.action === 'once' ? 'complete' : 'scheduled',
            runs: body.action === 'once' ? [finished] : [],
          })
        break
      case 'pause':
        job.status = 'paused'
        break
      case 'resume':
        job.status = 'scheduled'
        break
      case 'disable':
        job.status = 'disabled'
        break
      case 'retry':
        job.status = 'running'
        job.plan.inputs = []
        break
      case 'supply':
        job.plan.inputs = body.inputs
        if (job.status === 'needs-input') job.status = 'scheduled'
        break
    }
    await route.fulfill({ json: { result: state } })
  })
  async function launch() {
    await page.goto(origin)
    await page.addStyleTag({ content: outputFiles.find(({ path }) => path.endsWith('.css')).text })
    await page.addScriptTag({ content: outputFiles.find(({ path }) => path.endsWith('.js')).text })
    await dialog.getByRole('heading', { name: 'Run history' }).waitFor()
  }
  const dialog = page.getByRole('dialog', { name: 'Automations', exact: true })
  await launch()
  return {
    page,
    dialog,
    state,
    launch,
    requests,
    errors,
    writes: () => requests.filter(({ action }) => action !== 'inspect'),
    poll: () =>
      page.waitForResponse(
        (response) =>
          response.url().endsWith('/api/desks/automations') &&
          response.request().postDataJSON().action === 'inspect',
      ),
  }
}

test('a lost decision receipt resolves only against the reviewed run and leaves schedule edits alone', async (t) => {
  const job = {
    id: example,
    generation: 8,
    revision: 1,
    status: 'needs-input',
    dueAt: Date.now() + 86400000,
    plan: { instructions: 'Check stock.', preference: '', account: '', inputs: [] },
    runs: [finished, { ...finished, id: 'previous-run', output: 'Check the archive.' }],
  }
  const app = await fixture(t, {
    learning: { enabled: false, observations: [] },
    suggestion: null,
    jobs: [job],
  })
  if (!app) return
  const { page, dialog, state, errors } = app
  await page.setViewportSize({ width: 840, height: 560 })
  const decisions = []
  const [latest, earlier] = state.jobs[0].runs
  await page.route(origin + '/api/desks/automations', (route) => {
    const body = route.request().postDataJSON()
    if (body.action !== 'review-report') return route.fallback()
    decisions.push(body)
    const run = decisions.length === 1 ? earlier : latest
    run.review = { decision: 'accepted', version: 1 }
    return route.abort()
  })
  const values = field(dialog, 'Next run Figures')
  await values.fill('Next week only')
  await button(dialog, 'Review report').press('Enter')
  const opened = dialog.locator('.automation-runs details[open]')
  assert.equal(await opened.locator('pre').textContent(), finished.output)
  assert.ok(await opened.locator('summary').evaluate((el) => el === document.activeElement))
  const accept = button(opened, 'Accept report')
  await accept.press('Enter')
  await dialog.locator('[data-run="previous-run"]').getByText('Accepted', { exact: true }).waitFor()
  await dialog.getByRole('alert').waitFor()
  await opened.getByText('Needs review', { exact: true }).waitFor()
  assert.equal(decisions.length, 1)
  assert.ok(await accept.evaluate((el) => el === document.activeElement))
  await page.keyboard.press('Enter')
  await opened.getByText('Accepted', { exact: true }).waitFor()
  await dialog.getByRole('alert').waitFor({ state: 'hidden' })
  const expected = {
    space,
    action: 'review-report',
    id: example,
    runId: latest.id,
    decision: 'accepted',
    expected: 0,
  }
  assert.deepEqual(decisions, [expected, expected])
  assert.equal(await values.inputValue(), 'Next week only')
  assert.deepEqual(app.writes(), [])
  assert.deepEqual(errors, [])
})

test('long pastes never truncate or approve a correction, plan or next run', async (t) => {
  const job = {
    id: other,
    generation: 3,
    revision: 1,
    dueAt: Date.now() + 60_000,
    status: 'needs-input',
    plan: { instructions: 'Write a weekly report.', preference: '', inputs: [], account: '' },
    runs: [],
  }
  const app = await fixture(t, {
    learning: { enabled: true, observations: [observation] },
    suggestion,
    jobs: [job],
  })
  if (!app) return
  const { page, dialog, writes, errors, poll } = app
  await page.setViewportSize({ width: 1024, height: 600 })
  await page.context().grantPermissions(['clipboard-write'], { origin })
  // Use Chromium's paste command so native maxLength applies if the guard is missing.
  async function paste(text) {
    await page.evaluate((value) => navigator.clipboard.writeText(value), text)
    await page.keyboard.press('ControlOrMeta+v')
  }
  await dialog.getByRole('region', { name: 'Learning' }).getByText('Report May').click()
  await field(dialog, 'Correction for Report May').fill('Use weekly figures.')
  await checkbox(dialog, 'Include preference').check()
  await field(dialog, 'Fresh Figures').fill('13 requests')
  await field(dialog, 'Fresh Blockers').fill('No blockers')
  await field(dialog, 'Next run Figures').fill('18 requests')
  await field(dialog, 'Next run Blockers').fill('Pending review')
  await dialog.getByLabel('Next run', { exact: true }).fill('2099-01-07T10:00')
  for (const name of ['Save correction', 'Run once', 'Approve weekly schedule', 'Supply fresh inputs'])
    assert.ok(await button(dialog, name).isEnabled())

  const warning = page.getByRole('alertdialog', { name: 'Paste too long' })
  for (const [name, limit, key] of [
    ['Correction for Report May', 300, 'Enter'],
    ['Reusable instructions', 2000, 'Escape'],
    ['Preference', 2000, 'Enter'],
    ['Fresh Figures', 8000, 'Enter'],
    ['Next run Blockers', 8000, 'Enter'],
  ]) {
    const input = field(dialog, name)
    const before = await input.inputValue()
    await input.focus()
    await input.evaluate((el) => el.setSelectionRange(1, el.value.length - 1))
    await paste('x'.repeat(limit - 1))
    await warning.waitFor()
    if (name === 'Fresh Figures') await poll()
    assert.match(await warning.innerText(), /shorten the paste by 1 character/i)
    assert.ok(await button(warning, 'Back to editing').evaluate((el) => el === document.activeElement))
    await page.keyboard.press(key)
    await warning.waitFor({ state: 'hidden' })
    assert.deepEqual(
      await input.evaluate((el) => [
        el === document.activeElement,
        el.value,
        el.selectionStart,
        el.selectionEnd,
      ]),
      [true, before, 1, before.length - 1],
      name,
    )
    assert.deepEqual(writes(), [])
  }

  // The restored selection accepts a replacement that fits exactly.
  const replacement = 'z'.repeat(7998)
  await paste(replacement)
  const accepted = 'P' + replacement + 'w'
  assert.equal(await field(dialog, 'Next run Blockers').inputValue(), accepted)
  await button(dialog, 'Supply fresh inputs').press('Enter')
  await button(dialog, 'Supply fresh inputs').waitFor({ state: 'hidden' })
  await button(dialog, 'Run once').press('Enter')
  await dialog.getByText('Ready to review', { exact: true }).waitFor()
  assert.deepEqual(
    writes().map(({ action }) => action),
    ['supply', 'once'],
  )
  assert.deepEqual(writes()[0].inputs, ['18 requests', accepted])
  assert.deepEqual(writes()[1].plan, {
    instructions: 'Write a weekly report.',
    preference: authored,
    inputs: ['13 requests', 'No blockers'],
    account: '',
  })
  assert.deepEqual(errors, [])
})

test('learning is opt-in and local, and a run once does not approve a weekly schedule', async (t) => {
  const fixtureState = {
    learning: {
      enabled: false,
      observations: [observation, { ...observation, id: other, title: 'Report June' }],
    },
    suggestion,
    jobs: [],
  }
  const app = await fixture(t, fixtureState)
  if (!app) return
  const { dialog, page, writes, poll, errors } = app
  const learning = dialog.getByRole('region', { name: 'Learning', exact: true })
  assert.equal(await checkbox(learning, 'Learn from saved reports').isChecked(), false)
  await checkbox(learning, 'Learn from saved reports').check()
  await learning.getByText('Report May', { exact: true }).click()
  await field(learning, 'Correction for Report May').fill('Put current totals first.')
  await button(learning, 'Save correction').click()
  await button(dialog, 'Use suggested steps').click()
  assert.equal(await checkbox(dialog, 'Include preference').isChecked(), false)
  await checkbox(dialog, 'Include preference').check()
  assert.equal(await field(dialog, 'Preference').inputValue(), authored)
  await field(dialog, 'Preference').fill('Open with this week’s figures.')
  await field(dialog, 'Fresh Figures').fill('This week: 13 requests.')
  await field(dialog, 'Fresh Blockers').fill('Waiting for approval.')
  await dialog.getByRole('combobox', { name: 'Codex account' }).selectOption('work')
  const due = await page.evaluate(() => {
    const time = Math.floor((Date.now() + 120000) / 1000) * 1000
    const date = new Date(time)
    return {
      time,
      local: new Date(time - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace(/:00$/, ''),
    }
  })
  await dialog.getByLabel('Next run', { exact: true }).fill(due.local)
  await poll()
  assert.equal(await field(dialog, 'Fresh Figures').inputValue(), 'This week: 13 requests.')
  assert.equal(await field(dialog, 'Preference').inputValue(), 'Open with this week’s figures.')
  await button(dialog, 'Run once').click()
  await dialog.getByText('Ready to review', { exact: true }).waitFor()
  assert.deepEqual(
    writes().map(({ action }) => action),
    ['learning', 'correct', 'once'],
  )
  const once = writes().at(-1)
  assert.equal(once.space, space)
  assert.equal(once.revision, 1)
  assert.equal(once.dueAt, null)
  assert.deepEqual(once.plan, {
    instructions: suggestion.instructions,
    preference: 'Open with this week’s figures.',
    inputs: ['This week: 13 requests.', 'Waiting for approval.'],
    account: 'work',
  })
  assert.doesNotMatch(JSON.stringify(once), /Report May|Report June|workflow-pattern|Put current totals/)
  assert.equal(await field(dialog, 'Fresh Figures').inputValue(), '')
  await field(dialog, 'Fresh Figures').fill('Next week: 8 requests.')
  await field(dialog, 'Fresh Blockers').fill('No blockers.')
  await button(dialog, 'Approve weekly schedule').click()
  await dialog.getByRole('heading', { name: 'Weekly automation' }).waitFor()
  const weekly = writes().at(-1)
  assert.equal(weekly.action, 'schedule')
  assert.equal(weekly.dueAt, due.time)
  assert.notEqual(weekly.id, once.id)
  assert.deepEqual(weekly.plan.inputs, ['Next week: 8 requests.', 'No blockers.'])
  await button(dialog, 'Pause').click()
  // Deliberately move to Resume instead of double-clicking Pause in place.
  await button(dialog, 'Resume').click({ position: { x: 15, y: 12 } })
  await button(dialog, 'Disable').click()
  await dialog.getByText('Disabled', { exact: true }).waitFor()
  assert.deepEqual(
    writes()
      .slice(-3)
      .map(({ action }) => action),
    ['pause', 'resume', 'disable'],
  )
  assert.deepEqual(errors, [])
})

test('weekly approval keeps only the edited, excluded preference in an unfinished review', async (t) => {
  const app = await fixture(t, {
    learning: {
      enabled: true,
      observations: [observation, { ...observation, id: other, title: 'Report June' }],
    },
    suggestion,
    jobs: [],
  })
  if (!app) return
  const { dialog, launch, requests, writes, errors } = app
  const include = checkbox(dialog, 'Include preference')
  // Looking at a suggestion and opting out leaves no unfinished review.
  await include.check()
  await include.uncheck()
  await button(dialog, 'Close automations').click()
  await dialog.waitFor({ state: 'hidden' })
  await launch()
  const reopen = dialog.getByRole('button', { name: /^Reopen review/ })
  assert.equal(await reopen.count(), 0)

  const privateNote = 'EXCLUDED: keep this note for the next review.'
  await include.check()
  await field(dialog, 'Preference').fill(privateNote)
  await include.uncheck()
  await field(dialog, 'Fresh Figures').fill('Ten requests')
  await field(dialog, 'Fresh Blockers').fill('None')
  const due = dialog.getByLabel('Next run', { exact: true })
  await due.fill('2099-02-09T10:00')
  await button(dialog, 'Approve weekly schedule').click()
  await dialog.getByRole('heading', { name: 'Weekly automation' }).waitFor()
  assert.equal(writes()[0].plan.preference, '')
  assert.deepEqual(writes()[0].plan.inputs, ['Ten requests', 'None'])

  // Simulate a reload before the user can explicitly keep the draft.
  await launch()
  await reopen.click()
  assert.equal(await field(dialog, 'Fresh Figures').inputValue(), '')
  assert.equal(await field(dialog, 'Fresh Blockers').inputValue(), '')
  assert.equal(await due.inputValue(), '')
  assert.equal(await include.isChecked(), false)
  await include.check()
  assert.equal(await field(dialog, 'Preference').inputValue(), privateNote)
  assert.equal(writes().length, 1)
  assert.doesNotMatch(JSON.stringify(requests), /EXCLUDED/)
  assert.deepEqual(errors, [])
})

test('reopens an unfinished review without approving it and keeps the modal open if opening a run fails', async (t) => {
  const job = {
    id: example,
    generation: 1,
    revision: 1,
    dueAt: null,
    status: 'complete',
    plan: { instructions: 'Write a weekly report.', preference: '', inputs: [], account: '' },
    runs: [finished],
  }
  const app = await fixture(t, {
    learning: { enabled: false, observations: [] },
    suggestion: null,
    jobs: [job],
  })
  if (!app) return
  const { page, dialog, writes, launch, errors } = app
  await field(dialog, 'Reusable instructions').fill('Use bullet points.')
  await field(dialog, 'Fresh Figures').fill('Preserve my new figures.')
  await launch()
  assert.equal(await field(dialog, 'Fresh Figures').inputValue(), '')
  await dialog.getByRole('button', { name: /^Reopen review/ }).click()
  assert.equal(await field(dialog, 'Reusable instructions').inputValue(), 'Use bullet points.')
  assert.equal(await field(dialog, 'Fresh Figures').inputValue(), 'Preserve my new figures.')
  assert.deepEqual(writes(), [])
  await dialog.getByText('Ready to review', { exact: true }).click()
  await page.evaluate(() => {
    window.failDraft = true
  })
  await button(dialog, 'Open as draft').click()
  await button(dialog, 'Keep edits and open draft').click()
  await dialog.getByRole('alert').getByText('Could not keep both drafts on this device.').waitFor()
  assert.equal(await field(dialog, 'Fresh Figures').inputValue(), 'Preserve my new figures.')
  await page.evaluate(() => {
    window.failDraft = false
  })
  await button(dialog, 'Open as draft').click()
  await button(dialog, 'Keep edits and open draft').click()
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(await page.evaluate(() => window.openedDraft), {
    job: example,
    run: finished.id,
    output: finished.output,
  })
  assert.deepEqual(writes(), [])
  assert.deepEqual(errors, [])
})

test('supplies fresh inputs to failed jobs before an explicit retry', async (t) => {
  const job = {
    id: example,
    generation: 1,
    revision: 1,
    dueAt: 1800000000000,
    status: 'failed',
    plan: { instructions: 'Write a weekly report.', preference: '', inputs: [], account: '' },
    runs: [{ ...finished, status: 'failed', title: '', output: '', error: 'Codex disconnected.' }],
  }
  const app = await fixture(t, {
    learning: { enabled: true, observations: [observation] },
    suggestion,
    jobs: [job],
  })
  if (!app) return
  const { dialog, writes, errors } = app
  assert.equal(await button(dialog, 'Retry').isEnabled(), false)
  await dialog
    .getByRole('status')
    .getByText(/Run failed. Codex disconnected/)
    .waitFor()
  await field(dialog, 'Next run Figures').fill('New total: 23.')
  await field(dialog, 'Next run Blockers').fill('One open decision.')
  await button(dialog, 'Supply fresh inputs').click()
  await dialog.getByText('Fresh inputs supplied. Select Retry to run again.').waitFor()
  assert.equal(await field(dialog, 'Next run Figures').count(), 0)
  assert.equal(await button(dialog, 'Supply fresh inputs').count(), 0)
  const approved = dialog.getByRole('region', { name: 'Approved retry inputs' })
  await approved.getByText('New total: 23.').waitFor()
  await approved.getByText('One open decision.').waitFor()
  assert.deepEqual(writes(), [
    { space, action: 'supply', id: example, generation: 1, inputs: ['New total: 23.', 'One open decision.'] },
  ])
  await button(dialog, 'Retry').click()
  await button(dialog, 'Cancel run').waitFor()
  assert.deepEqual(writes().at(-1), { space, action: 'retry', id: example, generation: 2 })
  await button(dialog, 'Dismiss suggestion').click()
  await dialog.getByRole('region', { name: 'Suggested routine' }).waitFor({ state: 'hidden' })
  await button(dialog, 'Forget all reports').click()
  await button(dialog, 'Confirm forget all').click()
  await dialog.getByText('No saved examples yet.').waitFor()
  assert.deepEqual(writes().slice(-2), [
    { space, action: 'dismiss', id: suggestion.id },
    { space, action: 'forget', id: '*' },
  ])
  assert.deepEqual(errors, [])
})

test('polling and recovery keep prior inputs pinned when another window changes a job', async (t) => {
  const job = {
    id: example,
    generation: 4,
    revision: 1,
    dueAt: 1800000000000,
    status: 'needs-input',
    plan: { instructions: 'Write a weekly report.', preference: '', inputs: [], account: '' },
    runs: [],
  }
  const app = await fixture(t, {
    learning: { enabled: false, observations: [] },
    suggestion: null,
    jobs: [job],
  })
  if (!app) return
  const { dialog, state, launch, writes, errors } = app
  await field(dialog, 'Next run Figures').fill('Figures for generation four.')
  await field(dialog, 'Next run Blockers').fill('A blocker for generation four.')
  state.jobs[0].generation = 5
  await dialog.getByText(/automation changed after these inputs/).waitFor()
  assert.equal(await button(dialog, 'Supply fresh inputs').count(), 0)
  assert.deepEqual(writes(), [])

  await launch()
  await dialog.getByRole('button', { name: /^Reopen review/ }).click()
  await dialog.getByText('Review previous inputs', { exact: true }).click()
  await dialog.getByText('Figures for generation four.', { exact: true }).waitFor()
  assert.equal(await button(dialog, 'Supply fresh inputs').count(), 0)
  await button(dialog, 'Discard previous inputs').click()
  assert.equal(await field(dialog, 'Next run Figures').inputValue(), '')
  await field(dialog, 'Next run Figures').fill('Figures for generation five.')
  await field(dialog, 'Next run Blockers').fill('A blocker for generation five.')
  await button(dialog, 'Supply fresh inputs').click()
  await dialog.getByText('Scheduled', { exact: true }).waitFor()
  assert.deepEqual(writes(), [
    {
      space,
      action: 'supply',
      id: example,
      generation: 5,
      inputs: ['Figures for generation five.', 'A blocker for generation five.'],
    },
  ])
  assert.deepEqual(errors, [])
})

test('keeps a detached correction recoverable when the saved example changes and then disappears', async (t) => {
  const app = await fixture(t, {
    learning: { enabled: true, observations: [observation] },
    suggestion: null,
    jobs: [],
  })
  if (!app) return
  const { dialog, state, launch, writes, errors } = app
  await dialog.getByText('Report May', { exact: true }).click()
  await field(dialog, 'Correction for Report May').fill('My unsubmitted correction.')
  state.learning.observations[0].correction = 'Correction from the other window.'
  await dialog.getByText(/saved correction changed/).waitFor()
  assert.equal(await button(dialog, 'Save correction').isEnabled(), false)
  state.learning.observations = []
  await dialog.getByText('My unsubmitted correction.', { exact: true }).waitFor()
  await launch()
  await dialog.getByRole('button', { name: /^Reopen review/ }).click()
  await dialog.getByText('My unsubmitted correction.', { exact: true }).waitFor()
  await button(dialog, 'Discard correction draft').click()
  await dialog.getByText('My unsubmitted correction.', { exact: true }).waitFor({ state: 'hidden' })
  assert.deepEqual(writes(), [])
  assert.deepEqual(errors, [])
})

test('keeps an older revision review available to copy or discard without restoring it into the new plan', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, dialog, launch, writes } = app
  await field(dialog, 'Fresh Figures').fill('Figures entered for the older routine.')
  await page.evaluate(() => sessionStorage.setItem('fixture-revision', '2'))
  await launch()
  await dialog.getByText(/^Review version 1 edits/).click()
  await dialog.getByText(/Figures entered for the older routine/).waitFor()
  assert.equal(await field(dialog, 'Fresh Figures').inputValue(), '')
  assert.equal(await button(dialog, 'Run once').isEnabled(), false)
  await button(dialog, 'Discard previous review').click()
  await dialog.getByText(/^Review version 1 edits/).waitFor({ state: 'hidden' })
  assert.deepEqual(writes(), [])
})

test('keeps the selected workspace account visible when its profile is missing', async (t) => {
  const app = await fixture(t, undefined, 'previous-work-account')
  if (!app) return
  const { dialog, writes } = app
  assert.equal(
    await dialog.getByRole('combobox', { name: 'Codex account' }).inputValue(),
    'previous-work-account',
  )
  await field(dialog, 'Fresh Figures').fill('New figures.')
  await field(dialog, 'Fresh Blockers').fill('No blockers.')
  assert.equal(await button(dialog, 'Run once').isEnabled(), false)
  await dialog.getByRole('combobox', { name: 'Codex account' }).selectOption('work')
  await button(dialog, 'Run once').click()
  await dialog.getByText('Ready to review', { exact: true }).waitFor()
  assert.equal(writes()[0].plan.account, 'work')
})

test('keyboard reviewers can read long instructions and retry inputs before taking action', async (t) => {
  const instructions = Array.from(
    { length: 21 },
    (_, i) => 'Region ' + (i + 1) + ': check staffing and unresolved issues before publishing attendance.',
  ).join('\n')
  const notes = Array.from(
    { length: 60 },
    (_, i) =>
      'Site ' + (i + 1) + ': confirmed 11 visits. Replacement badges are due at reception on Thursday.',
  ).join('\n')
  const job = {
    id: example,
    generation: 2,
    revision: 1,
    status: 'failed',
    dueAt: Date.now() + 86400000,
    plan: { instructions, preference: '', inputs: [notes, 'Await confirmation.'], account: '' },
    runs: Array.from({ length: 20 }, (_, i) => ({ ...finished, id: 'report-' + i, output: notes })),
  }
  const app = await fixture(t, {
    learning: { enabled: true, observations: [observation, { ...observation, id: other }] },
    suggestion: { ...suggestion, instructions },
    jobs: [job],
  })
  if (!app) return
  const { dialog, page, writes, errors } = app
  await page.setViewportSize({ width: 840, height: 560 })
  async function read(control, key) {
    await page.keyboard.press(key)
    // WebKit skips these scroll areas without an explicit tab stop, even
    // when Chromium automatically includes overflowing text in tab order.
    assert.ok(await control.evaluate((el) => el.tabIndex === 0 && el === document.activeElement))
    const top = await dialog.locator('.automation-body').evaluate((el) => el.scrollTop)
    await page.keyboard.press('End')
    await page.waitForFunction(
      (el) => el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 1,
      await control.elementHandle(),
    )
    assert.equal(await dialog.locator('.automation-body').evaluate((el) => el.scrollTop), top)
  }
  await button(dialog, 'Use suggested steps').focus()
  await read(dialog.locator('.automation-suggestion pre'), 'Shift+Tab')
  const article = dialog.getByRole('article')
  await article.getByText('Approved instructions', { exact: true }).press('Enter')
  await read(article.locator('details > pre').first(), 'Tab')
  await read(article.locator('.automation-approved dl'), 'Tab')
  assert.deepEqual(writes(), [])
  assert.deepEqual(errors, [])
})

test('long example history keeps the plan, restart warning and latest failure within keyboard reach', async (t) => {
  const observations = Array.from({ length: 26 }, (_, index) => ({
    ...observation,
    id: example.slice(0, -3) + String(index).padStart(3, '0'),
    title: 'Release update for engineering and customer support · ' + index,
  }))
  const job = {
    id: example,
    generation: 1,
    revision: 1,
    status: 'failed',
    dueAt: null,
    plan: { instructions: 'Report.', preference: '', inputs: [], account: '' },
    runs: [{ ...finished, status: 'failed', title: '', output: '', error: 'Codex disconnected.' }],
  }
  const app = await fixture(t, { learning: { enabled: true, observations }, jobs: [job], suggestion: null })
  if (!app) return
  const { dialog, page, writes, launch } = app
  await page.setViewportSize({ width: 960, height: 600 })
  const status = dialog.getByRole('status')
  await status.getByText(/Run failed. Codex disconnected/).waitFor()
  await page.keyboard.press('Tab')
  const focus = (locator) => locator.evaluate((el) => el === document.activeElement)
  assert(await focus(button(dialog, 'Go to plan')))
  await page.keyboard.press('Enter')
  assert(await focus(field(dialog, 'Reusable instructions')))
  const approve = button(dialog, 'Approve weekly schedule')
  const warning = await approve.evaluate(
    (el) => document.getElementById(el.getAttribute('aria-describedby')).innerText,
  )
  assert.match(warning, /Keep Relay running/)
  assert.match(warning, /Restarting clears pending inputs/)
  assert.match(warning, /Schedules and results are kept/)
  await button(dialog, 'View run').click()
  assert(await focus(dialog.getByRole('article')))
  assert(
    await status.evaluate(
      (el) =>
        el.getBoundingClientRect().bottom <
        document.querySelector('.automation-body').getBoundingClientRect().top,
    ),
  )
  await button(dialog, 'Show all 26 examples').click()
  const last = observations.at(-1)
  await dialog.getByText(last.title, { exact: true }).click()
  await field(dialog, 'Correction for ' + last.title).fill('Keep this revision visible.')
  await launch()
  await dialog.getByRole('button', { name: /^Reopen review/ }).click()
  const restored = field(dialog, 'Correction for ' + last.title)
  await restored.waitFor()
  assert.equal(await restored.inputValue(), 'Keep this revision visible.')
  assert.deepEqual(writes(), [])
})

test('keyboard suggestions lead to the visible plan and canceling close returns to the edited field', async (t) => {
  const app = await fixture(t, {
    learning: {
      enabled: true,
      observations: [observation, { ...observation, id: other, title: 'Report June' }],
    },
    suggestion: { ...suggestion, instructions: 'Summarize progress and next steps. '.repeat(8).trim() },
    jobs: [],
  })
  if (!app) return
  const { page, dialog, state, writes, errors } = app
  await page.setViewportSize({ width: 840, height: 560 })
  const editor = field(dialog, 'Reusable instructions')
  const use = button(dialog, 'Use suggested steps')
  const focused = (control) => control.evaluate((el) => el === document.activeElement)
  async function tabTo(control, reverse = false) {
    for (let i = 0; i < 16 && !(await focused(control)); i++)
      await page.keyboard.press(reverse ? 'Shift+Tab' : 'Tab')
    assert.ok(await focused(control), 'Expected to reach ' + control)
  }
  async function visibleFocus(control) {
    assert.ok(
      await control.evaluate((el) => {
        const box = el.getBoundingClientRect()
        const body = el.closest('.automation-body').getBoundingClientRect()
        return el === document.activeElement && box.top >= body.top && box.bottom <= body.bottom
      }),
      'Expected visible focus on ' + control,
    )
  }

  await tabTo(use)
  await page.keyboard.press('Enter')
  await visibleFocus(editor)
  const steps = state.suggestion.instructions
  assert.equal(await editor.inputValue(), steps)
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('My own steps.')
  await tabTo(use, true)
  await page.keyboard.press('Enter')
  await visibleFocus(button(dialog, 'Keep my edits'))
  await page.keyboard.press('Enter')
  await visibleFocus(editor)
  assert.equal(await editor.inputValue(), 'My own steps.')
  await tabTo(use, true)
  await page.keyboard.press('Enter')
  await page.keyboard.press('Tab')
  await visibleFocus(button(dialog, 'Replace instructions'))
  await page.keyboard.press('Enter')
  await visibleFocus(editor)
  assert.equal(await editor.inputValue(), steps)

  const fresh = field(dialog, 'Fresh Blockers')
  await tabTo(fresh)
  await visibleFocus(fresh)
  await page.keyboard.type('Review supplier timeline')
  await page.keyboard.press('ArrowLeft')
  for (const cancel of ['Enter', 'Escape', 'Escape']) {
    await page.keyboard.press('Escape')
    assert.ok(await focused(button(dialog, 'Keep editing')))
    await page.keyboard.press(cancel)
    await visibleFocus(fresh)
    assert.equal(await fresh.evaluate((el) => el.selectionStart), 'Review supplier timelin'.length)
  }
  assert.deepEqual(writes(), [])
  const dismiss = button(dialog, 'Dismiss suggestion')
  await tabTo(dismiss, true)
  await page.keyboard.press('Enter')
  await dismiss.waitFor({ state: 'hidden' })
  await visibleFocus(editor)
  assert.equal(await editor.inputValue(), steps)
  assert.equal(await fresh.inputValue(), 'Review supplier timeline')
  assert.deepEqual(
    writes().map(({ action }) => action),
    ['dismiss'],
  )
  assert.deepEqual(errors, [])
})

test('suggestions require confirmation before replacing an edited or recovered plan', async (t) => {
  const app = await fixture(t, {
    learning: { enabled: true, observations: [observation] },
    suggestion,
    jobs: [],
  })
  if (!app) return
  const { dialog, launch, writes } = app
  const editor = field(dialog, 'Reusable instructions')
  await editor.fill('Preserve my wording.')
  await button(dialog, 'Use suggested steps').click()
  await button(dialog, 'Keep my edits').click()
  assert.equal(await editor.inputValue(), 'Preserve my wording.')
  await button(dialog, 'Use suggested steps').click()
  await launch()
  await dialog.getByRole('button', { name: /^Reopen review/ }).click()
  assert.equal(await editor.inputValue(), 'Preserve my wording.')
  await button(dialog, 'Use suggested steps').click()
  await button(dialog, 'Replace instructions').click()
  assert.equal(await editor.inputValue(), suggestion.instructions)
  assert.deepEqual(writes(), [])
})

test('offline single-account hosts keep the review intact and require a connected default before approval', async (t) => {
  const connection = { online: false, signedIn: false }
  const app = await fixture(t, undefined, undefined, connection)
  if (!app) return
  const { dialog, writes, launch } = app
  await dialog.getByText(/Choose a connected Codex account. Offline/).waitFor()
  await field(dialog, 'Fresh Figures').fill('Eight requests.')
  await field(dialog, 'Fresh Blockers').fill('None.')
  await dialog.getByLabel('Next run', { exact: true }).fill('2099-01-02T09:30')
  for (const name of ['Run once', 'Approve weekly schedule']) assert(await button(dialog, name).isDisabled())
  await launch()
  await dialog.getByRole('button', { name: /^Reopen review/ }).click()
  assert.equal(await field(dialog, 'Fresh Figures').inputValue(), 'Eight requests.')
  connection.online = true
  await button(dialog, 'Recheck connection').click()
  await dialog.getByText(/Choose a connected Codex account. Signed out/).waitFor()
  assert(await button(dialog, 'Run once').isDisabled())
  connection.signedIn = true
  await button(dialog, 'Recheck connection').click()
  await button(dialog, 'Run once').and(dialog.locator(':enabled')).waitFor()
  assert.equal(await dialog.getByText(/Choose a connected Codex account/).count(), 0)
  assert(await button(dialog, 'Approve weekly schedule').isEnabled())
  assert.deepEqual(writes(), [])
})

test('live default connection changes block approvals and retry without fetching state or losing notes', async (t) => {
  const job = {
    id: example,
    generation: 2,
    revision: 1,
    dueAt: null,
    status: 'failed',
    plan: { instructions: 'Report.', preference: '', inputs: ['Approved', 'None'], account: '' },
    runs: [],
  }
  const app = await fixture(t, {
    learning: { enabled: false, observations: [] },
    suggestion: null,
    jobs: [job],
  })
  if (!app) return
  const { dialog, page, poll, writes, errors } = app
  const reads = []
  page.on('request', (req) => {
    if (req.url() === origin + '/api/state') reads.push(req.url())
  })
  const update = (connection) =>
    page.evaluate((connection) => window.updateConnection({ connection }), connection)
  const online = { online: true, signedIn: true }
  await update(online)
  const figures = field(dialog, 'Fresh Figures')
  await figures.fill('Keep this private note.')
  await field(dialog, 'Fresh Blockers').fill('None')
  await dialog.getByLabel('Next run', { exact: true }).fill('2099-01-02T09:30')
  const actions = ['Run once', 'Approve weekly schedule', 'Retry']
  for (const name of actions) assert.ok(await button(dialog, name).isEnabled())
  for (const [connection, reason] of [
    [{ online: false, signedIn: false }, 'Offline'],
    [{ online: true, signedIn: false }, 'Signed out'],
    [{ ...online, accountChanged: true }, 'Sign-in changed'],
  ]) {
    await update(connection)
    await dialog.getByText('Choose a connected Codex account. ' + reason + '.').waitFor()
    for (const name of actions) assert.ok(await button(dialog, name).isDisabled())
  }
  await poll()
  assert.equal(await figures.inputValue(), 'Keep this private note.')
  await update(online)
  await dialog.getByText(/Choose a connected Codex account/).waitFor({ state: 'hidden' })
  for (const name of actions) assert.ok(await button(dialog, name).isEnabled())
  assert.equal(await figures.inputValue(), 'Keep this private note.')
  assert.deepEqual(writes(), [])
  assert.deepEqual(reads, [])
  assert.deepEqual(errors, [])
})

test('reconnecting respects the selected profile, a changed login and a disconnected host', async (t) => {
  const app = await fixture(t, undefined, 'work')
  if (!app) return
  const { dialog, page, writes, errors } = app
  const change = (work, disconnected = false) =>
    page.evaluate(
      ({ work, disconnected }) => {
        const online = { online: true, signedIn: true, provider: 'codex' }
        window.updateConnection({
          accounts: [
            { ...online, name: 'Default', id: 'default' },
            { ...online, name: 'Work', id: 'work', ...work },
          ],
          connection: {
            ...online,
            disconnected,
            reconnect: async () => {
              window.checks = (window.checks ?? 0) + 1
            },
          },
        })
      },
      { work, disconnected },
    )
  await change({ online: false })
  const picker = dialog.getByRole('combobox', { name: 'Codex account' })
  const reconnect = button(dialog, 'Reconnect Codex')
  const run = button(dialog, 'Run once')
  const figures = field(dialog, 'Fresh Figures')
  await figures.fill('Ridge workshop · 85 chairs')
  await field(dialog, 'Fresh Blockers').fill('Verify supplier')
  await reconnect.press('Enter')
  await dialog.getByText(/Couldn’t reconnect/).waitFor()
  assert.ok(await run.isDisabled())
  await change({ accountChanged: true })
  await dialog
    .getByText(/Sign-in changed/)
    .first()
    .waitFor()
  assert.equal(await reconnect.count(), 0)
  assert.equal(await picker.inputValue(), 'work')
  assert.ok(await run.isDisabled())
  await change({}, true)
  await dialog.getByText(/Reconnecting to Relay. Your notes/).waitFor()
  assert.ok(await run.isDisabled())
  assert.equal(await reconnect.count(), 0)
  await change({})
  await run.and(page.locator(':enabled')).waitFor()
  assert.equal(await figures.inputValue(), 'Ridge workshop · 85 chairs')
  assert.equal(await picker.inputValue(), 'work')
  assert.equal(await page.evaluate(() => window.checks), 1)
  assert.deepEqual(writes(), [])
  assert.deepEqual(errors, [])
})

test('duplicate Codex labels remain distinguishable in the picker and the approved job after switching', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { dialog, page, state, writes, errors } = app
  const profiles = [
    ['default', 'Default'],
    ['team', 'Default Codex'],
    ['studio', 'Studio'],
    ['client', 'Studio'],
  ].map(([id, name]) => ({ id, name, provider: 'codex', online: true, signedIn: true }))
  const update = (accounts) => page.evaluate((accounts) => window.updateConnection({ accounts }), accounts)
  await update(profiles)
  const picker = dialog.getByRole('combobox', { name: 'Codex account' })
  await picker.locator('option[value=client]').waitFor({ state: 'attached' })
  const labels = await picker.locator('option').allTextContents()
  assert.equal(new Set(labels).size, 4)
  assert.match(labels[1], /Default Codex/)
  await picker.selectOption('team')
  await field(dialog, 'Fresh Figures').fill('Ten requests')
  await field(dialog, 'Fresh Blockers').fill('None')
  await dialog.getByLabel('Next run', { exact: true }).fill('2099-01-02T09:30')
  await button(dialog, 'Approve weekly schedule').click()
  const card = dialog.getByRole('article')
  await card.getByText(labels[1], { exact: true }).waitFor()
  await picker.selectOption('client')
  await update([...profiles].reverse())
  await picker.locator('option:nth-child(2)[value=client]').waitFor({ state: 'attached' })
  assert.equal(await picker.locator('option:checked').textContent(), labels[3])
  assert.equal(writes()[0].plan.account, 'team')
  assert.equal(state.jobs[0].plan.account, 'team')
  assert.ok(await card.getByText(labels[1], { exact: true }).isVisible())
  assert.deepEqual(errors, [])
})

test('a supplied plan in another window never enables retry over a conflicting draft', async (t) => {
  const job = {
    id: example,
    generation: 2,
    revision: 1,
    dueAt: null,
    status: 'failed',
    plan: { instructions: 'Report.', preference: '', inputs: [], account: '' },
    runs: [],
  }
  const app = await fixture(t, {
    learning: { enabled: true, observations: [] },
    jobs: [job],
    suggestion: null,
  })
  if (!app) return
  const { dialog, state, writes } = app
  await field(dialog, 'Next run Figures').fill('Project Blue')
  state.jobs[0].plan.inputs = ['Project Orange', 'Nothing pending']
  state.jobs[0].generation++
  await dialog.getByText('Project Orange', { exact: true }).waitFor()
  assert(await button(dialog, 'Retry').isDisabled())
  await dialog.getByText('Review previous inputs').click()
  await dialog.getByText('Project Blue', { exact: true }).waitFor()
  assert.equal(await button(dialog, 'Supply fresh inputs').count(), 0)
  await button(dialog, 'Discard previous inputs').click()
  assert(await button(dialog, 'Retry').isEnabled())
  assert.deepEqual(writes(), [])
})

test('reopening before an approval receipt arrives reconciles the original request without a replay', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, dialog, state, launch } = app
  const figures = field(dialog, 'Fresh Figures')
  await figures.fill('Original inputs.')
  await field(dialog, 'Fresh Blockers').fill('No blockers.')
  const attempts = []
  await page.route('**/api/desks/automations', (route) => {
    const action = route.request().postDataJSON()
    if (action.action !== 'once') return route.fallback()
    attempts.push(action)
    return route.fulfill({ status: 503, json: { error: 'Receipt delayed.' } })
  })
  await button(dialog, 'Run once').click()
  await dialog.getByText('Receipt delayed.').waitFor()
  await launch()
  await dialog.getByRole('button', { name: /^Reopen review/ }).click()
  assert.equal(await figures.inputValue(), 'Original inputs.')
  const submitted = attempts[0]
  state.jobs.push({
    id: submitted.id,
    reviewId: submitted.reviewId,
    generation: 3,
    revision: 1,
    plan: { ...submitted.plan, inputs: [] },
    dueAt: null,
    status: 'complete',
    runs: [finished],
  })
  await dialog.getByText('Draft ready to review.').waitFor()
  assert.equal(await figures.inputValue(), '')
  assert.equal(await button(dialog, 'Start a separate review').count(), 0)
  assert.equal(attempts.length, 1)
})

test('a stalled approval unlocks the dialog and a later receipt never replays it or clears newer edits', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, dialog, state } = app
  await field(dialog, 'Fresh Figures').fill('Current report.')
  await field(dialog, 'Fresh Blockers').fill('No blockers.')
  await page.clock.install()
  const attempts = []
  await page.route('**/api/desks/automations', (route) => {
    const action = route.request().postDataJSON()
    if (action.action !== 'once') return route.fallback()
    attempts.push(action)
  })
  const sent = page.waitForRequest(
    (req) => req.url().endsWith('/automations') && req.postDataJSON().action === 'once',
  )
  const run = button(dialog, 'Run once')
  await run.focus()
  await page.keyboard.down('Enter')
  await sent
  await dialog.getByText('Saving your change…').waitFor()
  await page.clock.fastForward(16000)
  await dialog.getByText(/Change unconfirmed/).waitFor()
  assert.ok(await run.evaluate((el) => el === document.activeElement))
  await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  assert.ok(await run.isEnabled(), 'Key repeat must not resubmit an approval')
  assert(await button(dialog, 'Close automations').isEnabled())
  assert.equal(await field(dialog, 'Fresh Figures').inputValue(), 'Current report.')
  await field(dialog, 'Fresh Figures').fill('Next report.')
  state.jobs.push({
    id: attempts[0].id,
    reviewId: attempts[0].reviewId,
    generation: 3,
    revision: 1,
    plan: { ...attempts[0].plan, inputs: [] },
    dueAt: null,
    status: 'complete',
    runs: [finished],
  })
  await page.clock.fastForward(3000)
  await dialog.getByText('Draft ready to review.').waitFor()
  assert.equal(await field(dialog, 'Fresh Figures').inputValue(), 'Next report.')
  assert.ok(await button(dialog, 'Run once').isDisabled())
  await button(dialog, 'Start a separate review').click()
  assert.ok(await button(dialog, 'Run once').isEnabled())
  assert.equal(attempts.length, 1)
})
