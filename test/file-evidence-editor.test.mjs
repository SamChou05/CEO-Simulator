import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { filesAction } from '../server/files/index.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const one = 'src/one.ts'
const two = 'src/two.ts'
const goal = 'Review source citations'
const citation = (path, line, text) =>
  'Source excerpt from ' + path + '#L' + line + '\n~~~\n' + text + '\n~~~'
const original = citation(one, 1, 'first')
const reference = (text, edited = false) => ({ kind: 'files', text, edited })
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
function panel(multi, legacy = false) {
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
    ...(!legacy && { evidenceKind: 'files' }),
    contextDraft: Object.entries(lines)
      .map(([path, text]) => citation(path, 1, text))
      .join('\n\n'),
    fileEvidence: { project: project.id, cwd: project.cwd, worker: '', ranges },
  }
}

async function editor(t, context, script, files, { multi = false, legacy = false, cwd } = {}) {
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
  const p = cwd ? { ...project, cwd } : project
  const source = panel(multi, legacy)
  if (cwd) {
    source.fileEvidence.cwd = cwd
    source.fileEvidence.checkoutId = (await filesAction(p, { type: 'listFiles' })).checkoutId
  }
  await page.exposeFunction('perform', async (type, data) => {
    if (type === 'task') return tasks.push(data)
    if (cwd && type === 'listFiles') return filesAction(p, { type, ...data })
    if (type !== 'readFile') throw new Error('Unexpected action ' + type)
    reads.push(data)
    if (cwd) return filesAction(p, { type, ...data })
    const { path } = data
    const text = files[path]
    if (text === undefined) throw new Error('File unavailable')
    return { path, text, binary: false, size: text.length, truncated: false }
  })
  await page.addScriptTag({ content: script })
  await page.evaluate(([p, panel]) => window.mount(p, panel), [p, source])
  const button = (name) => page.getByRole('button', { name, exact: true })
  const assign = button('Assign task')
  const keep = button(legacy ? 'Keep captured context' : 'Keep current reference')
  const refresh = button(legacy ? 'Use refreshed context' : 'Use refreshed reference')
  const title = page.locator('[name=title]')
  const notes = page.locator('[name=context]')
  const draft = page.locator('[name=evidence]')
  const confirm = page.locator('[name=confirmScope]')
  const submit = async () => {
    if (!legacy) await confirm.check()
    await assign.click()
  }
  const owner = page.getByLabel('Assign to')
  const sent = async (evidence, instructions = '', worker = 'Ari') => {
    await title.waitFor({ state: 'detached' })
    assert.equal(tasks.length, 1)
    assert.equal(tasks[0].title, goal)
    assert.equal(tasks[0].context, instructions)
    assert.deepEqual(tasks[0].evidence, evidence)
    assert.equal(tasks[0].files, source.file)
    assert.equal(tasks[0].worker, worker)
    assert.ok(!('fileEvidence' in tasks[0]))
  }
  return {
    page,
    keep,
    refresh,
    assign,
    button,
    title,
    notes,
    draft,
    confirm,
    submit,
    owner,
    tasks,
    reads,
    sent,
  }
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

  await t.test('a valid goal and explicit scope confirmation precede the first read', async (t) => {
    const ui = await editor(t, context, script, { [one]: 'first\nchanged outside the excerpt' })
    assert.equal(await ui.notes.inputValue(), '')
    assert.equal(await ui.draft.inputValue(), original)
    await ui.title.evaluate((field) => field.form.requestSubmit())
    await ui.title.fill('   ')
    assert.ok(await ui.assign.isDisabled())
    await ui.title.evaluate((field) => field.form.requestSubmit())
    await ui.title.fill(goal)
    assert.equal(await ui.confirm.isChecked(), false)
    assert.ok(await ui.assign.isDisabled())
    await ui.title.evaluate((field) => field.form.requestSubmit())
    await ui.confirm.check()
    const scope = ui.page.locator('[name=files]')
    await scope.fill(two)
    await scope.fill(one)
    assert.equal(await ui.confirm.isChecked(), false)
    assert.deepEqual(ui.reads, [])
    assert.deepEqual(ui.tasks, [])
    await ui.submit()
    await ui.sent(reference(original))
    assert.deepEqual(ui.reads, [{ path: one, worker: '' }])
  })

  await t.test(
    'a refreshed reference cannot be kept or assigned across a repository replacement',
    async (t) => {
      const cwd = temporaryRepository(t)
      mkdirSync(join(cwd, 'src'))
      writeFileSync(join(cwd, one), 'first')
      const ui = await editor(t, context, script, {}, { cwd })
      await ui.title.fill(goal)
      writeFileSync(join(cwd, one), 'updated')
      await ui.submit()
      await ui.refresh.click()
      await ui.refresh.waitFor({ state: 'hidden' })
      assert.equal(await ui.draft.inputValue(), citation(one, 1, 'updated'))

      // Same path, branch, file and cited text. Only the repository changes.
      const other = temporaryRepository(t)
      renameSync(join(cwd, '.git'), join(other, 'saved'))
      renameSync(join(other, '.git'), join(cwd, '.git'))
      await ui.submit()
      await ui.page.getByText(/original project or checkout no longer matches/i).waitFor()
      assert.equal(ui.reads.length, 2)
      assert.ok(ui.reads[0].checkoutId)
      assert.equal(ui.reads[1].checkoutId, ui.reads[0].checkoutId)
      assert.equal(await ui.keep.count(), 0)
      assert.equal(await ui.refresh.count(), 0)
      assert.deepEqual(ui.tasks, [])
    },
  )

  async function pendingKeep(t) {
    const cwd = temporaryRepository(t)
    mkdirSync(join(cwd, 'src'))
    writeFileSync(join(cwd, one), 'first')
    const ui = await editor(t, context, script, {}, { cwd })
    await ui.title.fill(goal)
    writeFileSync(join(cwd, one), 'changed')
    await ui.submit()
    await ui.keep.waitFor()
    return { cwd, ui }
  }

  for (const change of ['branch switch', 'repository replacement']) {
    await t.test('Keep blocks a ' + change + ' after review opened', async (t) => {
      const { cwd, ui } = await pendingKeep(t)
      if (change === 'branch switch') {
        writeFileSync(join(cwd, '.git/HEAD'), 'ref: refs/heads/other\n')
      } else {
        const other = temporaryRepository(t)
        renameSync(join(cwd, '.git'), join(other, 'saved'))
        renameSync(join(other, '.git'), join(cwd, '.git'))
      }
      await ui.keep.click()
      await ui.page.getByText(/original project or checkout no longer matches/i).waitFor()
      assert.equal(ui.reads.length, 2)
      assert.ok(ui.reads[0].checkoutId)
      assert.deepEqual(ui.reads[1], ui.reads[0])
      assert.equal(await ui.keep.count(), 0)
      assert.equal(await ui.refresh.count(), 0)
      assert.equal(await ui.draft.inputValue(), original)
      assert.deepEqual(ui.tasks, [])
    })
  }

  await t.test('Keep asks again for a newer edit and submits only the captured reference', async (t) => {
    const { cwd, ui } = await pendingKeep(t)
    writeFileSync(join(cwd, one), 'changed again')
    await ui.keep.click()
    await ui.page.getByText(/source changed again/i).waitFor()
    await ui.page.getByText('Preview refreshed reference').click()
    assert.equal(
      await ui.page.getByLabel('Updated assignment reference').inputValue(),
      citation(one, 1, 'changed again'),
    )
    assert.deepEqual(ui.tasks, [])
    assert.equal(await ui.draft.inputValue(), original)
    writeFileSync(join(cwd, one), 'changed again\nunrelated line')
    await ui.keep.click()
    await ui.sent(reference(original))
    assert.equal(ui.reads.length, 3)
  })

  await t.test('a missing file requires fresh confirmation and a reachable checkout', async (t) => {
    const { cwd, ui } = await pendingKeep(t)
    renameSync(join(cwd, one), join(cwd, 'other.ts'))
    await ui.keep.click()
    await ui.page.getByText(/could not verify all source excerpts/i).waitFor()
    assert.deepEqual(ui.tasks, [])
    assert.equal(await ui.refresh.count(), 0)
    await ui.keep.click()
    await ui.sent(reference(original))
    assert.equal(ui.reads.length, 3)
  })

  await t.test('Keep preserves a manually edited draft and cancels a late recheck', async (t) => {
    const files = { [one]: 'changed' }
    const ui = await editor(t, context, script, files)
    const edited = 'My own reference'
    await ui.title.fill(goal)
    await ui.draft.fill(edited)
    await ui.submit()
    await ui.keep.waitFor()
    files[one] = 'another edit'
    await ui.keep.click()
    await ui.page.getByText(/source changed again/i).waitFor()
    assert.equal(await ui.refresh.count(), 0)
    await ui.page.evaluate(() => {
      window.delay = true
    })
    await ui.keep.click()
    await ui.page.waitForFunction(() => !!window.release)
    await ui.notes.fill('New instructions')
    await ui.page.evaluate(() => window.release())
    await ui.submit()
    await ui.keep.waitFor()
    assert.deepEqual(ui.tasks, [])
    await ui.keep.click()
    await ui.sent(reference(edited, true), 'New instructions')
  })

  await t.test('multi-file refresh preserves edits and requires a second verified submission', async (t) => {
    const ui = await editor(
      t,
      context,
      script,
      { [one]: 'inserted\nfirst', [two]: 'updated' },
      { multi: true },
    )
    // An identical citation in the user's own instructions is outside the reference.
    const note = 'Compare against the previous location.\n\n' + original
    const captured = panel(true).contextDraft
    const refreshed = citation(one, 2, 'first') + '\n\n' + citation(two, 1, 'updated')
    await ui.title.fill(goal)
    await ui.notes.fill(note)
    // Re-enter the original text after an edit. Only accepting a new source
    // snapshot should clear the edited marker.
    await ui.draft.fill(captured.replace('first', 'modified'))
    await ui.draft.fill(captured)
    await ui.submit()
    await ui.refresh.waitFor()
    await ui.page.getByText('Preview refreshed reference').click()
    assert.equal(await ui.page.getByLabel('Updated assignment reference').inputValue(), refreshed)
    assert.equal(await ui.draft.inputValue(), captured)
    await ui.button('Back to editing').click()
    await ui.keep.waitFor({ state: 'hidden' })
    assert.equal(await ui.draft.inputValue(), captured)
    await ui.submit()
    await ui.refresh.click()
    await ui.refresh.waitFor({ state: 'hidden' })
    assert.equal(await ui.draft.inputValue(), refreshed)
    await ui.page.getByText('Files · Untrusted', { exact: true }).waitFor()
    assert.equal(await ui.notes.inputValue(), note)
    assert.deepEqual(ui.tasks, [])
    // Reopen from the same Files panel. The restored draft must retain its
    // refreshed ranges too, or the next read would compare against old lines.
    await ui.page.evaluate(() => window.update(null))
    await ui.title.waitFor({ state: 'detached' })
    await ui.page.evaluate((p) => window.update(p), project)
    assert.equal(await ui.draft.inputValue(), refreshed)
    assert.equal(await ui.notes.inputValue(), note)
    await ui.submit()
    await ui.sent(reference(refreshed), note)
    assert.deepEqual(
      ui.reads.map((r) => r.path),
      [one, two, one, two, one, two],
    )
  })

  await t.test('refreshing one source keeps manual edits to another excerpt marked as edited', async (t) => {
    const ui = await editor(t, context, script, { [one]: 'first', [two]: 'updated' }, { multi: true })
    const manual = citation(one, 1, 'edited by hand')
    await ui.title.fill(goal)
    await ui.draft.fill(manual + '\n\n' + citation(two, 1, 'second'))
    await ui.submit()
    await ui.refresh.click()
    const refreshed = manual + '\n\n' + citation(two, 1, 'updated')
    assert.equal(await ui.draft.inputValue(), refreshed)
    assert.equal(await ui.page.getByText('Files · Untrusted · Edited', { exact: true }).count(), 1)
    assert.deepEqual(ui.tasks, [])
    await ui.submit()
    await ui.sent(reference(refreshed, true))
  })

  await t.test('edits and owner changes invalidate review before an explicit override', async (t) => {
    const files = { [one]: 'changed' }
    const ui = await editor(t, context, script, files)
    await ui.title.fill(goal)
    await ui.notes.fill('Review only.')
    await ui.submit()
    await ui.keep.waitFor()
    const edited = original.replace('first', 'manually edited') + '\n\nKeep these exact lines.'
    await ui.draft.fill(edited)
    await ui.keep.waitFor({ state: 'hidden' })
    await ui.submit()
    await ui.keep.waitFor()
    assert.equal(await ui.refresh.count(), 0)
    await ui.owner.selectOption('Bea')
    await ui.keep.waitFor({ state: 'hidden' })
    delete files[one]
    await ui.submit()
    await ui.keep.waitFor()
    assert.equal(await ui.refresh.count(), 0)
    assert.deepEqual(ui.tasks, [])
    await ui.keep.click()
    await ui.sent(reference(edited, true), 'Review only.', 'Bea')
  })

  await t.test('a current file does not undo intentional edits or move them into instructions', async (t) => {
    const ui = await editor(t, context, script, { [one]: 'first' })
    const edited = '  ' + original.replace('first', 'edited locally') + '\n'
    await ui.title.fill(goal)
    await ui.notes.fill('Compare both versions.')
    await ui.draft.fill(edited)
    await ui.submit()
    await ui.sent(reference(edited, true), 'Compare both versions.')
  })

  await t.test('untagged drafts refresh in place without dropping original notes', async (t) => {
    const ui = await editor(t, context, script, { [one]: 'revised' }, { legacy: true })
    await ui.title.fill(goal)
    assert.equal(await ui.draft.count(), 0)
    assert.equal(await ui.confirm.count(), 0)
    assert.equal(await ui.notes.inputValue(), original)
    const note = 'Existing instructions\n\n'
    await ui.notes.fill(note + original)
    await ui.submit()
    await ui.refresh.click()
    await ui.submit()
    await ui.sent(undefined, note + citation(one, 1, 'revised'))
  })

  await t.test('switching checkout revokes even an open override', async (t) => {
    const ui = await editor(t, context, script, { [one]: 'changed' })
    await ui.title.fill(goal)
    await ui.submit()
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
    await ui.submit()
    await ui.page.waitForFunction(() => !!window.release)
    const edited = 'New direction'
    await ui.notes.fill(edited)
    files[one] = 'now changed'
    await ui.page.evaluate(() => window.release())
    await ui.submit()
    await ui.keep.waitFor()
    assert.deepEqual(ui.tasks, [])
    await ui.keep.click()
    await ui.sent(reference(original), edited)
  })

  await t.test(
    'changing goal, scope and reference during verification requires a fresh submit',
    async (t) => {
      const ui = await editor(t, context, script, { [one]: 'first' })
      const scope = ui.page.locator('[name=files]')
      await ui.title.fill(goal)
      await ui.page.evaluate(() => {
        window.delay = true
      })
      await ui.submit()
      await ui.page.waitForFunction(() => !!window.release)
      await ui.title.fill('Inspect the updated scope')
      await scope.fill(two)
      await ui.draft.fill('Inspect the new entry point.')
      await ui.page.evaluate(() => window.release())
      assert.ok(await ui.assign.isDisabled())
      assert.equal(await ui.confirm.isChecked(), false)
      assert.deepEqual(ui.tasks, [])
      await ui.submit()
      await ui.title.waitFor({ state: 'detached' })
      assert.equal(ui.reads.length, 2)
      assert.equal(ui.tasks.length, 1)
      assert.equal(ui.tasks[0].title, 'Inspect the updated scope')
      assert.equal(ui.tasks[0].files, two)
      assert.deepEqual(ui.tasks[0].evidence, reference('Inspect the new entry point.', true))
    },
  )

  for (const changed of [false, true]) {
    const stage = changed ? 'during source review' : 'during a source read'
    await t.test('cancelling a prerequisite prevents submission ' + stage, async (t) => {
      const ui = await editor(t, context, script, { [one]: changed ? 'changed' : 'first' })
      const task = { id: 'api', title: 'Design API', deps: [], worker: 'Bea', at: 1 }
      const publish = (status) =>
        ui.page.evaluate((p) => window.update(p), { ...project, tasks: [{ ...task, status }] })
      await publish('queued')
      await ui.page.getByText('Start after…', { exact: true }).click()
      await ui.page.locator('[name=deps]').check()
      await ui.title.fill(goal)
      if (!changed)
        await ui.page.evaluate(() => {
          window.delay = true
        })
      await ui.submit()
      if (changed) await ui.keep.waitFor()
      else await ui.page.waitForFunction(() => !!window.release)
      await publish('cancelled')
      await ui.button('Remove prerequisite').waitFor()
      if (!changed) await ui.page.evaluate(() => window.release())
      await ui.page.getByText('Checking cited lines…').waitFor({ state: 'hidden' })
      assert.deepEqual(ui.tasks, [])
      assert.equal(await ui.keep.count(), 0)
      assert.ok(await ui.assign.isDisabled())
      await ui.button('Remove prerequisite').click()
      await ui.submit()
      if (changed) await ui.keep.click()
      await ui.sent(reference(original))
      assert.deepEqual(ui.tasks[0].deps, [])
      assert.equal(ui.reads.length, changed ? 3 : 2)
    })
  }
  for (const pending of [true, false]) {
    const stage = pending ? 'during a pending read' : 'with Keep open'
    await t.test('removing the reference cancels review ' + stage, async (t) => {
      const ui = await editor(t, context, script, { [one]: pending ? 'first' : 'changed' })
      await ui.title.fill(goal)
      await ui.notes.fill('Only my instructions.')
      if (pending)
        await ui.page.evaluate(() => {
          window.delay = true
        })
      await ui.submit()
      if (pending) await ui.page.waitForFunction(() => !!window.release)
      else await ui.keep.waitFor()
      await ui.button('Remove reference').click()
      await ui.draft.waitFor({ state: 'detached' })
      if (pending) await ui.page.evaluate(() => window.release())
      assert.equal(await ui.keep.count(), 0)
      assert.equal(await ui.refresh.count(), 0)
      assert.deepEqual(ui.tasks, [])
      await ui.submit()
      await ui.sent(null, 'Only my instructions.')
      assert.deepEqual(ui.reads, [{ path: one, worker: '' }])
    })
  }
  assert.deepEqual(errors, [])
})
