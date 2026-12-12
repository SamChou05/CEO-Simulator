import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const prefix = 'PRIVATE 🚀\r\n'
const excerpt = '  <b>Shared</b> 🔎\r\nnext '
const finding = {
  id: 'first',
  text: prefix + excerpt + 'PRIVATE_SUFFIX',
  at: 1,
  sourceDigest: '0'.repeat(64),
}
const changed = { ...finding, revision: 2, text: 'NEW_BODY' }
const worker = 'a'
const project = {
  id: 'local',
  name: 'Local',
  cwd: '/fixture',
  branch: 'main',
  paused: true,
  workers: ['Ada', 'Bo'].map((name, skin) => ({
    id: skin ? 'b' : 'a',
    name,
    skin,
    role: 'Developer',
    chat: [],
  })),
  tasks: [],
  notes: [],
  messages: [],
  events: [],
  issues: [],
}
const fresh = { kind: 'task', worker }
const goal = 'Check the contract'
const context = 'Only my instructions'

async function harness() {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const { outputFiles } = await build({
    absWorkingDir: root,
    write: false,
    bundle: true,
    outdir: 'memory',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    stdin: {
      loader: 'tsx',
      resolveDir: root,
      contents: `
      import { createRoot } from 'react-dom/client'
      import { flushSync } from 'react-dom'
      import { Details } from './src/Details'
      import './src/style.css'
      import './src/themes.css'

      const root = createRoot(document.querySelector('.modal'))
      window.calls=[]
      const open=panel=>window.calls.push(panel)
      const act=async(type,data)=>window.calls.push({type,data})
      const close=()=>root.render(null)
      window.paint=([p,panel])=>flushSync(()=>root.render(
        <Details p={p} panel={panel} act={act} open={open} close={close}/>
      ))
    `,
    },
  })
  const out = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  return `<!doctype html><style>${out('.css')}</style>
    <div class="shade panel-task"><div class="modal"></div></div><script>${out('.js')}</script>`
}

test('a deliberate finding selection stays separate from authored text and historical edits', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium to run finding attachment tests')
  }
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 620 } })
  page.setDefaultTimeout(5000)
  const html = await harness()
  const errors = []
  page.on('pageerror', (err) => errors.push(err.message))
  const home = 'https://relay.invalid/'
  await page.route('**/*', (route) => {
    if (route.request().url() === home) return route.fulfill({ contentType: 'text/html', body: html })
    errors.push(route.request().url())
    return route.abort()
  })
  await page.goto(home)
  const show = (notes, panel = fresh, tasks = []) =>
    page.evaluate((data) => window.paint(data), [{ ...project, tasks, notes }, panel])
  const calls = () => page.evaluate(() => window.calls.splice(0))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const field = (name) => page.locator('[name=' + name + ']')
  const attach = button('Attach saved finding')
  const assign = button('Assign task')
  const picker = page.getByRole('combobox', { name: 'Saved finding' })
  const original = page.getByLabel('Original finding')
  const notes = [
    finding,
    { id: 'd', text: 'Decision', decision: true },
    { id: 'gone', text: 'Removed', withdrawn: true },
  ]
  await show(notes.slice(1))
  assert.equal(await attach.count(), 0)
  await show(notes)
  await field('title').fill(goal)
  await field('context').fill(context)
  await attach.click()
  assert.ok(await assign.isDisabled())
  assert.equal(await picker.locator('option').count(), 2)
  await picker.selectOption(finding.id)
  await button('Attach selection').click()
  await page.getByText(/Select nonblank/).waitFor()
  await original.evaluate((el, excerpt) => {
    const text = excerpt.replaceAll('\r\n', '\n')
    const start = el.value.indexOf(text)
    el.setSelectionRange(start, start + text.length)
  }, excerpt)
  await button('Attach selection').click()
  await button('Open finding').waitFor()
  assert.equal(await field('evidence').inputValue(), excerpt.replaceAll('\r\n', '\n'))
  assert.ok(await field('evidence').evaluate((el) => el.readOnly))
  assert.equal(await field('context').inputValue(), context)
  assert.equal(await attach.count(), 0)
  assert.ok(await page.locator('.modal').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await button('Save as template').click()
  await page.getByPlaceholder('Name this template').fill('QA')
  await button('Save template').click()
  assert.doesNotMatch(
    await page.evaluate(() => localStorage.getItem('relay:templates:local')),
    /PRIVATE|Shared|evidence/,
  )
  assert.deepEqual(await calls(), [])
  await assign.click()
  await assign.waitFor({ state: 'detached' })
  const [sent] = await calls()
  const source = {
    project: project.id,
    note: finding.id,
    revision: 1,
    start: prefix.length,
    end: prefix.length + excerpt.length,
    digest: createHash('sha256').update(JSON.stringify(finding.text)).digest('hex'),
  }
  assert.equal(sent.type, 'task')
  assert.equal(sent.data.context, context)
  assert.deepEqual(sent.data.evidence, { kind: 'finding', source, text: excerpt, edited: false })
  assert.doesNotMatch(JSON.stringify(sent), /PRIVATE/)
  const task = { ...sent.data, id: 'job', at: 10, status: 'queued', assignmentVersion: 'original' }
  const panel = { kind: 'task', id: task.id }
  await show([changed], panel, [task])
  const ref = page.locator('details').filter({ hasText: 'Finding · Untrusted' })
  await ref.locator('summary').click()
  assert.equal(await ref.locator('code').textContent(), excerpt)
  assert.doesNotMatch(await ref.innerText(), /PRIVATE|NEW_BODY/)
  await button('Open current finding').click()
  assert.deepEqual(await calls(), [{ kind: 'brief', id: finding.id }])
  await show([], panel, [task])
  await ref.getByText(/Original finding changed or unavailable/).waitFor()
  assert.equal(await ref.getByRole('button').count(), 0)
  await button('Edit').click()
  assert.ok(await button('Save changes').isEnabled())
  await page.getByRole('combobox', { name: /Assign to/ }).selectOption('b')
  assert.ok(await button('Save changes').isDisabled())
  await button('Remove reference').click()
  await button('Save changes').click()
  assert.equal((await calls())[0].data.evidence, null)

  await show(notes, { kind: 'task', task: task.id }, [task])
  assert.equal(await field('evidence').count(), 0)
  await show(notes)
  await field('title').fill(goal)
  await attach.click()
  await picker.selectOption(finding.id)
  await show([changed])
  await page.getByText(/Choose again/).waitFor()
  assert.equal(await original.count(), 0)
  await picker.selectOption(finding.id)
  await button('Attach full finding').click()
  await button('Open finding').waitFor()
  assert.equal(await field('evidence').inputValue(), changed.text)
  await show([{ ...changed, text: changed.text + 'extra' }])
  await page.getByText(/Remove this outdated reference/).waitFor()
  assert.ok(await assign.isDisabled())
  assert.equal(await field('title').inputValue(), goal)
  assert.deepEqual(await calls(), [])
  assert.deepEqual(errors, [])
})
