// Exercise the real TSX compiler, QuickJS renderer, browser and SQLite store.
// Sources are entered in the editor or supplied by scripted offline generation.
import test from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const api = {
  id: 'count',
  description: 'Count sessions',
  inputs: [],
  files: [],
  resources: ['store'],
  source: 'function handle({store}) {const n=(store.n||0)+1;return {data:{n},store:{n}}}',
  tests: [
    { input: '{}', expect: '{"n":1}' },
    { input: '{}', expect: '{"n":2}' },
  ],
}
const source = `function Workspace({call,result}){
 const [name,edit]=React.useState<string>('')
 const [help,show]=React.useReducer(flag=>!flag,false)
 if(help)return <section><h1>Help</h1><button onClick={show}>Back</button></section>
 return <main><button onClick={show}>Help</button><label>Title<input value={name} onChange={e=>edit(e.target.value)}/></label>
 <h1>{name||'Writing'}</h1><button onClick={()=>call('count')}>Log</button>
 <p>{result?.ok?'Total '+result.data.n:result?.error}</p></main>
}`
async function setup(t, profile) {
  const relay = relayServer('tsx', { built: !process.argv.includes('--dev') })
  let browser
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  const viewport = { width: 1280, height: 810 }
  browser = profile ? await chromium.launchPersistentContext(profile, { viewport }) : await chromium.launch()
  const context = profile ? browser : await browser.newContext({ viewport })
  const page = await context.newPage()
  const button = (name, root = page) => root.getByRole('button', { name, exact: true })
  const click = (name, root) => button(name, root).click()
  const errors = [],
    calls = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (r) => {
    if (r.url() === url + '/api/component-api') calls.push(r.postDataJSON())
    if (r.url() === url + '/api/workspace-design') errors.push('Unrequested AI generation')
  })
  page.setDefaultTimeout(15000)
  await page.goto(url)
  await button('Switch workspace').waitFor()
  const canvas = page.locator('.front-canvas')
  async function preview(code) {
    await page.getByLabel('Workspace.tsx').fill(code)
    await click('Preview TSX')
    await click('View preview')
  }
  return { relay, page, canvas, click, button, errors, calls, preview }
}
test('full desk supports fast edits, approved storage, restart, isolation and version recovery', async (t) => {
  const { relay, page, canvas, click, button, errors, calls, preview } = await setup(t)
  await click('Switch workspace')
  await click('Operations')
  await click('Build with Codex')
  await click('Full workspace')
  await click('Frontend code')
  await page.getByLabel('API definitions').fill(JSON.stringify([api]))
  await preview(source)
  await click('Help', canvas)
  await click('Back', canvas)
  const title = 'A fast typing test'
  const field = canvas.getByLabel('Title')
  await field.pressSequentially(title)
  await canvas.getByRole('heading', { name: title }).waitFor()
  assert.equal(await field.inputValue(), title)
  await click('Log', canvas)
  await canvas.getByText('Keep the frontend to use its APIs.').waitFor()
  assert.equal(calls.length, 0)
  await click('Keep frontend')
  const dialog = page.getByRole('dialog', { name: 'Allow component action?' })
  await click('Log', canvas)
  await click('Deny', dialog)
  await canvas.getByText('Permission denied.').waitFor()
  assert.equal(calls.length, 0)
  async function log(n) {
    await click('Log', canvas)
    await click('Allow once', dialog)
    await canvas.getByText('Total ' + n, { exact: true }).waitFor()
    assert.equal(calls.length, n)
    assert.equal(calls.at(-1).space, 'operations')
  }
  await log(1)
  await relay.restart(page)
  await log(2)
  await click('Content', page.locator('.desk-side'))
  await button('New post').waitFor()
  assert.equal(await canvas.count(), 0)
  await click('Operations', page.locator('.desk-side'))
  await click('Edit frontend')
  await click('Frontend code')
  await preview('function Workspace(){return <h1>Revised</h1>}')
  await canvas.getByText('Revised').waitFor()
  await click('Keep frontend')
  await click('Edit frontend')
  await page.getByText('Frontend history (1)').click()
  await click('Preview version')
  await click('View preview')
  await canvas.getByText('Writing').waitFor()
  await click('Keep frontend')
  await log(3)
  await click('Use built-in view')
  await canvas.waitFor({ state: 'detached' })
  assert.deepEqual(errors, [])
})
test('Coding /ui full rejects unsupported output and loops, then installs and recovers', async (t) => {
  const { page, canvas, click, errors, calls, preview } = await setup(t)
  await page.keyboard.press('ControlOrMeta+k')
  const search = page.getByRole('combobox', { name: 'Search workspace' })
  await search.fill('/ui full An accessible editor')
  await search.press('Enter')
  const input = page.getByRole('textbox', { name: 'Describe your workspace' })
  await input.waitFor()
  assert.equal(await input.inputValue(), 'An accessible editor')
  await click('Frontend code')
  for (const [code, message] of [
    ['return <div style={{background:"url(https://example.invalid)"}}/>', 'Unsupported style'],
    ['return <iframe/>', 'supported native HTML'],
    ['while(true){}', 'limits'],
  ]) {
    await page.getByLabel('Workspace.tsx').fill('function Workspace(){' + code + '}')
    await click('Preview TSX')
    await page.locator('.front-editor [role=alert]').filter({ hasText: message }).waitFor()
  }
  await preview('function Workspace(){return <h1>My workbench</h1>}')
  await canvas.getByText('My workbench').waitFor()
  await click('Keep frontend')
  await page.reload()
  await canvas.getByText('My workbench').waitFor()
  await click('Use built-in view')
  await canvas.waitFor({ state: 'detached' })
  assert.deepEqual(calls, [])
  assert.deepEqual(errors, [])
})

