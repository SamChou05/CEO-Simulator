import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const task = {
  id: 'job',
  title: 'Review this change',
  status: 'queued',
  worker: 'Ari',
  assignmentVersion: 'v1',
  evidence: { kind: 'files', text: 'Current excerpt', edited: false },
  deps: [],
  at: 1,
}
const project = {
  id: 'catalog',
  name: 'Catalog',
  branch: 'main',
  cwd: '/fixture',
  workers: ['Ari', 'Bea'].map((name, skin) => ({ id: name, name, skin, chat: [], role: 'Developer' })),
  tasks: [task],
  issues: [],
  messages: [],
  notes: [],
  events: [],
}

test('task forms freeze the submitted values only while the request is in flight', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium to run task form tests')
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
        window.calls = []
        const act = (type, data) => new Promise((resolve, reject) => {
          window.calls.push({type, data})
          window.finish = success => success ? resolve('job') : reject(new Error('Lost receipt'))
        })
        window.mount = (p, panel) => root.render(
          <Details p={p} panel={panel} act={act} close={() => root.render(null)}/>
        )
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  for (const edit of [false, true]) {
    await t.test(edit ? 'retry a task edit' : 'retry a new assignment', async (t) => {
      const page = await browser.newPage({ offline: true })
      t.after(() => page.close())
      const errors = []
      page.on('pageerror', (error) => errors.push(error.message))
      page.setDefaultTimeout(4000)
      await page.setContent('<main style="width:460px"></main>')
      await page.addStyleTag({ content: output('.css') })
      await page.addScriptTag({ content: output('.js') })
      const panel = edit
        ? { kind: 'task', id: task.id, tab: 'edit' }
        : { kind: 'task', file: 'api.ts', evidenceKind: 'files', contextDraft: 'Captured excerpt' }
      await page.evaluate(([p, panel]) => window.mount(p, panel), [project, panel])
      const field = (name) => page.locator('[name=' + name + ']')
      const button = (name) => page.getByRole('button', { name, exact: true })
      const calls = () => page.evaluate(() => window.calls)
      const finish = (success) => page.evaluate((ok) => window.finish(ok), success)
      await field('title').fill('Compare with the new contract')
      await field('evidence').fill('Selected text')
      await field('files').fill('contracts.ts')
      if (!edit) await field('confirmScope').check()
      await field('expected').fill('Review the totals')
      await field('expected').press('Shift+Enter')
      await field('expected').press('Enter')
      assert.equal(await field('expected').inputValue(), 'Review the totals\n\n')
      assert.deepEqual(await calls(), [])
      await field('expected').fill('Send findings')
      await field('expected').press('Enter')
      const pending = page.getByText('Saving…', { exact: true })
      await pending.waitFor()
      for (const key of ['title', 'context', 'files', 'evidence', 'review', 'requireCheck', 'expected']) {
        assert.ok(await field(key).isDisabled(), key)
      }
      assert.ok(await page.getByLabel('Assign to').isDisabled())
      assert.ok(await button('Remove reference').isDisabled())
      assert.ok(await button('Close').isEnabled())
      assert.ok(await button('Cancel').isEnabled())
      await page.keyboard.press('Enter')
      await page.locator('form').evaluate((form) => form.requestSubmit())
      assert.equal((await calls()).length, 1)
      await finish(false)
      await pending.waitFor({ state: 'detached' })
      const submit = button(edit ? 'Save changes' : 'Assign task')
      assert.ok(await submit.isEnabled())
      assert.equal(await field('expected').inputValue(), 'Send findings')
      assert.equal(await field('expected').evaluate((el) => document.activeElement === el), true)
      assert.ok(await button('Remove reference').isEnabled())
      await page.keyboard.press('Enter')
      await pending.waitFor()
      const [first, retry] = await calls()
      assert.deepEqual(first, retry)
      assert.equal(retry.type, edit ? 'editTask' : 'task')
      assert.equal(retry.data.title, 'Compare with the new contract')
      assert.equal(retry.data.evidence.text, 'Selected text')
      assert.equal(retry.data.files, 'contracts.ts')
      if (edit) assert.equal(retry.data.expectedAssignmentVersion, task.assignmentVersion)
      await finish(true)
      await page.locator('form').waitFor({ state: 'detached' })
      assert.deepEqual(errors, [])
    })
  }
})
