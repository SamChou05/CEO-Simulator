import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const one = 'src/one.ts'
const two = 'src/two.ts'
const goal = 'Review source citations'
const citation = (path, line, text) =>
  'Source excerpt from ' + path + '#L' + line + '\n~~~\n' + text + '\n~~~'
const original = citation(one, 1, 'first')
const project = {
  id: 'calendar',
  name: 'Calendar',
  branch: 'main',
  cwd: '/fixture',
  workers: ['Ari', 'Bea'].map((name, skin) => ({ id: name, name, skin, role: 'Developer', chat: [] })),
  tasks: [],
  notes: [],
  issues: [],
  events: [],
  messages: [],
}

// Mirror the Files -> New task panel. Captured lines and current file reads
// are independent so a test can simulate edits without touching the disk.
function panel(multi) {
  const lines = multi ? { [one]: 'first', [two]: 'second' } : { [one]: 'first' }
  const ranges = Object.entries(lines).map(([path, text]) => ({
    path,
    start: 1,
    end: 1,
    digest: createHash('sha256').update(text).digest('hex'),
  }))
  return {
    kind: 'task',
    worker: 'Ari',
    file: Object.keys(lines).join(', '),
    contextDraft: Object.entries(lines)
      .map(([path, text]) => citation(path, 1, text))
      .join('\n\n'),
    fileEvidence: { project: project.id, cwd: project.cwd, worker: '', ranges },
  }
}

async function editor(t, context, script, files, multi = false) {
  const page = await context.newPage()
  t.after(() => page.close())
  page.setDefaultTimeout(5000)
  // Web Crypto requires a secure origin. Fulfill the document locally.
  await page.route('https://relay.invalid/', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<main></main>' }),
  )
  await page.goto('https://relay.invalid/')
  const tasks = []
  const reads = []
  await page.exposeFunction('perform', async (type, data) => {
    if (type === 'task') return tasks.push(data)
    if (type !== 'readFile') throw new Error('Unexpected action ' + type)
    reads.push(data)
    const { path } = data
    const text = files[path]
    if (text === undefined) throw new Error('File unavailable')
    return { path, text, binary: false, size: text.length, truncated: false }
  })
  await page.addScriptTag({ content: script })
  await page.evaluate(([p, panel]) => window.mount(p, panel), [project, panel(multi)])
  const button = (name) => page.getByRole('button', { name, exact: true })
  const assign = button('Assign task')
  const keep = button('Keep captured context')
  const refresh = button('Use refreshed context')
  const title = page.locator('[name=title]')
  const draft = page.locator('[name=context]')
  const owner = page.getByLabel('Assign to')
  const sent = async (text, worker = 'Ari') => {
    await title.waitFor({ state: 'detached' })
    assert.equal(tasks.length, 1)
    assert.equal(tasks[0].title, goal)
    assert.equal(tasks[0].context, text)
    assert.equal(tasks[0].files, panel(multi).file)
    assert.equal(tasks[0].worker, worker)
    assert.ok(!('fileEvidence' in tasks[0]))
  }
  return { page, keep, refresh, assign, button, title, draft, owner, tasks, reads, sent }
}

