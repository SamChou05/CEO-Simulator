import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { updateNote } from '../server/project-notes.mjs'
import { makeProject } from '../server/store.mjs'

async function fixture() {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
      import {createRoot} from 'react-dom/client'
      import {flushSync} from 'react-dom'
      import {Details} from './src/Details'
      import './src/style.css'
      import './src/workspace.css'
      import './src/themes.css'
      const root=createRoot(document.querySelector('.modal'))
      window.render=(p,mode)=>{
        const panel=mode==='thread'?{kind:'thread',id:'ari'}:{kind:'brief'}
        const act=async(type,data)=>{
          const {project,id}=await window.request(type,data)
          window.render(project,mode)
          return id
        }
        flushSync(()=>root.render(<Details p={p} panel={panel} act={act} open={()=>{}} close={()=>{}}/>))
      }
    `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const code = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  return `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>${code('.css')}</style><div class="shade drawer"><div class="modal"></div></div>
    <script>${code('.js')}</script>`
}

test('two tabs keep the reviewed Chat source and finding revision', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for finding browser checks')
  }
  t.after(() => browser.close())
  const body = await fixture()
  const p = makeProject('Synthetic', '/fixture', 'main')
  p.brief.goals = 'Test a bookmark'
  const row = { id: 'item', role: 'agent', text: 'Original answer', at: 123, completedReply: true }
  p.workers.push({ id: 'ari', name: 'Ari', role: 'Review', skin: 1, chat: [row] })
  let gate
  const calls = [],
    errors = []
  const context = await browser.newContext({ offline: true })
  await context.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body }))
  const render = (tab, mode) => tab.evaluate(({ p, mode }) => window.render(p, mode), { p, mode })
  const button = (tab, name) => tab.getByRole('button', { name, exact: true })
  const field = (tab) => tab.locator('textarea[name=text]')
  const [one, two] = await Promise.all([context.newPage(), context.newPage()])
  await two.setViewportSize({ width: 360, height: 640 })
  for (const tab of [one, two]) {
    tab.on('pageerror', (error) => errors.push(error.message))
    tab.setDefaultTimeout(4000)
    await tab.exposeFunction('request', async (type, data) => {
      if (gate) await gate.promise
      calls.push({ type, ...data })
      const { note } = updateNote(p, { type, ...data, key: 'request-' + calls.length })
      return { project: p, id: note.id }
    })
    await tab.goto('http://127.0.0.1:49311/')
    await render(tab, 'thread')
  }
  await one.getByTitle('Save to project brief').click()
  await field(one).fill('A draft referencing the previous answer')
  row.text = 'Latest version 🧪\r\nSecond line  '
  await render(one, 'thread')
  await one
    .getByRole('alert')
    .filter({ hasText: /original chat item/ })
    .waitFor()
  assert.ok(await button(one, 'Save').isDisabled())
  assert.equal(await field(one).inputValue(), 'A draft referencing the previous answer')
  await button(one, 'Cancel').click()

  for (const tab of [one, two]) {
    await render(tab, 'thread')
    await tab.getByTitle('Save to project brief').click()
    await field(tab).fill('Saved summary')
  }
  await button(one, 'Save').click()
  await button(one, 'In brief').waitFor()
  assert.equal(p.notes[0].text, 'Saved summary')
  assert.equal(p.notes[0].revision, 1)
  await render(two, 'thread')
  await two
    .getByRole('alert')
    .filter({ hasText: /already in the brief/ })
    .waitFor()
  assert.ok(await button(two, 'Save').isDisabled())

  for (const tab of [one, two]) {
    await render(tab, 'brief')
    await tab.getByTitle('Edit note').click()
  }
  await field(two).fill('Keep this local draft')
  await two.getByTitle('Delete note').click()
  await field(one).fill('Corrected finding')
  gate = Promise.withResolvers()
  await button(one, 'Save').click()
  assert.ok(await field(one).evaluate((el) => el.readOnly))
  assert.ok(await button(one, 'Cancel').isDisabled())
  gate.resolve()
  gate = undefined
  await one.getByText('Corrected finding', { exact: true }).waitFor()
  assert.equal(calls[1].expectedRevision, 1)
  await render(two, 'brief')
  await two
    .getByRole('alert')
    .filter({ hasText: /finding changed/ })
    .waitFor()
  assert.equal(await field(two).inputValue(), 'Keep this local draft')
  assert.ok(await button(two, 'Save').isDisabled())
  assert.ok(await button(two, 'Confirm removal').isDisabled())
  await field(two).evaluate((field) => field.form.requestSubmit())
  assert.equal(calls.length, 2)

  // Never show a previous proof while checking a new snapshot.
  await render(one, 'brief')
  await button(one, 'Ari · View source').waitFor()
  row.text += 'Changed after save'
  await render(one, 'brief')
  assert.equal(await button(one, 'Ari · View source').count(), 0)
  await one.getByText(/Original chat item changed/).waitFor()
  const legacy = structuredClone(p)
  const [note] = legacy.notes
  delete note.sourceDigest
  delete note.sourceAt
  delete note.sourceRole
  await one.evaluate((p) => window.render(p, 'brief'), legacy)
  await one.getByText('Original version unverified.').waitFor()
  assert.ok(await button(one, 'Ari · View source').isVisible())
  await one.getByTitle('Edit note').click()
  await field(one).fill('Unsaved details')
  await button(two, 'Cancel').click()
  await two.getByTitle('Edit note').click()
  await two.getByTitle('Delete note').click()
  await button(two, 'Confirm removal').click()
  await two.getByText(/Bookmark a thread response/).waitFor()
  await render(one, 'brief')
  await one.getByText(/finding was removed/).waitFor()
  assert.equal(await field(one).inputValue(), 'Unsaved details')
  assert.ok(await button(one, 'Save').isDisabled())
  assert.equal(calls[2].expectedRevision, 2)
  assert.equal(p.notes.length, 0)

  // The next bookmark can open in the same thread while a save is in
  // flight. Its form belongs to a different reply.
  p.workers[0].chat.push({ ...row, id: 'second', text: 'Next answer' })
  await render(one, 'thread')
  await one.getByTitle('Save to project brief').first().click()
  gate = Promise.withResolvers()
  await button(one, 'Save').click()
  assert.ok(await one.getByRole('checkbox', { name: /Record as a decision/ }).isDisabled())
  await one.getByTitle('Save to project brief').last().click()
  await field(one).fill('Draft for the second reply')
  gate.resolve()
  await button(one, 'In brief').waitFor()
  await one.getByRole('button', { name: 'Save', exact: true, disabled: false }).waitFor()
  assert.equal(await field(one).inputValue(), 'Draft for the second reply')
  assert.equal(p.notes.length, 1)
  assert.equal(p.notes[0].source, row.id)
  assert.deepEqual(errors, [])
})
