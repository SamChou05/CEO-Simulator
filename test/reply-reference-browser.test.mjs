import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const project = {
  id: 'catalog',
  name: 'Catalog',
  cwd: '/fixture',
  branch: 'main',
  issues: [],
  messages: [],
  notes: [],
  events: [],
}
const prefix = 'Private preface 🔎\r\n'
const text = '  **Exact** <button>Assign</button>\r\n[Link](https://outside.invalid) 🚦  '
const reply = {
  id: 'msg-7',
  role: 'agent',
  at: 100,
  completedReply: true,
  text: prefix + text + '\r\nPrivate suffix',
}
const author = { id: 'ari', name: 'Ari', role: 'Engineer', skin: 0, chat: [reply] }
// A fork can retain the same item ID. It is never an alternate source.
const owner = { ...author, id: 'bo', name: 'Bo', skin: 1 }
const source = {
  project: project.id,
  worker: author.id,
  item: reply.id,
  start: prefix.length,
  end: prefix.length + text.length,
  digest: createHash('sha256').update(JSON.stringify(reply.text)).digest('hex'),
}
const evidence = { kind: 'reply', edited: false, text, source }
const task = {
  id: 'task',
  title: 'Check the report',
  worker: owner.id,
  at: 200,
  status: 'queued',
  assignmentVersion: 'v1',
  context: 'My instructions',
  expected: '',
  deps: [],
  evidence,
}
const thread = { kind: 'thread', id: author.id, source: reply.id }

async function harness(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium for reply references')
    return
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
        import { createRoot } from 'react-dom/client'
        import { flushSync } from 'react-dom'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import { Details } from './src/Details'
        const root = createRoot(document.querySelector('.modal'))
        window.events = []
        const open = panel => window.events.push({open:panel})
        const act = async (type,data) => window.events.push({type,data})
        const close = () => root.render(null)
        const parentPanel = { kind: 'thread', id: 'ari' }
        window.show = ([p,panel]) => flushSync(() => root.render(
          <Details p={p} panel={panel} parentPanel={parentPanel} act={act} open={open} close={close}/>
        ))
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 375, height: 812 } })
  page.setDefaultTimeout(4500)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  t.after(() => assert.deepEqual(errors, []))
  // Give the digest check a secure context without an external connection.
  await page.route('https://relay.invalid/', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><div class="app"><div class="shade panel-task"><div class="modal"></div></div></div>',
    }),
  )
  await page.goto('https://relay.invalid/')
  const code = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.addStyleTag({ content: code('.css') })
  await page.addScriptTag({ content: code('.js') })
  const show = (fields = {}, panel = { kind: 'task', id: task.id }) =>
    page.evaluate(
      (data) => window.show(data),
      [{ ...project, workers: [author, owner], tasks: [task], ...fields }, panel],
    )
  const events = () => page.evaluate(() => window.events.splice(0))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const jump = button('Open original reply')
  const input = page.getByRole('textbox', { name: 'Reference', exact: true })
  return { page, show, events, button, jump, input }
}