// A local button can derive a new value from a previous approved action. The
// later event itself contains no API request. The worker must stay excluded.
async function board(t, profile) {
  const host = await setup(t, profile)
  const { page, click, preview, canvas } = host
  await click('Switch workspace')
  await click('Operations')
  await click('Build with Codex')
  await click('Full workspace')
  await click('Frontend code')
  await page.getByLabel('API definitions').fill(JSON.stringify([api]))
  await preview(`function Workspace({call,result}){
    const [items,append]=React.useReducer((xs,v)=>[...xs,v],[])
    const [count]=React.useState(0)
    return <main>
      <button onClick={()=>append('Task '+(items.length+1))}>New task</button>
      <button onClick={()=>call('count')}>Count</button>
      {result?.ok && <button onClick={()=>append('Derived '+(result.data.n+40))}>Use answer</button>}
      {items.map((text,i)=><p key={i}>{text}</p>)}
    </main>
  }`)
  await click('Keep frontend')
  await click('New task', canvas)
  await canvas.getByText('Task 1').waitFor()
  const sessions = page.getByRole('button', { name: /App sessions/ })
  await sessions.waitFor()
  return { ...host, sessions }
}

test('later changes derived from an approved result stay out of recovery, and resume leaves current work intact', async (t) => {
  const { page, canvas, click, calls, errors, sessions, relay } = await board(t)
  await click('Count', canvas)
  await click('Allow once')
  await click('Use answer', canvas)
  await canvas.getByText('Derived 41').waitFor()
  await page.getByText(/Session saving paused/).waitFor()
  await sessions.click()
  const dialog = page.getByRole('dialog', { name: 'App sessions' })
  assert.equal(await dialog.locator('pre').innerText(), '• Task 1')
  await click('Resume session', dialog)
  await dialog.waitFor({ state: 'hidden' })
  await canvas.getByText('Task 1').waitFor()
  assert.equal(await canvas.getByText('Derived 41').count(), 0)
  await click('Back to open work')
  await canvas.getByText('Derived 41').waitFor()
  await relay.restart(page)
  await sessions.click()
  assert.equal(await dialog.locator('option').count(), 1)
  assert.equal(await dialog.locator('pre').innerText(), '• Task 1')
  await click('Resume session', dialog)
  await dialog.waitFor({ state: 'hidden' })
  await canvas.getByText('Task 1').waitFor()
  await click('Count', canvas)
  await click('Deny')
  assert.equal(calls.length, 1)
  assert.deepEqual(errors, [])
})

