import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

// Keep the panel mounted while another tab changes a delivery. Transport
// acknowledgement and visible snapshots can arrive in either order.
async function mount(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium to test withdrawal')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
      import {createRoot} from 'react-dom/client'
      import {flushSync} from 'react-dom'
      import './src/style.css'
      import './src/workspace.css'
      import './src/themes.css'
      import {defaults} from './src/preferences'
      import {Work} from './src/Work'
      import {Details} from './src/Details'
      const root=createRoot(document.querySelector('.app'))
      window.actions=[]
      const act=(type,data)=>{
        window.actions.push({type,data})
        return new Promise((resolve,reject)=>window.respond=(ok)=>ok?resolve(data.id):reject(Error('Offline')))
      }
      window.show=([p,mode])=>flushSync(()=>root.render(mode==='list'?
        <main><div className="desk-space"><Work p={p} projects={[p]} page="messages" history={{}} ui={{prefs:defaults}}/></div></main>:
        <div className="shade panel-message"><div className="modal">
          <Details p={p} panel={{kind:'message',id:'m'}} act={act} foreground={mode!=='background'}/>
        </div></div>
      ))
      `,
    },
    bundle: true,
    jsx: 'automatic',
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 660 } })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.setContent('<!doctype html><div class="app"></div>')
  for (const file of outputFiles)
    if (file.path.endsWith('.css')) await page.addStyleTag({ content: file.text })
  await page.addScriptTag({ content: outputFiles.find((f) => f.path.endsWith('.js')).text })
  return { page, errors }
}

test('withdraw only the queued delivery that was explicitly reviewed', async (t) => {
  const ui = await mount(t)
  if (!ui) return
  const { page, errors } = ui
  const base = {
    id: 'm',
    kind: 'handoff',
    from: 'a',
    to: 'b',
    task: 'source',
    at: 1234,
    text: 'Migration ready',
    remaining: 'Verify',
    files: 'schema.ts',
    state: 'sent',
    canWithdraw: true,
    withdrawalVersion: 'view-1',
  }
  const task = {
    id: 'source',
    title: 'Prepare API',
    worker: 'a',
    status: 'completed',
    deps: [],
    assignmentVersion: 'one',
  }
  const p = {
    id: 'project',
    name: 'Atlas',
    tasks: [task],
    issues: [],
    events: [],
    notes: [],
    workers: [
      { id: 'a', name: 'Ari', chat: [] },
      { id: 'b', name: 'Bo', queuePaused: true, chat: [] },
    ],
  }
  const show = (change = {}, mode = 'detail', project = p) =>
    page.evaluate((data) => window.show(data), [{ ...project, messages: [{ ...base, ...change }] }, mode])
  const button = (name) => page.getByRole('button', { name, exact: true })
  const ask = button('Withdraw handoff')
  const confirm = button('Confirm withdrawal')
  const actions = () => page.evaluate(() => window.actions)
  const entry = page.locator('.record .receipt')
  await show({}, 'list')
  assert.equal(await entry.innerText(), 'Queued')
  await show()
  await ask.press('Enter')
  const review = page.getByRole('group', { name: 'Review withdrawal' })
  assert.match(
    await review.innerText(),
    /Withdraw this handoff to Bo\?[\s\S]*Prepare API[\s\S]*Active work continues/,
  )
  assert.equal(await button('Keep queued').evaluate((el) => el === document.activeElement), true)
  assert.ok(await confirm.evaluate((el) => el.getBoundingClientRect().right <= innerWidth))
  await button('Keep queued').press('Enter')
  assert.deepEqual(await actions(), [])

  for (const change of [
    () => show({ withdrawalVersion: 'second' }),
    () => show({}, 'detail', { ...p, tasks: [{ ...task, assignmentVersion: 'two' }] }),
    () => show({}, 'background'),
    () => show({ canWithdraw: false, attempt: 'reserved' }),
    () => show({ to: 'a', from: 'b' }),
  ]) {
    await ask.click()
    await change()
    assert.equal(await confirm.count(), 0)
    await show()
    assert.equal(await confirm.count(), 0)
  }
  assert.deepEqual(await actions(), [])
  await ask.click()
  await confirm.press('Enter')
  assert.equal(await button('Withdrawing…').isDisabled(), true)
  assert.deepEqual(await actions(), [
    { type: 'withdrawMessage', data: { id: 'm', expectedVersion: 'view-1' } },
  ])
  await page.evaluate(() => window.respond(false))
  await page.getByText(/Withdrawal was not confirmed/).waitFor()
  assert.equal(await confirm.count(), 0)

  // A late successful ack cannot label a different visible revision.
  await ask.click()
  await confirm.click()
  await show({ withdrawalVersion: 'view-2' })
  await page.evaluate(() => window.respond(true))
  assert.equal(await page.getByText(/Withdrawal saved/).count(), 0)
  await ask.click()
  await confirm.click()
  assert.equal((await actions()).at(-1).data.expectedVersion, 'view-2')
  await page.evaluate(() => window.respond(true))
  await page.getByText(/Withdrawal saved/).waitFor()
  assert.equal(await ask.count(), 0)
  const withdrawn = { dismissed: true, canWithdraw: false, withdrawnAt: 5678 }
  await show(withdrawn)
  assert.match(await page.locator('.rd-body').innerText(), /Withdrawn ·[\s\S]*before delivery to Bo/)
  assert.equal(await page.locator('.rd-track').count(), 0)
  assert.equal(await ask.count(), 0)
  await show(withdrawn, 'list')
  assert.equal(await entry.innerText(), 'Withdrawn')
  await button('Awaiting action').click()
  assert.equal(await entry.count(), 0)

  for (const change of [
    { canWithdraw: false },
    { withdrawalVersion: null },
    { attempt: 'reserved' },
    { failed: true },
    { dismissed: true },
    { replyTo: 'q' },
    { resume: 'request' },
    { kind: 'question' },
    { state: 'received' },
    { state: 'acted' },
  ]) {
    await show(change)
    assert.equal(await page.getByRole('button', { name: /^Withdraw/ }).count(), 0)
  }
  for (const [change, label] of [
    [{ state: 'received' }, 'Received'],
    [{ failed: true }, 'Failed'],
    [{ dismissed: true }, 'Dismissed'],
  ]) {
    await show(change, 'list')
    assert.equal(await entry.innerText(), label)
  }
  await show({ defer: true })
  await button('Dismiss delivery').click()
  await button('Confirm dismissal').click()
  assert.deepEqual((await actions()).at(-1), { type: 'dismissDeferred', data: { id: 'm' } })
  await page.evaluate(() => window.respond(true))
  await show({ kind: 'message' })
  assert.equal(await button('Withdraw message').count(), 1)
  assert.deepEqual(errors, [])
})
