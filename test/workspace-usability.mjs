// Run with node --test test/workspace-usability.mjs. Build and serve production
// assets in a disposable directory, with a separate SQLite database per test.
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { chromium } from 'playwright'

const root = fileURLToPath(new URL('..', import.meta.url))
let installation, relayServer, browser
before(async () => {
  installation = mkdtempSync(join(tmpdir(), 'relay-usability-build-'))
  symlinkSync(join(root, 'node_modules'), join(installation, 'node_modules'), 'dir')
  cpSync(join(root, 'server'), join(installation, 'server'), { recursive: true })
  const helpers = join(installation, 'test', 'helpers')
  mkdirSync(helpers, { recursive: true })
  const launcher = join(helpers, 'relay-server.mjs')
  cpSync(join(root, 'test', 'helpers', 'relay-server.mjs'), launcher)
  const launch = await import(pathToFileURL(launcher).href)
  relayServer = launch.relayServer
  await promisify(execFile)(
    process.execPath,
    [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', join(installation, 'dist')],
    { cwd: root, timeout: 60000 },
  )
  browser = await chromium.launch()
})
after(async () => {
  try {
    await browser?.close()
  } finally {
    if (installation) rmSync(installation, { recursive: true, force: true })
  }
})

const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const textbox = (scope, name) => scope.getByRole('textbox', { name, exact: true })
const workspaces = (page) => page.getByRole('group', { name: 'Workspaces', exact: true })
const builder = (page) => page.getByRole('region', { name: 'Customize Relay', exact: true })
const prompt = (page) => textbox(builder(page), 'Describe your workspace')
const offline = (page) =>
  builder(page)
    .getByRole('alert')
    .filter({ hasText: /Connect the .*Codex account/ })
const focused = (locator) => locator.evaluate((element) => element === document.activeElement)
const current = (page, name) => button(workspaces(page), name).and(page.locator('[aria-current="page"]'))

async function launch(t, options = {}) {
  const relay = relayServer('workspace-usability', { built: true })
  let context
  const errors = []
  t.after(async () => {
    await relay.cleanup(context)
    assert.deepEqual(errors, [])
  })
  const url = await relay.start()
  context = await browser.newContext({ reducedMotion: 'reduce', ...options })
  context.setDefaultTimeout(8000)
  const page = await context.newPage()
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(url)
  return { relay, url, page, context }
}

async function createWorkspace(page, name, activate) {
  await activate(button(workspaces(page), 'New workspace'))
  const field = textbox(page, 'Workspace name')
  assert.ok(await focused(field), 'The workspace name field should receive focus')
  await field.fill(name)
  await activate(button(workspaces(page), 'Create'))
  await current(page, name).waitFor()
  await prompt(page).waitFor()
}

async function holdBuildResponse(context, page, url, submit) {
  // Chromium pauses the real offline response so Cancel can reliably reach
  // an in-flight request. Relay still handles the request and writes its reply.
  const endpoint = url + '/api/workspace-design'
  const devtools = await context.newCDPSession(page)
  await devtools.send('Fetch.enable', { patterns: [{ urlPattern: endpoint, requestStage: 'Response' }] })
  const [sent, [response]] = await Promise.all([
    page.waitForRequest(endpoint),
    once(devtools, 'Fetch.requestPaused', { signal: AbortSignal.timeout(12000) }),
    submit(),
  ])
  assert.ok(response.responseStatusCode >= 400)
  return {
    body: sent.postDataJSON(),
    async cancel(activate) {
      try {
        const [failed] = await Promise.all([
          page.waitForEvent('requestfailed', { predicate: (pending) => pending === sent }),
          activate(),
        ])
        assert.match(failed.failure().errorText, /ERR_ABORTED/)
      } finally {
        await devtools.send('Fetch.disable')
        await devtools.detach()
      }
    },
  }
}

test('keyboard workspace switching preserves Coding and workspace drafts through a cancelled build', async (t) => {
  const { relay, url, context, page } = await launch(t, { viewport: { width: 1280, height: 800 } })
  const enter = (control) => control.press('Enter')
  const repository = join(relay.home, 'Release')
  execFileSync('git', ['init', '--quiet', '-b', 'main', repository], { env: relay.env })
  await enter(button(page.getByRole('complementary', { name: 'Workspace navigation' }), 'Open repository'))
  const picker = page.getByRole('dialog', { name: 'Open repository', exact: true })
  await picker.getByPlaceholder('~/Projects/my-app').fill(repository)
  await enter(button(picker, 'Open repository'))
  await page.getByRole('heading', { name: 'Release', exact: true }).waitFor()
  const assignment = textbox(page, 'First assignment')
  const codingDraft = 'Review the release checklist'
  await assignment.fill(codingDraft)

  const switcher = button(page, 'Switch workspace')
  await enter(switcher)
  await page.keyboard.press('Tab')
  assert.ok(await workspaces(page).evaluate((element) => element.contains(document.activeElement)))
  await page.keyboard.press('Escape')
  await workspaces(page).waitFor({ state: 'hidden' })
  assert.ok(await focused(switcher))
  await enter(switcher)
  const name = 'Release planning'
  await createWorkspace(page, name, enter)
  assert.ok(await focused(prompt(page)))
  const request = 'Build a list of sign-off steps'
  await prompt(page).fill(request)

  const submit = () => prompt(page).press('ControlOrMeta+Enter')
  const pending = await holdBuildResponse(context, page, url, submit)
  const [space] = (await relay.state()).customSpaces
  assert.equal(pending.body.space, space.id)
  assert.equal(pending.body.request, request)
  const cancel = button(builder(page), 'Cancel')
  await cancel.waitFor()

  await enter(button(workspaces(page), 'Operations'))
  await page.getByText('No tasks yet', { exact: true }).waitFor()
  assert.ok(await focused(current(page, 'Operations')))
  await page.keyboard.press('ControlOrMeta+k')
  await prompt(page).waitFor()
  assert.ok(await focused(prompt(page)))
  assert.equal(await prompt(page).inputValue(), '')
  await prompt(page).fill('Build an operations calendar')
  await enter(button(workspaces(page), 'Coding'))
  assert.equal(await assignment.inputValue(), codingDraft)
  await enter(switcher)
  await enter(button(workspaces(page), name))
  await cancel.waitFor()
  assert.equal(await prompt(page).inputValue(), request)

  await pending.cancel(() => enter(cancel))
  assert.equal(await offline(page).count(), 0)
  assert.equal(await prompt(page).inputValue(), request)

  const endpoint = url + '/api/workspace-design'
  await context.setOffline(true)
  try {
    await Promise.all([
      page.waitForEvent('requestfailed', { predicate: (request) => request.url() === endpoint }),
      submit(),
    ])
    await builder(page).getByRole('alert').waitFor()
    assert.equal(await prompt(page).inputValue(), request)
  } finally {
    await context.setOffline(false)
  }

  const retry = page.waitForResponse(endpoint)
  await submit()
  assert.ok(!(await retry).ok())
  await offline(page).waitFor()
  assert.equal(await prompt(page).inputValue(), request)
  assert.equal(await button(builder(page), 'Keep design').count(), 0)
  assert.equal((await relay.state()).projects.find((project) => project.cwd === repository).tasks.length, 0)
})

async function assertFits(page) {
  await page.evaluate(() => document.fonts.ready)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  assert.ok(await builder(page).evaluate((element) => element.scrollWidth <= element.clientWidth))
}

test('a 320px touch viewport creates a workspace, handles offline generation and keeps records through restart', async (t) => {
  const { relay, url, page } = await launch(t, {
    viewport: { width: 320, height: 568 },
    hasTouch: true,
    isMobile: true,
  })
  const tap = (control) => control.tap()
  await tap(button(page, 'Show sidebar'))
  await tap(button(page, 'Switch workspace'))
  const name = 'Research for international collaborators 2026'
  await createWorkspace(page, name, tap)
  const request = 'Build a research notebook'
  await prompt(page).fill(request)
  await tap(button(builder(page), 'Generate with Codex'))
  await offline(page).waitFor()
  await assertFits(page)
  await tap(button(workspaces(page), 'Content'))
  await tap(button(page, 'New post'))
  const title = 'Interview notes'
  const saved = 'The follow-up meeting is on Thursday.'
  const unsaved = 'Bring the original research notes to the meeting.'
  await textbox(page, 'Title').fill(title)
  await textbox(page, 'Draft').fill(saved)
  await tap(button(page, 'Save post'))
  const post = page
    .getByRole('region', { name: 'Editorial board' })
    .getByRole('button')
    .filter({ hasText: title })
  await tap(post)
  await textbox(page, 'Draft').fill(unsaved)

  await tap(button(workspaces(page), name))
  assert.equal(await prompt(page).inputValue(), request)
  await offline(page).waitFor()
  await relay.restart(page)
  await current(page, name).waitFor()
  await prompt(page).waitFor()
  assert.deepEqual(
    (await relay.state()).customSpaces.map((space) => space.name),
    [name],
  )
  await assertFits(page)
  await t.test('restores the failed build prompt after reloading', async () => {
    assert.equal(await prompt(page).inputValue(), request)
  })

  await tap(button(workspaces(page), 'Content'))
  assert.equal(await textbox(page, 'Draft').inputValue(), unsaved)
  const desks = await fetch(url + '/api/desks').then((response) => response.json())
  assert.deepEqual(
    desks.content.map(({ title, body }) => ({ title, body })),
    [{ title, body: saved }],
  )
})

test('the full-workspace editor builds local TSX and can restore the built-in view with its records', async (t) => {
  const { relay, url, page, context } = await launch(t)
  const click = (control) => control.click()
  await click(button(page, 'Switch workspace'))
  await click(button(workspaces(page), 'Operations'))
  await click(button(page, 'New task'))
  const title = 'Confirm access for interview participants'
  await textbox(page, 'Title').fill(title)
  await click(button(page, 'Save task'))
  const task = button(page, 'Mark ' + title + ' done')
  await task.waitFor()

  await click(button(page, 'Build with Codex'))
  const scope = page.getByRole('group', { name: 'Customization scope' })
  await click(button(scope, 'Full workspace'))
  const editor = page.getByRole('region', { name: 'Build a full workspace' })
  const request = 'Build a desk for interview notes'
  const description = textbox(editor, 'Describe your workspace')
  await description.fill(request)
  const submit = () => description.press('ControlOrMeta+Enter')
  const pending = await holdBuildResponse(context, page, url, submit)
  assert.equal(pending.body.frontend, true)
  assert.equal(pending.body.request, request)
  assert.equal(pending.body.space, 'operations')
  await pending.cancel(() => click(button(editor, 'Stop')))
  assert.equal(await description.inputValue(), request)
  await submit()
  await editor
    .getByRole('alert')
    .filter({ hasText: /Connect the .*Codex account/ })
    .waitFor()
  assert.equal(await description.inputValue(), request)
  await t.test('retains the full-workspace prompt after visiting Tools & layout', async () => {
    await click(button(scope, 'Tools & layout'))
    await prompt(page).waitFor()
    await click(button(scope, 'Full workspace'))
    assert.equal(await description.inputValue(), request)
  })

  // Enter source through the same editor a user can open without signing in.
  await click(button(editor, 'Frontend code'))
  await textbox(editor, 'Workspace.tsx').fill(`
function Workspace() {
  const [note, setNote] = React.useState('')
  return <main>
    <label>Interview note<input value={note} onChange={event => setNote(event.target.value)} /></label>
    <p>{note || 'No note yet'}</p>
  </main>
}
`)
  assert.equal(await button(scope, 'Tools & layout').isDisabled(), true)
  await click(button(editor, 'Preview TSX'))
  await click(button(editor, 'View preview'))
  const frontend = page.getByRole('region', { name: 'Workspace frontend' })
  await frontend.getByText('No note yet', { exact: true }).waitFor()
  await textbox(frontend, 'Interview note').fill('Check the appointment time')
  await frontend.getByText('Check the appointment time', { exact: true }).waitFor()
  await click(button(frontend, 'Keep frontend'))
  await button(frontend, 'Use built-in view').waitFor()
  await click(button(workspaces(page), 'Content'))
  await page.getByRole('region', { name: 'Editorial board' }).waitFor()
  await click(button(workspaces(page), 'Operations'))
  await textbox(frontend, 'Interview note').waitFor()
  await relay.restart(page)
  await textbox(frontend, 'Interview note').waitFor()
  await click(button(frontend, 'Use built-in view'))
  await task.waitFor()
  await frontend.waitFor({ state: 'hidden' })
})