test('a revised session in another tab invalidates open removal and preserves new work', async (t) => {
  const { page, canvas, click, sessions } = await board(t)
  const second = await page.context().newPage()
  await second.goto(page.url())
  await second.getByRole('button', { name: /App sessions/ }).click()
  const dialog = second.getByRole('dialog', { name: 'App sessions' })
  await click('Remove this session', dialog)
  await click('New task', canvas)
  await canvas.getByText('Task 2').waitFor()
  await dialog.getByText(/changed in another window/).waitFor()
  assert.ok(await dialog.getByRole('button', { name: 'Delete session' }).isDisabled())
  await click('Close app sessions', dialog)
  await sessions.click()
  const current = page.getByRole('dialog', { name: 'App sessions' })
  assert.equal(await current.locator('pre').innerText(), '• Task 1\n• Task 2')
  await click('Remove this session', current)
  await click('Delete session', current)
  await sessions.waitFor({ state: 'hidden' })
  await canvas.getByText('Task 2').waitFor()
})

test('session storage failure keeps the latest copy available in this tab and preserves the earlier one on disk', async (t) => {
  const { page, canvas, click, sessions } = await board(t)
  const canQuit = () => page.evaluate(() => dispatchEvent(new Event('relay:can-quit', { cancelable: true })))
  assert.equal(await canQuit(), true)
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      if (this.transaction.db.name === 'relay-frontend-sessions') {
        this.transaction.abort()
        return
      }
      return put.apply(this, args)
    }
  })
  await click('New task', canvas)
  await canvas.getByText('Task 2').waitFor()
  await page.getByText(/Some sessions are only in this tab/).waitFor()
  assert.equal(await canQuit(), false)
  await sessions.click()
  const dialog = page.getByRole('dialog', { name: 'App sessions' })
  assert.equal(await dialog.locator('pre').innerText(), '• Task 1\n• Task 2')
  await click('Remove this session', dialog)
  await click('Delete session', dialog)
  await dialog.waitFor({ state: 'hidden' })
  await sessions.click()
  assert.equal(await dialog.locator('pre').innerText(), '• Task 1')
  assert.equal(await canQuit(), true)
})

test('a fresh browser process can recover a local list and keep editing after the host restarts', async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'relay-sessions-'))
  t.after(() => rm(profile, { recursive: true, force: true, maxRetries: 3 }))
  const { page, relay } = await board(t, profile)
  await page.context().close()
  await relay.stop()
  const url = await relay.start()
  const reopened = await chromium.launchPersistentContext(profile, { viewport: { width: 390, height: 830 } })
  try {
    const tab = await reopened.newPage()
    await tab.goto(url)
    await tab.getByRole('button', { name: /App sessions/ }).click()
    const dialog = tab.getByRole('dialog', { name: 'App sessions' })
    assert.equal(await dialog.locator('pre').innerText(), '• Task 1')
    assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await dialog.getByRole('button', { name: 'Show JSON' }).click()
    assert.deepEqual(JSON.parse(await dialog.locator('pre').innerText()), [['Task 1'], 0])
    await dialog.getByRole('button', { name: 'Resume session' }).click()
    await dialog.waitFor({ state: 'hidden' })
    const canvas = tab.locator('.front-canvas')
    await canvas.getByText('Task 1').waitFor()
    await canvas.getByRole('button', { name: 'New task' }).click()
    await canvas.getByText('Task 2').waitFor()
    await tab.getByRole('button', { name: 'App sessions (2)' }).waitFor()
  } finally {
    await reopened.close()
  }
})

test('Coding shares the installed app but isolates sessions between two projects', async (t) => {
  const { page, click, canvas, preview, calls, errors } = await setup(t)
  async function create(name) {
    await page.locator('.side-bottom').getByText('New project').click()
    await page.getByRole('dialog').getByLabel('Project name', { exact: true }).fill(name)
    await click('Create project')
    await page.locator('header h1').filter({ hasText: name }).waitFor()
  }
  await create('Prototype A')
  await page.keyboard.press('ControlOrMeta+k')
  const search = page.getByRole('combobox', { name: 'Search workspace' })
  await search.fill('/ui full A project list')
  await search.press('Enter')
  await click('Frontend code')
  await preview(`function Workspace(){
    const [item,add]=React.useState('')
    return <main><button onClick={()=>add('Review A')}>Add review</button><button onClick={()=>add('Review B')}>Add other</button><p>{item||'Empty project'}</p></main>
  }`)
  await click('Keep frontend')
  await click('Add review', canvas)
  await canvas.getByText('Review A').waitFor()
  const sessions = page.getByRole('button', { name: /App sessions/ })
  await sessions.waitFor()
  await create('Prototype B')
  await canvas.getByText('Empty project').waitFor()
  assert.equal(await sessions.count(), 0)
  await click('Add other', canvas)
  await sessions.click()
  const second = page.getByRole('dialog', { name: 'App sessions' })
  assert.equal(await second.locator('option').count(), 1)
  assert.equal(await second.locator('pre').innerText(), 'Review B')
  await click('Close app sessions', second)
  await page.getByText('Prototype A', { exact: true }).first().click()
  await page.locator('header h1').filter({ hasText: 'Prototype A' }).waitFor()
  await sessions.click()
  const dialog = page.getByRole('dialog', { name: 'App sessions' })
  assert.equal(await dialog.locator('pre').innerText(), 'Review A')
  await click('Resume session', dialog)
  await dialog.waitFor({ state: 'hidden' })
  await canvas.getByText('Review A').waitFor()
  assert.deepEqual(calls, [])
  assert.deepEqual(errors, [])
})