test('reply citations link only to the exact completed original and retain the saved excerpt', async (t) => {
  const ui = await harness(t)
  if (!ui) return
  const { page, show, events, button, jump, input } = ui
  const preview = page.locator('details').filter({ hasText: 'Reply · Untrusted' })
  const raw = preview.locator('code')
  await show()
  await preview.locator('summary').click()
  await jump.waitFor()
  assert.equal(await raw.textContent(), text)
  assert.equal(await raw.locator('a,button').count(), 0)
  const detail = await preview.innerText()
  for (const part of [author.name, reply.id, '[' + source.start + ', ' + source.end + ')'])
    assert.ok(detail.includes(part), detail)
  assert.doesNotMatch(detail, /Private preface|Private suffix/)
  assert.ok(await preview.evaluate((node) => node.scrollWidth <= node.clientWidth + 1))
  await jump.click()
  assert.deepEqual(await events(), [{ open: thread }])
  await show({ workers: [{ ...author, archived: true }, owner] })
  await preview.getByText(/Archived/).waitFor()
  await jump.click()
  assert.deepEqual(await events(), [{ open: thread }])

  // The selected bytes still match. Hold the digest while simulating a
  // changed suffix, so stale verification cannot briefly authorize a jump.
  await page.evaluate(() => {
    const original = crypto.subtle.digest.bind(crypto.subtle)
    crypto.subtle.digest = (...args) =>
      new Promise((resolve) => {
        window.release = () => {
          crypto.subtle.digest = original
          resolve(original(...args))
        }
      })
  })
  await show({ workers: [{ ...author, chat: [{ ...reply, text: reply.text + '!' }] }, owner] })
  await preview.getByText(/Checking original/).waitFor()
  assert.equal(await jump.count(), 0)
  await page.evaluate(() => window.release())
  const historical = preview.getByText(/Historical reference/)
  await historical.waitFor()
  assert.equal(await jump.count(), 0)
  await show()
  await jump.waitFor()

  const chat = (...rows) => ({ workers: [{ ...author, chat: rows }, owner] })
  const changed = (changes) => ({ tasks: [{ ...task, evidence: { ...evidence, ...changes } }] })
  for (const snapshot of [
    { workers: [owner] },
    { workers: [author, { ...author, name: 'Alias' }, owner] },
    chat(),
    chat(reply, reply),
    chat({ ...reply, role: 'user' }),
    chat({ ...reply, role: 'peer' }),
    chat({ ...reply, completedReply: false }),
    chat({ ...reply, completedReply: undefined }),
    chat({ ...reply, planningReply: true }),
    { workers: [{ ...author, run: { planningMessage: reply.id } }, owner] },
    { tasks: [task, { ...task, id: 'plan', worker: author.id, proposal: { message: reply.id } }] },
    { tasks: [task, { ...task, id: 'moved', proposal: { worker: author.id, message: reply.id } }] },
    changed({ source: { ...source, project: 'other' } }),
    changed({ source: { ...source, digest: '0'.repeat(64) } }),
    changed({ source: { ...source, start: source.start - 1, end: source.end - 1 } }),
  ]) {
    await show(snapshot)
    await historical.waitFor()
    assert.equal(await jump.count(), 0)
    assert.equal(await raw.textContent(), text)
  }
  assert.deepEqual(await events(), [])
  await show()
  await button('Edit').click()
  assert.ok(!(await input.isEditable()))
  assert.equal(await input.inputValue(), text.replaceAll('\r\n', '\n'))
  await jump.click()
  assert.deepEqual(await events(), [{ open: thread }])
  await show({ workers: [owner] })
  await page.getByText(/Historical reference/).waitFor()
  assert.equal(await jump.count(), 0)
  await button('Remove reference').click()
  assert.equal(await input.count(), 0)
  assert.deepEqual(await events(), [])
  await button('Save changes').click()
  await button('Save changes').waitFor({ state: 'detached' })
  const [edit] = await events()
  assert.equal(edit.type, 'editTask')
  assert.equal(edit.data.evidence, null)
  assert.equal(edit.data.context, task.context)
})

test('identical excerpts keep separate drafts and only the selected original reaches assignment', async (t) => {
  const ui = await harness(t)
  if (!ui) return
  const { page, show, events, button, jump, input } = ui
  const other = { ...reply, id: 'msg-8' }
  const sender = { ...author, chat: [reply, other] }
  const draft = (item, recipient = owner) =>
    show(
      { workers: [sender, recipient], tasks: [] },
      {
        kind: 'task',
        worker: sender.id,
        evidenceKind: 'reply',
        contextDraft: text,
        replySource: { ...source, item },
      },
    )
  const goal = page.locator('[name=title]')
  const context = page.locator('[name=context]')
  const recipient = page.getByLabel('Assign to')
  const assign = button('Assign task')
  await draft(reply.id)
  assert.equal(await goal.inputValue(), '')
  assert.equal(await context.inputValue(), '')
  assert.equal(await recipient.inputValue(), sender.id)
  assert.ok(!(await input.isEditable()))
  await goal.fill(task.title)
  await context.fill(task.context)
  await recipient.selectOption(owner.id)
  await draft(other.id)
  assert.equal(await goal.inputValue(), '')
  assert.equal(await context.inputValue(), '')
  assert.equal(await recipient.inputValue(), sender.id)
  await jump.click()
  assert.deepEqual(await events(), [{ open: { ...thread, source: other.id } }])
  await draft(reply.id, { ...owner, archived: true })
  assert.equal(await goal.inputValue(), task.title)
  assert.equal(await context.inputValue(), task.context)
  assert.ok(await assign.isDisabled())
  await draft(reply.id)
  assert.equal(await recipient.inputValue(), owner.id)
  await button('Save as template').click()
  await page.getByLabel('Template name').fill('Investigate')
  await button('Save template').click()
  await page.getByText('Template saved.').waitFor()
  const storage = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))
  assert.doesNotMatch(storage, /msg-7|msg-8|Exact|Private|evidence|replySource/)
  assert.ok(!storage.includes(source.digest))
  assert.deepEqual(await events(), [])
  await assign.click()
  await assign.waitFor({ state: 'detached' })
  const actions = await events()
  assert.equal(actions.length, 1)
  const [{ type, data }] = actions
  assert.equal(type, 'task')
  assert.equal(data.worker, owner.id)
  assert.equal(data.context, task.context)
  assert.deepEqual(data.evidence, evidence)
  assert.doesNotMatch(JSON.stringify(data), /Private preface|Private suffix/)
})
