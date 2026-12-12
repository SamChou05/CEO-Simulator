import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const context = 'Reproduce this in a local test.'
const text = '  <button>Assign task</button>\n[Visit](https://outside.invalid/)\n\t# source  '
const task = {
  id: 'checks',
  title: 'Investigate failing checks',
  worker: 'Ari',
  status: 'queued',
  assignmentVersion: 'v1',
  at: 1,
  deps: [],
  context,
}
const project = {
  id: 'calendar',
  name: 'Calendar',
  cwd: '/fixture',
  branch: 'main',
  workers: [{ id: 'Ari', name: 'Ari', role: 'Developer', skin: 0, chat: [] }],
  events: [],
  messages: [],
  issues: [],
  notes: [],
}

test('task references stay separate from instructions and templates through review and edits', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for the task reference editor test')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
        import { createRoot } from 'react-dom/client'
        import { flushSync } from 'react-dom'
        import { Details } from './src/Details'
        import './src/style.css'
        const root = createRoot(document.querySelector('main'))
        const close = () => root.render(null)
        const act = async (type, data) => window.calls.push({type, data})
        window.show = (p, panel = {kind:'task',id:'checks'}) => {
          window.calls = []
          flushSync(() => root.render(<Details p={p} panel={panel} act={act} close={close}/>))
        }
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 360, height: 780 } })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  // A locally fulfilled secure origin enables template storage and crypto.randomUUID.
  await page.route('https://relay.invalid/', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<main></main>' }),
  )
  await page.goto('https://relay.invalid/')
  const get = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.addStyleTag({ content: get('.css') })
  await page.addScriptTag({ content: get('.js') })
  const show = (evidence) =>
    page.evaluate((p) => window.show(p), { ...project, tasks: [{ ...task, evidence }] })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const input = page.getByRole('textbox', { name: 'Reference', exact: true })
  const save = button('Save changes')
  const calls = () => page.evaluate(() => window.calls)
  async function submit(expected) {
    assert.deepEqual(await calls(), [])
    assert.equal(await page.locator('[name=context]').inputValue(), context)
    await save.click()
    await save.waitFor({ state: 'detached' })
    const actions = await calls()
    assert.equal(actions.length, 1)
    assert.equal(actions[0].type, 'editTask')
    assert.deepEqual(actions[0].data.evidence, expected)
    assert.equal(actions[0].data.context, context)
  }

  // New captures must never prefill any instruction field, even when the
  // source is a contextDraft in the panel that opened this editor.
  await page.evaluate(
    ([p, contextDraft]) =>
      window.show(p, { kind: 'task', worker: 'Ari', evidenceKind: 'terminal', contextDraft }),
    [{ ...project, tasks: [] }, text],
  )
  for (const field of ['title', 'context', 'expected', 'files'])
    assert.equal(await page.locator('[name=' + field + ']').inputValue(), '')
  assert.equal(await input.inputValue(), text)
  await page.getByText('Terminal · Untrusted', { exact: true }).waitFor()
  assert.deepEqual(await calls(), [])
  await page.locator('[name=title]').fill(task.title)
  await button('Assign task').click()
  await input.waitFor({ state: 'detached' })
  const [created] = await calls()
  assert.equal(created.type, 'task')
  assert.equal(created.data.context, '')
  assert.deepEqual(created.data.evidence, { kind: 'terminal', text, edited: false })

  await show({ kind: 'github', text, edited: false })
  const summary = page.locator('summary').filter({ hasText: 'Reference' })
  assert.match(await summary.innerText(), /GitHub · Untrusted/)
  await summary.click()
  const preview = page.locator('details').filter({ has: summary })
  assert.equal(await preview.locator('code').textContent(), text)
  assert.equal(await preview.locator('a,button').count(), 0)
  await button('Edit').click()
  assert.equal(await input.getAttribute('name'), 'evidence')
  assert.equal(await input.inputValue(), text)
  const edited = { kind: 'github', text: text + '\n  private note  ', edited: true }
  await input.fill(edited.text)
  await page.getByText('GitHub · Untrusted · Edited').waitFor()
  await page.getByText(/Templates omit references/).waitFor()
  await button('Save as template').click()
  await page.getByLabel('Template name').fill('Check failures')
  await button('Save template').click()
  await page.getByText('Template saved.').waitFor()
  const [template] = await page.evaluate(() => JSON.parse(localStorage['relay:templates:calendar']))
  assert.equal(template.context, context)
  assert.ok(!('evidence' in template))
  assert.doesNotMatch(JSON.stringify(template), /private note|outside.invalid/)
  await submit(edited)

  await show(edited)
  assert.match(await summary.innerText(), /GitHub · Untrusted · Edited/)
  await button('Edit').click()
  for (const [value, error] of [
    ['   ', /Invalid task reference/],
    ['<'.repeat(17000), /96 KiB/],
  ]) {
    await input.fill(value)
    assert.equal(await input.getAttribute('aria-invalid'), 'true')
    assert.match(await page.getByRole('alert').innerText(), error)
    assert.ok(await save.isDisabled())
    await input.evaluate((field) => field.form.requestSubmit())
    assert.deepEqual(await calls(), [])
  }
  await button('Remove reference').click()
  assert.equal(await input.count(), 0)
  assert.equal(await page.getByRole('alert').count(), 0)
  await submit(null)

  const files = { kind: 'files', text, edited: false }
  await show(files)
  await button('Edit').click()
  await page.getByText('Files · Untrusted', { exact: true }).waitFor()
  await submit(files)

  await show(undefined)
  assert.equal(await summary.count(), 0)
  await button('Edit').click()
  assert.equal(await input.count(), 0)
  assert.ok(await save.isEnabled())

  await t.test('template writes and assignment require confirmation of the current Files scope', async () => {
    await page.evaluate(
      ([p, contextDraft]) =>
        window.show(p, {
          kind: 'task',
          worker: 'Ari',
          file: 'src/a.ts',
          evidenceKind: 'files',
          contextDraft,
        }),
      [{ ...project, tasks: [] }, text],
    )
    const paths = page.locator('[name=files]')
    const confirmed = page.locator('[name=confirmScope]')
    const templates = () => page.evaluate(() => JSON.parse(localStorage['relay:templates:calendar']))
    const before = await templates()
    await page.locator('[name=title]').fill(task.title)
    await page.getByText(/Confirm or clear the file scope/).waitFor()
    assert.ok(await button('Save as template').isDisabled())

    // Invalidate confirmation while the name field is open. Its Enter
    // handler must not bypass the disabled Save button.
    await confirmed.check()
    await button('Save as template').click()
    const name = page.getByLabel('Template name')
    await name.fill('Scope check')
    await paths.fill('src/b.ts')
    assert.ok(await button('Save template').isDisabled())
    await name.press('Enter')
    assert.deepEqual(await templates(), before)
    await confirmed.check()
    await button('Save template').click()
    const saved = await templates()
    assert.equal(saved[0].files, 'src/b.ts')
    assert.ok(!('evidence' in saved[0]))

    await paths.fill('src/c.ts')
    assert.ok(await button('Update').isDisabled())
    assert.ok(await button('Save as new').isDisabled())
    assert.ok(await button('Use template').isEnabled())
    await confirmed.check()
    await button('Update').click()
    await paths.fill('src/d.ts')
    assert.ok(await button('Update template').isDisabled())
    assert.deepEqual(await templates(), saved)

    await confirmed.check()
    assert.ok(await button('Update template').isEnabled())
    await button('Use template').click()
    await button('Replace fields').click()
    assert.equal(await paths.inputValue(), 'src/b.ts')
    assert.equal(await input.inputValue(), text)
    assert.ok(!(await confirmed.isChecked()))
    assert.ok(await button('Assign task').isDisabled())
    assert.ok(await button('Update').isDisabled())
    await confirmed.check()
    assert.ok(await button('Update').isEnabled())
    assert.deepEqual(await calls(), [])
    await button('Assign task').click()
    await input.waitFor({ state: 'detached' })
    const [assignment] = await calls()
    assert.equal(assignment.data.files, 'src/b.ts')
    assert.deepEqual(assignment.data.evidence, files)
  })
  assert.deepEqual(errors, [])
})