test('typing into an action-filled input never autosaves the result through field drafts, even after a reviewed transfer', async (t) => {
  const { page, click, canvas, preview, calls, errors } = await setup(t)
  await click('Switch workspace')
  await click('Operations')
  await click('Build with Codex')
  await click('Full workspace')
  await click('Frontend code')
  await page.getByLabel('API definitions').fill(JSON.stringify([api]))
  await preview(`function Workspace({call,result}){
    const [note,write]=React.useState('')
    return <main>
      <label>Memo<input value={note} onChange={e=>write(e.target.value)}/></label>
      <button onClick={()=>call('count')}>Count</button>
      {result?.ok && <button onClick={()=>write('Internal ticket '+(50+result.data.n))}>Fill memo</button>}
      <button onClick={()=>write(note+'!')}>Append</button>
      <p>{note}</p>
    </main>
  }`)
  await click('Keep frontend')
  await click('Count', canvas)
  await click('Allow once')
  await click('Fill memo', canvas)
  await canvas.getByText('Internal ticket 51', { exact: true }).waitFor()
  const memo = canvas.getByLabel('Memo')
  await memo.press('End')
  await memo.pressSequentially('x')
  await canvas.getByText('Internal ticket 51x', { exact: true }).waitFor()
  const stored = () =>
    page.evaluate(() => Object.values(localStorage).filter((value) => value.includes('Internal ticket 51')))
  assert.deepEqual(await stored(), [])
  const drafts = page.getByRole('button', { name: /Field drafts/ })
  await drafts.click()
  const box = page.getByRole('dialog', { name: 'Field drafts' })
  await box.getByText('Internal ticket 51x', { exact: true }).waitFor()
  await box.getByText('Review and save all fields').click()
  assert.deepEqual(await stored(), [])
  await click('Save field copy', box)
  await box.getByText(/Field copy saved/).waitFor()
  const kept = await stored()
  assert.equal(kept.length, 1)
  assert.equal(JSON.parse(kept[0]).reviewed, true)
  await click('Close field drafts', box)
  await memo.fill('Internal ticket 51 confidential')
  await canvas.getByText('Internal ticket 51 confidential').waitFor()
  assert.deepEqual(await stored(), kept)
  await page.reload()
  await memo.waitFor()
  await drafts.click()
  await click('Restore fields', box)
  await box.waitFor({ state: 'hidden' })
  await canvas.getByText('Internal ticket 51x', { exact: true }).waitFor()
  await click('Append', canvas)
  await canvas.getByText('Internal ticket 51x!', { exact: true }).waitFor()
  await memo.press('End')
  await memo.pressSequentially('z')
  await canvas.getByText('Internal ticket 51x!z', { exact: true }).waitFor()
  await click('Review session')
  const review = page.getByRole('dialog', { name: 'Review session' })
  assert.deepEqual(JSON.parse(await review.locator('pre').innerText()), ['Internal ticket 51x!z'])
  await click('Cancel', review)
  assert.deepEqual(await stored(), kept)
  assert.equal(await page.getByRole('button', { name: /App sessions/ }).count(), 0)
  assert.equal(calls.length, 1)
  assert.deepEqual(errors, [])
})

