import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const github = { repo: 'example/calendar', kind: 'pr', number: 42 }
const first = {
  id: 'calendar',
  assignmentVersion: 'v1',
  at: 100,
  status: 'queued',
  worker: 'Ari',
  title: 'Update dates',
  context: 'Check every format',
  files: 'old.ts',
  expected: 'Report changes',
  review: false,
  requireCheck: false,
  deps: [],
  codeDeps: [],
  decisionRefs: [],
  github,
}
const second = {
  ...first,
  assignmentVersion: 'v2',
  status: 'waiting',
  worker: 'Bea',
  title: 'Fix date parsing',
  context: 'Limit to ISO dates',
  files: 'new.ts',
  expected: 'Add a regression test',
  review: true,
  requireCheck: true,
  checkGeneration: 'generation-2',
  deps: ['api'],
  codeDeps: ['api'],
  decisionRefs: [{ id: 'timezone', revision: 1 }],
}
function project(task, otherTitle = 'Publish date API') {
  const workers = ['Ari', 'Bea'].map((name, skin) => ({ id: name, name, skin, role: 'Engineer', chat: [] }))
  const timezone = { id: 'timezone', decision: true, revision: 1, text: 'Use UTC', at: 50 }
  const revised = { ...timezone, revision: 2, text: 'Use UTC for storage', history: [timezone] }
  return {
    id: 'calendar-project',
    name: 'Calendar',
    cwd: '/fixture',
    branch: 'main',
    workers,
    messages: [],
    events: [],
    issues: [],
    notes: [task.decisionRefs[0]?.revision === 2 ? revised : timezone],
    tasks: [task, { id: 'api', worker: 'Ari', title: otherTitle, status: 'completed', at: 20, deps: [] }],
  }
}

// Two persistent React roots receive the same immutable snapshots. Keep all
// commands inside the fixture and inspect the payload that would reach Relay.
async function tab(context, script) {
  const page = await context.newPage()
  page.setDefaultTimeout(5000)
  await page.setContent('<main></main>')
  await page.addScriptTag({ content: script })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const input = (name) => page.locator('[name="' + name + '"]')
  const assignee = page.getByLabel('Assign to')
  const pin = page.getByRole('checkbox', { name: /Use UTC/ })
  const show = (task, otherTitle) => page.evaluate((p) => window.show(p), project(task, otherTitle))
  const save = button('Save changes')
  const calls = () => page.evaluate(() => window.calls)
  async function submit(base, expected) {
    await save.click()
    await save.waitFor({ state: 'hidden' })
    const { type, data } = (await calls()).at(-1)
    assert.equal(type, 'editTask')
    assert.equal(data.expectedAssignmentVersion, base.assignmentVersion)
    assert.equal(data.expectedCheckGeneration, base.checkGeneration ?? null)
    assert.deepEqual(data.expectedDecisionRefs, base.decisionRefs)
    for (const key of [
      'id',
      'worker',
      'title',
      'context',
      'files',
      'expected',
      'review',
      'requireCheck',
      'deps',
      'codeDeps',
      'decisionRefs',
    ])
      assert.deepEqual(data[key], expected[key], key)
    if (base.github) assert.deepEqual(data.github, expected.github)
  }
  return { page, button, input, assignee, pin, show, save, calls, submit }
}

