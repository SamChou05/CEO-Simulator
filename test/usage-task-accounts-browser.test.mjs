import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const account = (id, name) => ({ id, name, online: true, signedIn: true, provider: 'codex' })
const accounts = [account('default', 'Default'), account('work', 'Studio')]
const start = (id, worker, accountId, tokens, at) => ({
  id,
  worker,
  accountId,
  turn: 'native',
  status: 'completed',
  startedAt: at,
  settings: { model: worker === 'ada' ? 'Alpha' : 'Beta', effort: worker === 'ada' ? 'low' : 'high' },
  meter: { tokens, elapsedMs: 3300 },
})
const task = (id, attempts) => ({
  id,
  title: 'Review',
  worker: 'ben',
  status: 'completed',
  attempts,
  deps: [],
})
const first = task('original', [
  {
    ...start('1', 'ada', undefined, 24, 10),
    status: 'interrupted',
    meter: { tokens: 24, timePartial: true, elapsedMs: 500 },
  },
  start('2', 'ben', 'work', 27, 20),
  { ...start('3', 'ben', 'work', 999, 30), turn: undefined, status: 'failed' },
  { ...start('4', 'missing', undefined, undefined, 40), settings: undefined, meter: undefined },
])
const other = task(
  'retry',
  Array.from({ length: 7 }, (_, i) =>
    i ? start('r' + i, 'ben', 'work', i, i) : start('r0', 'ada', 'default', 0, 0),
  ),
)
const project = {
  id: 'release',
  name: 'Release',
  workers: [
    { id: 'ada', name: 'Ada', skin: 1, codex: 'source', archived: true },
    {
      id: 'ben',
      name: 'Ben',
      skin: 2,
      accountId: 'work',
      model: 'Current',
      nextSettings: { model: 'Current' },
    },
  ],
  tasks: [first, other],
  issues: [],
  messages: [{ id: 'outside', task: first.id, attempts: [start('chat', 'ben', 'work', 130, 100)] }],
  usage: {
    limits: { concurrent: 0, turns: 0, peer: 0 },
    waits: [],
    roots: [],
    workers: [
      { worker: 'ada', active: false, turns: 2, tokens: 24, partial: true, elapsedMs: 500 },
      { worker: 'ben', active: false, turns: 9, tokens: 178, elapsedMs: 15000 },
    ],
  },
}

test('Usage keeps retries in their own assignment across account and snapshot changes at phone width', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
 import {createRoot} from 'react-dom/client'
 import {flushSync} from 'react-dom'
 import './src/style.css'
 import './src/workspace.css'
 import './src/themes.css'
 import Usage from './src/usage/Usage'
 const root=createRoot(document.querySelector('.modal'))
 window.actions=[]
 window.show=({p,accounts})=>flushSync(()=>root.render(
 <Usage p={p} panel={{kind:'usage'}} snapshot={{online:true,signedIn:true,projects:[p],accounts}}
 close={()=>{}} open={panel=>window.actions.push(panel)} act={async(type)=>window.actions.push(type)}/>
 ))
 `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 620 } })
  page.setDefaultTimeout(3000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.setContent(
    '<html data-theme="dark"><div class="app"><div class="shade panel-usage"><div class="modal"></div></div></div></html>',
  )
  const code = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  await page.addStyleTag({ content: code('.css') })
  await page.addScriptTag({ content: code('.js') })
  const show = (p = project, list = accounts) =>
    page.evaluate((input) => window.show(input), { p, accounts: list })
  await show()
  const totals = () => page.locator('.usage-stats dd').allTextContents()
  const before = await totals()
  assert.deepEqual(before, ['0', '11', '202'])
  const summary = page.getByText('Tasks across accounts · 2', { exact: true })
  const rows = page.getByRole('list', { name: 'Task attempts' }).getByRole('listitem')
  assert.equal(await rows.count(), 0)
  await summary.press('Space')
  const picker = page.getByRole('combobox', { name: 'Task', exact: true })
  assert.equal(await picker.inputValue(), 'original')
  const detail = page.locator('.usage-cross-accounts')
  assert.match(await detail.innerText(), /3 of 4 attempts confirmed · 51 reported tokens \(partial\)/)
  assert.match(
    await rows.nth(0).innerText(),
    /interrupted.*Ada \(archived\) · Default \(implicit\).*Alpha · low effort.*24 tokens \(partial\) · 500ms turn time \(partial\)/s,
  )
  assert.match(await rows.nth(1).innerText(), /Ben · Studio.*Beta · high effort.*27 tokens · 3s turn time/s)
  assert.match(await rows.nth(2).innerText(), /failed.*Turn unconfirmed · Usage unknown/s)
  assert.match(
    await rows.nth(3).innerText(),
    /Agent unavailable.*Account unknown.*Settings unknown.*Tokens unknown · Turn time unknown/s,
  )
  assert.doesNotMatch(await detail.innerText(), /999|130 tokens|Current/)
  await picker.press('Tab')
  const source = detail.getByRole('button', { name: 'Open task · Review' })
  assert.ok(await source.evaluate((el) => el === document.activeElement))
  await page.keyboard.press('Enter')
  await picker.selectOption('retry')
  assert.equal(await picker.inputValue(), 'retry')
  assert.equal(await rows.count(), 6)
  assert.match(await rows.nth(0).innerText(), /0 tokens/)
  await detail.getByRole('button', { name: 'Next' }).press('Enter')
  assert.equal(await rows.count(), 1)
  assert.match(await rows.first().innerText(), /Attempt 7/)
  await show({ ...project, tasks: [other, first] }, [accounts[0]])
  assert.equal(await picker.inputValue(), 'retry')
  assert.match(await rows.first().innerText(), /Unavailable · work/)
  await source.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.actions), [
    { kind: 'task', id: 'original' },
    { kind: 'task', id: 'retry' },
  ])
  assert.deepEqual(await totals(), before)
  assert.ok(await page.locator('.usage-body').evaluate((el) => el.scrollWidth <= el.clientWidth))
  // Removing the selected task cannot redirect the source button.
  await show({ ...project, tasks: [first] })
  assert.equal(await source.count(), 0)
  await picker.selectOption('original')
  assert.equal(await source.count(), 1)
  await detail.locator('summary').press('Enter')
  assert.equal(await rows.count(), 0)
  await show({ ...project, tasks: [task('single', [start('only', 'ada', 'default', 4, 1)])] })
  assert.equal(await detail.count(), 0)
  assert.deepEqual(errors, [])
})