test('a pending action cannot expose a session for review and switching the design closes the review without saving', async (t) => {
  const { page, click, canvas, calls, errors } = await board(t)
  const other = await page.context().newPage()
  await other.goto(page.url())
  const useBuiltIn = other.getByRole('button', { name: 'Use built-in view' })
  await useBuiltIn.waitFor()
  await page.bringToFront()
  let complete
  const pending = new Promise((resolve) => {
    complete = resolve
  })
  await page.route('**/api/component-api', async (route) => {
    await pending
    return route.continue()
  })
  await click('Count', canvas)
  const started = page.waitForRequest('**/api/component-api')
  await click('Allow once')
  await started
  try {
    assert.equal(await page.getByRole('button', { name: 'Review session', exact: true }).count(), 0)
  } finally {
    complete()
  }
  await click('Use answer', canvas)
  await canvas.getByText('Derived 41').waitFor()
  await click('Review session')
  const review = page.getByRole('dialog', { name: 'Review session' })
  await review.waitFor()
  assert.ok(
    await review.getByRole('button', { name: 'Cancel' }).evaluate((b) => document.activeElement === b),
  )
  await review.getByRole('button', { name: 'Save local copy' }).evaluate((b) => b.click())
  assert.ok(await review.isVisible())
  await useBuiltIn.click()
  await review.waitFor({ state: 'hidden' })
  await canvas.waitFor({ state: 'detached' })
  const otherSessions = other.getByRole('button', { name: /App sessions/ })
  await click('Build with Codex', other)
  await click('Full workspace', other)
  await click('Use saved frontend', other)
  await otherSessions.click()
  const history = other.getByRole('dialog', { name: 'App sessions' })
  assert.equal(await history.locator('option').count(), 1)
  assert.equal(await history.locator('pre').innerText(), '• Task 1')
  assert.equal(calls.length, 1)
  assert.deepEqual(errors, [])
})

test('an empty volunteer list accepts its first shift when list styling appears on click', async (t) => {
  const { page, canvas, click, preview, errors } = await setup(t)
  await click('Switch workspace')
  await click('Operations')
  await click('Build with Codex')
  await click('Full workspace')
  await click('Frontend code')
  await preview(`function Workspace(){
    const [name,edit]=React.useState('')
    const [shifts,save]=React.useState([])
    return <main>
      <label>Volunteer<input value={name} onChange={e=>edit(e.target.value)}/></label>
      <button onClick={()=>{save([...shifts,name]); edit('')}}>Add shift</button>
      {shifts.length ? <ul style={{listStyle:'none'}}>{shifts.map((shift,i)=><li key={i}>{shift}</li>)}</ul> : <p>No shifts</p>}
    </main>
  }`)
  for (const name of ['Garden team 572', 'Kitchen team 412']) {
    await canvas.getByLabel('Volunteer').fill(name)
    await click('Add shift', canvas)
    await canvas.getByRole('listitem').filter({ hasText: name }).waitFor()
  }
  assert.equal(await canvas.getByRole('listitem').count(), 2)
  assert.deepEqual(errors, [])
})

