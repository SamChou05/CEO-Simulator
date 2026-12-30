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
        return <>
          <button onClick={() => show(true)}>Open automations</button>
          {open && <Automations space="custom-01800000-0000-4000-8000-000000000001" version={version} accounts={accounts}
            close={() => show(false)} useDraft={(job, run) => {
              if (window.failDraft) throw Error('Could not keep both drafts on this device.')
              window.openedDraft = { job: job.id, run: run.id, output: run.output }
              show(false)
            }} />}
        </>
      }
      createRoot(document.getElementById('root')).render(<Harness />)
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
    return { time, local: new Date(time - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19) }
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
  await button(dialog, 'Resume').click()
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
  await field(dialog, 'Next run Figures').fill('New total: 23.')
  await field(dialog, 'Next run Blockers').fill('One open decision.')
  await button(dialog, 'Supply fresh inputs').click()
  await dialog.getByText('Fresh inputs supplied. Select Retry to run again.').waitFor()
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