test('Files evidence follows the editable assignment through final review', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for the Files assignment test')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import { createRoot } from 'react-dom/client'
        import { Details } from './src/Details'
        const root = createRoot(document.querySelector('main'))
        const parentPanel = {kind:'files'}
        const close = () => root.render(null)
        async function act(type, data) {
          const result = await window.perform(type, data)
          if (type === 'readFile' && window.delay) {
            window.delay = false
            await new Promise(resolve => { window.release = resolve })
          }
          return result
        }
        window.mount = (p, panel) => {
          window.update = next => root.render(next &&
            <Details p={next} panel={panel} parentPanel={parentPanel} act={act} close={close}/>
          )
          window.update(p)
        }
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

  await t.test('only valid submission checks the cited lines', async (t) => {
    const ui = await editor(t, context, script, { [one]: 'first\nchanged outside the excerpt' })
    await ui.title.evaluate((field) => field.form.requestSubmit())
    await ui.title.fill('   ')
    assert.ok(await ui.assign.isDisabled())
    await ui.title.evaluate((field) => field.form.requestSubmit())
    await ui.title.fill(goal)
    assert.deepEqual(ui.reads, [])
    assert.deepEqual(ui.tasks, [])
    await ui.assign.click()
    await ui.sent(original)
    assert.deepEqual(ui.reads, [{ path: one, worker: '' }])
  })

  await t.test('multi-file refresh preserves edits and requires a second verified submission', async (t) => {
    const ui = await editor(t, context, script, { [one]: 'inserted\nfirst', [two]: 'updated' }, true)
    const note = 'Preserve my extra instructions.\n\n'
    const edited = note + panel(true).contextDraft
    const refreshed = note + citation(one, 2, 'first') + '\n\n' + citation(two, 1, 'updated')
    await ui.title.fill(goal)
    await ui.draft.fill(edited)
    await ui.assign.click()
    await ui.refresh.waitFor()
    await ui.page.getByText('Preview refreshed context').click()
    assert.equal(await ui.page.getByLabel('Updated assignment context').inputValue(), refreshed)
    assert.equal(await ui.draft.inputValue(), edited)
    await ui.button('Back to editing').click()
    await ui.keep.waitFor({ state: 'hidden' })
    assert.equal(await ui.draft.inputValue(), edited)
    await ui.assign.click()
    await ui.refresh.click()
    await ui.refresh.waitFor({ state: 'hidden' })
    assert.equal(await ui.draft.inputValue(), refreshed)
    assert.deepEqual(ui.tasks, [])
    // Reopen from the same Files panel. The restored draft must retain its
    // refreshed ranges too, or the next read would compare against old lines.
    await ui.page.evaluate(() => window.update(null))
    await ui.title.waitFor({ state: 'detached' })
    await ui.page.evaluate((p) => window.update(p), project)
    assert.equal(await ui.draft.inputValue(), refreshed)
    await ui.assign.click()
    await ui.sent(refreshed)
    assert.deepEqual(
      ui.reads.map((r) => r.path),
      [one, two, one, two, one, two],
    )
  })

  await t.test('edits and owner changes invalidate review before an explicit override', async (t) => {
    const files = { [one]: 'changed' }
    const ui = await editor(t, context, script, files)
    await ui.title.fill(goal)
    await ui.assign.click()
    await ui.keep.waitFor()
    const edited = original + '\n\nKeep these exact lines.'
    await ui.draft.fill(edited)
    await ui.keep.waitFor({ state: 'hidden' })
    await ui.assign.click()
    await ui.keep.waitFor()
    await ui.owner.selectOption('Bea')
    await ui.keep.waitFor({ state: 'hidden' })
    delete files[one]
    await ui.assign.click()
    await ui.keep.waitFor()
    assert.equal(await ui.refresh.count(), 0)
    assert.deepEqual(ui.tasks, [])
    await ui.keep.click()
    await ui.sent(edited, 'Bea')
  })

  await t.test('switching checkout revokes even an open override', async (t) => {
    const ui = await editor(t, context, script, { [one]: 'changed' })
    await ui.title.fill(goal)
    await ui.assign.click()
    await ui.keep.waitFor()
    await ui.page.evaluate((p) => window.update(p), { ...project, cwd: '/other' })
    await ui.keep.waitFor({ state: 'hidden' })
    if (await ui.assign.isEnabled()) await ui.assign.click()
    await ui.page.getByText(/original project or checkout/i).waitFor()
    assert.equal(await ui.keep.count(), 0)
    assert.equal(await ui.refresh.count(), 0)
    assert.equal(ui.reads.length, 1)
    assert.deepEqual(ui.tasks, [])
  })

  await t.test('a delayed successful check cannot assign a newer draft', async (t) => {
    const files = { [one]: 'first' }
    const ui = await editor(t, context, script, files)
    await ui.title.fill(goal)
    await ui.page.evaluate(() => {
      window.delay = true
    })
    await ui.assign.click()
    await ui.page.waitForFunction(() => !!window.release)
    const edited = original + '\n\nNew direction'
    await ui.draft.fill(edited)
    files[one] = 'now changed'
    await ui.page.evaluate(() => window.release())
    await ui.assign.click()
    await ui.keep.waitFor()
    assert.deepEqual(ui.tasks, [])
    await ui.keep.click()
    await ui.sent(edited)
  })
  assert.deepEqual(errors, [])
})
