import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

function project(name) {
  const id = name.toLowerCase()
  const worker = { id: id + '-ari', name: 'Ari', skin: 1, role: 'Engineer', chat: [] }
  return {
    id,
    name,
    cwd: '/fixture/' + id,
    branch: 'main',
    workers: [worker],
    tasks: [
      {
        id: id + '-patch',
        worker: worker.id,
        title: name + ' patch',
        status: 'queued',
        at: Date.now(),
        deps: [],
        github: { repo: 'team/' + id, kind: 'pr', number: 42 },
      },
    ],
    issues: [],
    events: [],
    messages: [],
    notes: [],
    brief: {},
  }
}

test('capping the panel stack preserves hidden GitHub drafts without extra reads', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for browser tests')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
    entryPoints: ['src/main.tsx'],
    loader: { '.woff2': 'empty' },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(5000)
  const errors = []
  const reads = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
    if (path === '/relay.svg') return route.fulfill({ status: 204 })
    const action = path === '/api/action' && request.postDataJSON()
    if (action.type !== 'githubDetail') {
      errors.push(action || request.url())
      return route.abort()
    }
    const { project, repo, kind, number } = action
    reads.push({ project, repo, kind, number })
    const item = {
      kind,
      number,
      title: 'Update schema',
      body: 'Changes for ' + repo,
      url: 'https://github.com/' + repo + '/pull/' + number,
      state: 'OPEN',
      labels: [],
      author: 'ari',
      updatedAt: '2026-12-01T12:00:00Z',
      head: 'patch',
      base: 'main',
      oid: 'a'.repeat(40),
      checks: [],
      reviews: [],
    }
    return route.fulfill({ json: { result: { repo, item } } })
  })
  await page.goto('https://relay.invalid/')
  const projects = [project('Garden'), project('Canvas')]
  await page.evaluate((projects) => {
    localStorage.setItem('relay:view', 'list')
    window.EventSource = class {
      set onmessage(handler) {
        handler({ data: JSON.stringify({ projects, online: true, signedIn: true }) })
      }
      close() {}
    }
  }, projects)
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })

  const dialog = page.getByRole('dialog')
  const button = (name) => dialog.getByRole('button', { name, exact: true })
  const open = (id) => button('Open team/' + id + ' · PR #42')
  const include = dialog.getByRole('checkbox', { name: 'Description' })
  const expected = []
  async function visitPR(p) {
    await open(p.id).click()
    await include.waitFor()
    expected.push({ project: p.id, ...p.tasks[0].github })
    assert.deepEqual(reads, expected)
    assert.equal(await include.isChecked(), false)
  }

  // Each task and PR is the same destination as before but a new panel instance.
  // Compare the actual dialog nodes across pushes, including the hidden ones.
  async function pushed() {
    const stable = await page.locator('[role="dialog"]').evaluateAll((dialogs) => {
      const previous = window.previousDialogs || []
      window.previousDialogs = dialogs
      const retained = previous.slice(-8)
      return (
        dialogs.length === retained.length + 1 &&
        retained.every((node, index) => dialogs[index] === node) &&
        !previous.includes(dialogs.at(-1))
      )
    })
    assert.ok(stable, 'only the oldest of nine panels may be evicted')
  }

  await page.getByRole('button', { name: 'Garden patch · Ari' }).click()
  await open('garden').waitFor()
  await pushed()
  for (let round = 1; round <= 6; round++) {
    await visitPR(projects[0])
    await pushed()
    if (round === 4) await include.check()
    await dialog.getByRole('button', { name: /Garden patch.*Ari/ }).click()
    await open('garden').waitFor()
    assert.deepEqual(reads, expected)
    await pushed()
  }

  // Back through all surviving PRs. Only the fourth draft included the description.
  for (let round = 6; round >= 3; round--) {
    await button('Back').click()
    assert.equal(await include.isChecked(), round === 4)
    await button('Back').click()
    await open('garden').waitFor()
  }
  assert.equal(await button('Back').count(), 0)
  assert.deepEqual(reads, expected)

  // A cross-project jump replaces the stack, even with an identically numbered PR.
  await visitPR(projects[0])
  await include.check()
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByRole('combobox', { name: 'Search workspace' }).fill('Canvas patch')
  await page.getByRole('option', { name: /Canvas patch/ }).click()
  await open('canvas').waitFor()
  assert.equal(await page.locator('[role="dialog"]').count(), 1)
  assert.equal(await button('Back').count(), 0)
  await visitPR(projects[1])
  await page.keyboard.press('Escape')
  await open('canvas').waitFor()
  assert.deepEqual(reads, expected)
  assert.deepEqual(errors, [])
})