test('task edits seed current values and preserve conflicted drafts until explicit reload', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for the assignment editor test')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import {createRoot} from 'react-dom/client'
        import {flushSync} from 'react-dom'
        import {Details} from './src/Details'
        const root=createRoot(document.querySelector('main'))
        const panel={kind:'task',id:'calendar'}
        window.calls=[]
        const act=async(type,data)=>window.calls.push({type,data})
        const close=()=>root.render(null)
        window.show=p=>flushSync(()=>root.render(<Details p={p} panel={panel} act={act} close={close}/>))
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const script = outputFiles.find((f) => f.path.endsWith('.js')).text
  const context = await browser.newContext({ offline: true })
  const errors = []
  context.on('weberror', (error) => errors.push(error.error().message))
  const [a, b] = await Promise.all([tab(context, script), tab(context, script)])
  await Promise.all([a.show(first), b.show(first)])
  await a.button('Edit').click()
  await a.assignee.selectOption(second.worker)
  for (const key of ['title', 'context', 'files', 'expected']) await a.input(key).fill(second[key])
  await a.input('review').check()
  await a.input('requireCheck').check()
  await a.page.getByText('Require decisions', { exact: true }).click()
  await a.pin.check()
  await a.page.getByText('Start after…', { exact: true }).click()
  await a.input('deps').check()
  await a.page.getByLabel('Code present').check()
  await a.submit(first, second)

  // B had the original details open but did not enter Edit until the update.
  await b.show(second)
  await b.page.getByText(second.title, { exact: true }).waitFor()
  await b.button('Edit').click()
  assert.equal(await b.assignee.inputValue(), second.worker)
  for (const key of ['title', 'context', 'files', 'expected'])
    assert.equal(await b.input(key).inputValue(), second[key])
  for (const key of ['review', 'requireCheck', 'deps']) assert.ok(await b.input(key).isChecked(), key)
  assert.ok(await b.page.getByLabel('Code present').isChecked())
  assert.ok(await b.pin.isChecked())
  await b.page.getByRole('checkbox', { name: /Link to example\/calendar/ }).uncheck()
  const third = { ...second, assignmentVersion: 'v3', github: null, checkGeneration: 'generation-3' }
  await b.submit(second, third)

  await Promise.all([a.show(third), b.show(third)])
  await a.button('Edit').click()
  await b.button('Edit').click()
  const draft = 'Retain my unsaved notes'
  await b.input('context').fill(draft)
  await b.input('review').uncheck()
  await b.show(third, 'A different task changed')
  const warning = b.page.getByRole('alert').filter({ hasText: /assignment changed/i })
  assert.equal(await warning.count(), 0)
  assert.equal(await b.input('context').inputValue(), draft)
  assert.ok(await b.save.isEnabled())
  const latest = {
    ...third,
    worker: 'Ari',
    context: 'New agreed scope',
    assignmentVersion: 'v4',
    checkGeneration: 'generation-4',
  }
  await a.assignee.selectOption(latest.worker)
  await a.input('context').fill(latest.context)
  await a.submit(third, latest)
  await b.show(latest)
  const reload = b.button('Reload assignment')
  await warning.waitFor()
  await reload.waitFor()
  assert.equal(await b.assignee.inputValue(), third.worker)
  assert.equal(await b.input('context').inputValue(), draft)
  assert.equal(await b.input('review').isChecked(), false)
  assert.ok(await b.save.isDisabled())
  // Also exercise the submit handler directly, bypassing the disabled button.
  await b.input('expected').evaluate((field) => field.form.requestSubmit())
  assert.equal((await b.calls()).length, 1)

  // A newer decision was accepted remotely while B read the warning. Reload
  // must refresh both the displayed pin and the revision restored on reselect.
  const accepted = { ...latest, assignmentVersion: 'v5', decisionRefs: [{ id: 'timezone', revision: 2 }] }
  await b.show(accepted)
  assert.equal(await b.input('context').inputValue(), draft)
  await reload.click()
  await warning.waitFor({ state: 'hidden' })
  assert.equal(await b.assignee.inputValue(), latest.worker)
  assert.equal(await b.input('context').inputValue(), latest.context)
  assert.ok(await b.input('review').isChecked())
  await b.pin.uncheck()
  await b.pin.check()
  const verified = {
    ...accepted,
    files: 'verified.ts',
    assignmentVersion: 'v6',
    checkGeneration: 'generation-6',
  }
  await b.input('files').fill(verified.files)
  await b.submit(accepted, verified)

  // Runtime transitions need their own guard. They do not change the version.
  await b.show(verified)
  await b.button('Edit').click()
  await b.input('title').fill('Never submit an active assignment')
  const running = { ...verified, status: 'working' }
  await b.show(running)
  await b.page
    .getByRole('status')
    .filter({ hasText: /no longer available to edit/i })
    .waitFor()
  assert.equal(await b.input('title').inputValue(), 'Never submit an active assignment')
  assert.ok(await b.save.isDisabled())
  await b.input('expected').evaluate((field) => field.form.requestSubmit())
  assert.equal((await b.calls()).length, 2)
  await a.show(running)
  assert.equal(await a.button('Edit').count(), 0)
  assert.deepEqual(errors, [])
})
