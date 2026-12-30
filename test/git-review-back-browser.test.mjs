import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const savedBranch = 'fix/keyboard'
const source = 'a'.repeat(40)
const target = 'b'.repeat(40)
const file = 'src/dialog.ts'

// The visible names, file and commit range are deliberately identical.
function project(id) {
  const worker = {
    id: id + '-ari',
    name: 'Ari',
    role: 'Engineer',
    skin: 1,
    chat: [],
    cwd: '/fixture/' + id + '/worktrees/garden',
    branch: savedBranch,
  }
  const attempt = {
    id: id + '-run',
    worker: worker.id,
    cwd: worker.cwd,
    status: 'completed',
    shared: false,
    startedAt: 1,
    endedAt: 2,
    before: { branch: savedBranch, revision: source, dirty: false },
    after: { branch: savedBranch, revision: target, dirty: false },
  }
  return {
    id,
    name: 'Garden',
    cwd: '/fixture/' + id,
    branch: 'main',
    workers: [worker],
    tasks: [
      {
        id: id + '-task',
        worker: worker.id,
        title: id + ' keyboard fix',
        at: 1,
        status: 'completed',
        deps: [],
        attempts: [attempt],
      },
    ],
    events: [],
    messages: [],
    notes: [],
    issues: [],
    brief: {},
  }
}

test('Back to review keeps the Git board and edited draft in the original checkout', async (t) => {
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
  const projects = [project('orchard'), project('nursery')]
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(5000)
  const errors = []
  const reads = []
  let branch = savedBranch
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/')
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    if (path === '/relay.svg') return route.fulfill({ status: 204 })
    const action = path === '/api/action' && request.postDataJSON()
    const worker = projects.find((p) => p.id === action.project)?.workers[0]
    if (!worker || action.worker !== worker.id || !['changes', 'diff'].includes(action.type)) {
      errors.push(action || request.url())
      return route.abort()
    }
    reads.push([action.project, action.type])
    const result =
      action.type === 'changes'
        ? {
            cwd: worker.cwd,
            branch,
            revision: target,
            comparison: action.base
              ? { kind: 'commit', name: action.base, revision: action.base, target: action.target }
              : undefined,
            files: [
              {
                path: file,
                status: 'modified',
                additions: 1,
                deletions: 1,
                staged: false,
                unstaged: !action.target,
              },
            ],
          }
        : { diff: '@@ -1 +1 @@\n-closeAll()\n+closeDialog()\n' }
    return route.fulfill({ json: { result } })
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate((projects) => {
    localStorage.setItem('relay:view', 'list')
    window.EventSource = class {
      set onmessage(send) {
        send({ data: JSON.stringify({ projects, online: true, signedIn: true }) })
      }
      close() {}
    }
  }, projects)
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  await page.locator('header h1').waitFor()

  const dialog = page.getByRole('dialog')
  const button = (name) => dialog.getByRole('button', { name, exact: true })
  const press = (name) => button(name).click()
  const field = (name) => dialog.locator('[name=' + name + ']')
  const line = dialog.locator('.git-line.git-add')
  const checkout = dialog.locator('.git-active-path code')
  async function compare(p) {
    await page.keyboard.press('ControlOrMeta+k')
    await page.getByRole('combobox', { name: 'Search workspace' }).fill(p.tasks[0].title)
    await page.getByRole('option', { name: new RegExp(p.tasks[0].title) }).click()
    await dialog.getByText('Run history (1)').click()
    await press('Compare run commits')
    await line.waitFor()
    await checkout.waitFor()
    assert.equal(await checkout.innerText(), p.workers[0].cwd)
    assert.equal(await dialog.getByLabel('Comparison base').inputValue(), 'run')
  }

  const [first, second] = projects
  await compare(first)
  const comment = 'Keep focus inside the dialog.'
  await line.hover()
  await press('Comment on line 1')
  await dialog.getByLabel('Review comment').fill(comment)
  await press('Add to review')
  await press('Comment on line 1')
  const unfinished = 'A private thought to finish later'
  await dialog.getByLabel('Review comment').fill(unfinished)
  await dialog.getByRole('button', { name: /^Review\s*1$/ }).click()
  await press('Draft task')
  assert.ok((await field('context').inputValue()).includes(comment))
  assert.ok(!(await field('context').inputValue()).includes(unfinished))
  assert.ok(!(await field('evidence').inputValue()).includes(unfinished))
  const goal = 'Restore keyboard focus'
  const reference = (await field('evidence').inputValue()) + '\nReviewed with keyboard only.'
  assert.ok(reference.includes(first.workers[0].cwd))
  await field('title').fill(goal)
  await field('evidence').fill(reference)
  await field('confirmScope').check()
  assert.equal(await button('Cancel').count(), 0, 'Git drafts must return to the board')
  await press('Back to review')
  await dialog.getByText(comment, { exact: true }).waitFor()
  assert.equal(await checkout.innerText(), first.workers[0].cwd)
  assert.equal(await dialog.getByLabel('Comparison base').inputValue(), 'run')
  await press('Draft task')
  assert.equal(await field('title').inputValue(), goal)
  assert.equal(await field('evidence').inputValue(), reference)
  assert.ok(await field('confirmScope').isChecked())
  await press('Back to review')
  await press('Back')
  await button('Compare run commits').waitFor()
  assert.deepEqual(reads, [
    [first.id, 'changes'],
    [first.id, 'diff'],
  ])

  // A normal draft under the original task still cancels the whole stack.
  await press('Reuse task')
  assert.equal(await button('Back to review').count(), 0)
  await press('Cancel')
  await dialog.waitFor({ state: 'hidden' })

  await page.setViewportSize({ width: 320, height: 700 })
  await compare(second)
  assert.equal(await button('Review').count(), 1)
  await dialog.getByLabel('Comparison base').selectOption('')
  await line.waitFor()
  // A manual Git refresh can move ahead of the worker's saved branch.
  branch = 'fix/focus-restoration'
  await press('Refresh changes')
  await dialog.getByText(branch, { exact: true }).waitFor()
  await press('New task')
  const owner = dialog.locator('label').filter({ hasText: 'Assign to' })
  assert.equal(await owner.locator('code').innerText(), second.workers[0].cwd)
  assert.ok(!(await owner.textContent()).includes(savedBranch), 'Do not show the stale worker branch')
  const updated = await field('evidence').inputValue()
  assert.ok(updated.includes(branch) && updated.includes(second.workers[0].cwd))
  assert.ok(!updated.includes(first.workers[0].cwd))
  const footer = dialog.locator('.rd-foot')
  assert.ok(await footer.evaluate((element) => element.scrollWidth <= element.clientWidth))
  await press('Back to review')
  await line.waitFor()
  assert.equal(await checkout.innerText(), second.workers[0].cwd)
  await press('New task')
  await press('Close')
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(errors, [])
})