test('Coding keeps a stale project preview and conversation through recovery, restart and explicit recheck', async (t) => {
  const relay = relayServer('stale-coding-preview', { built: true })
  let context, page
  t.after(() => relay.cleanup(context))
  const url = await relay.start()
  const amber = {
    name: 'Amber desk',
    summary: 'Created the Amber reading list.',
    source: 'function Workspace() { return <h1>Amber reading list</h1> }',
    apis: [api],
  }
  const blue = {
    name: 'Blue desk',
    summary: 'Built the Blue schedule.',
    source: 'function Workspace() { return <h1>Blue schedule</h1> }',
    apis: [],
  }
  const original = 'Give Amber a reading list'
  const other = 'Build a schedule for Blue'
  const followup = '  Group the reading list by topic.\nKeep the book counts.  '
  const pending = 'function Workspace() {\n  return <main'
  const definitions = '[ // unfinished count action\n'
  const requests = [],
    checks = [],
    errors = []
  async function launch() {
    context = await chromium.launchPersistentContext(join(relay.home, 'profile'), {
      viewport: { width: 1200, height: 800 },
    })
    context.setDefaultTimeout(8000)
    await context.route(url + '/api/workspace-design', (route) => {
      const { request } = route.request().postDataJSON()
      requests.push(request)
      if (request !== original && request !== other) return route.abort()
      return route.fulfill({ json: { design: request === original ? amber : blue } })
    })
    context.on('request', (r) => {
      if (r.url() === url + '/api/component-api/test') checks.push(r.postDataJSON())
      if (r.url() === url + '/api/component-api') errors.push('Unexpected action')
    })
    page = context.pages()[0] ?? (await context.newPage())
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(url)
    await button('Switch workspace').waitFor()
  }
  const button = (name) => page.getByRole('button', { name, exact: true })
  const click = (name) => button(name).click()
  const field = (name = 'Describe your workspace') => page.getByRole('textbox', { name, exact: true })
  const saved = () =>
    page
      .getByRole('region', { name: 'Saved designer drafts' })
      .getByText('Saved on this device', { exact: true })
      .waitFor()
  const canvas = (text) => page.locator('.front-canvas').getByText(text, { exact: true }).waitFor()
  async function selectProject(name, create = false) {
    if (create) {
      await page.locator('.side-bottom').getByText('New project').click()
      await page.getByRole('dialog').getByLabel('Project name', { exact: true }).fill(name)
      await click('Create project')
    } else {
      await page.getByText(name, { exact: true }).first().click()
    }
    await page.locator('header h1').filter({ hasText: name }).waitFor()
  }
  async function generate(request) {
    await page.keyboard.press('ControlOrMeta+,')
    await click('Workspace')
    await click('Full workspace')
    assert.equal(await field().inputValue(), '')
    await field().fill(request)
    await click('Build frontend')
    await button('View preview').waitFor()
  }
  async function recover() {
    await click('Resume design draft')
    await button('Revert edits').waitFor()
    await saved()
    assert.equal(await field().inputValue(), followup)
    assert.equal(await field('Workspace.tsx').inputValue(), pending)
    assert.equal(await field('API definitions').inputValue(), definitions)
    assert.equal(await button('View preview').count(), 0)
    await canvas('Blue schedule')
    assert.deepEqual(checks, [{ api }])
  }

  await launch()
  await selectProject('Design A', true)
  await selectProject('Design B', true)
  await selectProject('Design A')
  await generate(original)
  await field().fill(followup)
  await click('Frontend code')
  await field('Workspace.tsx').fill(pending)
  await field('API definitions').fill(definitions)
  await saved()
  await click('View preview')
  await canvas('Amber reading list')

  await selectProject('Design B')
  await generate(other)
  await click('View preview')
  await click('Keep frontend')
  await button('Use built-in view').waitFor()
  await selectProject('Design A')
  await click('Edit frontend')
  await recover()

  // A new browser process cannot restore the original preview from tab memory.
  await context.close()
  await relay.stop()
  assert.equal(await relay.start(), url)
  await launch()
  await selectProject('Design A')
  await canvas('Blue schedule')
  await click('Edit frontend')
  await click('Reopen request')
  await click('Open design draft')
  await recover()
  await click('Revert edits')
  await saved()
  assert.equal(await field('Workspace.tsx').inputValue(), amber.source)
  assert.deepEqual(JSON.parse(await field('API definitions').inputValue()), [api])
  assert.equal(await field().inputValue(), followup)
  await canvas('Blue schedule')
  assert.deepEqual(checks, [{ api }])
  await click('Preview TSX')
  await button('View preview').waitFor()
  assert.deepEqual(checks, [{ api }, { api }])
  const turns = page.getByRole('region', { name: 'Workspace conversation' })
  const expected = ['You ' + original, 'Codex ' + amber.summary]
  assert.deepEqual(await turns.locator('p').allTextContents(), expected)
  assert.equal(await field().inputValue(), followup)
  await click('View preview')
  await canvas('Amber reading list')
  const observer = await context.newPage()
  await observer.goto(url)
  await observer.locator('.front-canvas').getByText('Blue schedule').waitFor()
  await observer.close()
  await click('Keep frontend')
  await button('Use built-in view').waitFor()
  await page.reload()
  await canvas('Amber reading list')
  await click('Edit frontend')
  await turns.waitFor()
  assert.deepEqual(await turns.locator('p').allTextContents(), expected)
  assert.equal(await field().inputValue(), followup)
  assert.deepEqual(requests, [original, other])
  assert.deepEqual(errors, [])
})
