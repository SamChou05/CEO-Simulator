import assert from 'node:assert/strict'
import test from 'node:test'
import { resolve } from 'node:path'
import { chromium } from 'playwright'
import { build } from 'vite'

// Mount the real React host and Vite worker without Relay, a checkout or a
// provider. Each test owns the project snapshots and HTTP responses.
async function setup(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (e) {
    if (e.message.includes("Executable doesn't exist")) return t.skip('Install Playwright Chromium')
    throw e
  }
  t.after(() => browser.close())
  const entry = resolve('component-access-fixture.tsx')
  const { output } = await build({
    configFile: false,
    logLevel: 'error',
    esbuild: { jsx: 'automatic' },
    build: { write: false, rollupOptions: { input: entry } },
    plugins: [
      {
        name: 'access-fixture',
        resolveId: (id) => (id === entry ? entry : null),
        load: (id) =>
          id !== entry
            ? null
            : `
      import { createRoot } from 'react-dom/client'
      import { flushSync } from 'react-dom'
      import LiveComponent from './src/design/LiveComponent'
      import { DesignCode, ComponentAccess } from './src/design/DesignCode'
      import './src/design/design.css'
      import './src/workspace-prompt.css'
      import { checkScenarios } from './src/design/scenarios'
      window.simulate=(components)=>checkScenarios(components,new AbortController().signal)
      import { checkComponents } from './src/design/evaluate'
      import './src/style.css'
      import './src/themes.css'
      const root=createRoot(document.querySelector('#root'))
      window.writes=[]
      const context={report(){},refreshSnapshot:async()=>true,data:{},accounts:[{id:'main',name:'Work'}],commit(...args){window.writes.push(args)}}
      window.draw=({component,project,preview})=>flushSync(()=>root.render(component&&
        <LiveComponent component={component} project={project} context={{...context,preview}}/>
      ))
      window.inspect=design=>flushSync(()=>root.render(
        <div className="workspace-prompt">
          <ComponentAccess design={design}/>
          <DesignCode design={design} preview={draft=>window.draft=draft} onEdit={changed=>window.changed=changed} busy={false}/>
        </div>
      ))
      window.probe=({component,project})=>checkComponents([component],project,{},new AbortController().signal)
    `,
      },
    ],
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 568 } })
  const origin = 'https://relay.invalid/'
  const errors = [],
    calls = [],
    origins = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(5000)
  const css = output.find((o) => o.fileName.endsWith('.css')).fileName
  const js = output.find((o) => o.isEntry).fileName
  await page.context().route('**/*', (route) => {
    const url = route.request().url()
    if (url === origin)
      return route.fulfill({
        contentType: 'text/html',
        body:
          '<!doctype html><link rel="stylesheet" href="/' +
          css +
          '"><div id="root"></div><script type="module" src="/' +
          js +
          '"></script>',
      })
    if (url === origin + 'api/component-origin') {
      origins.push(route.request().postDataJSON())
      return route.fulfill({ json: { repo: 'team/example' } })
    }
    if (url === origin + 'api/component-api') {
      calls.push(route.request().postDataJSON())
      return route.fulfill({ json: { result: { text: 'Private API response' } } })
    }
    if (url === origin + 'api/component-action') {
      const body = route.request().postDataJSON()
      calls.push(body)
      const result = {
        createTask: { task: 'task-id', worker: 'a' },
        launchAgent: { worker: 'new-agent' },
        readFile: { path: 'src/index.ts', text: 'Private text', truncated: false },
        gitDiff: { path: '', diff: 'Private diff', truncated: false },
        githubIssues: { repo: 'team/example', items: [], truncated: false },
      }[body.operation.kind]
      return route.fulfill({ json: { result } })
    }
    const asset = output.find((o) => url === origin + o.fileName)
    if (!asset) {
      errors.push(url)
      return route.abort()
    }
    return route.fulfill({
      contentType: url.endsWith('.css') ? 'text/css' : 'text/javascript',
      body: asset.code ?? asset.source,
    })
  })
  t.after(() => assert.deepEqual(errors, []))
  await page.goto(origin)
  const dialog = page.getByRole('dialog', { name: 'Allow component action?' })
  const button = (name, root = page) => root.getByRole('button', { name, exact: true })
  const draw = (component, project = fixture, preview = false) =>
    page.evaluate((input) => window.draw(input), { component, project, preview })
  return {
    page,
    calls,
    origins,
    dialog,
    draw,
    button,
    trigger: () => button('Just see a preview').click(),
    allow: button('Allow once', dialog),
  }
}
const owner = {
  id: 'a',
  name: 'Ari',
  role: 'Engineer',
  accountId: 'main',
  missionVersion: 'V1',
  cwd: '/example/agent',
}
const fixture = {
  name: 'Atlas',
  id: 'p',
  cwd: '/example',
  branch: 'trunk',
  workers: [owner],
  tasks: [],
  issues: [],
}
const task = { kind: 'createTask', worker: 'a', title: 'Change the test\nRun npm test' }
const read = { kind: 'readFile', path: 'src/index.ts' }
function make(operation, condition = 'event&&!event.result') {
  return {
    id: 'tool',
    name: 'Test component',
    location: 'workspace',
    permissions: [operation.kind],
    source: `function render({event,state}){
     if(event?.result){
       const data=event.result.data
       state.message=event.result.ok?data.text||data.task||data.diff||data.repo||data.worker:event.result.error
     }
     const view={type:'row',children:[
      {type:'button',id:'press',text:'Just see a preview'},
      {type:'text',text:state.message||'Ready'}
     ]}
     return {view,state,request:${condition}?${JSON.stringify(operation)}:null}
   }`,
  }
}
test('permission checks, native keyboard consent, stale targets and explicit dispatch', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { page, draw, calls, dialog, trigger, allow, button } = ui
  const component = make(task)
  const probe = (c) => page.evaluate((input) => window.probe(input), { component: c, project: fixture })
  await probe(component)
  await assert.rejects(probe({ ...component, permissions: [] }), /declare/)
  await assert.rejects(probe(make(task, 'true')), /button event/)
  await assert.rejects(probe(make(task, 'event')), /button event/)
  await assert.rejects(probe(make({ ...task, project: 'other' })), /Invalid component operation/)
  await draw(component, fixture, true)
  await trigger()
  await page.locator('.component-receipt').filter({ hasText: 'Keep this design' }).waitFor()
  assert.equal(await dialog.count(), 0)
  await draw(component)
  await trigger()
  await dialog.waitFor()
  const text = await dialog.innerText()
  for (const part of ['Atlas', 'Work', 'Ari', '/example/agent', task.title])
    assert.ok(text.includes(part), text)
  assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth))
  assert.ok(await button('Deny', dialog).evaluate((el) => document.activeElement === el))
  await page.keyboard.press('Escape')
  await page.locator('.cv-text').filter({ hasText: 'Permission denied.' }).waitFor()
  await trigger()
  await allow.evaluate((el) => el.click())
  assert.ok(await dialog.isVisible())
  await draw(component, { ...fixture, workers: [{ ...owner, missionVersion: 'V2' }] })
  await allow.click()
  await page.locator('.component-receipt').filter({ hasText: 'target changed' }).waitFor()
  await trigger()
  await dialog.waitFor()
  await draw(null)
  assert.equal(await dialog.count(), 0)
  assert.deepEqual(calls, [])
  await draw(component)
  await trigger()
  await allow.focus()
  await page.keyboard.press('Enter')
  await page.getByText('task-id', { exact: true }).waitFor()
  assert.equal(calls.length, 1)
  const { key, ...body } = calls[0]
  assert.ok(key)
  assert.deepEqual(body, { project: 'p', operation: task, expectedTaskOwner: 'V1' })
  await trigger()
  await button('Deny', dialog).click()
  await page.getByText('Permission denied.', { exact: true }).first().waitFor()
  assert.equal(calls.length, 1)
})
test('private responses and subsequent edits stay out of stored component data', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { page, draw, trigger, allow, calls, button, dialog } = ui
  await draw(make(read))
  await trigger()
  await dialog.getByText(read.path, { exact: true }).waitFor()
  await allow.click()
  await page.getByText('Private text').waitFor()
  await trigger()
  await button('Deny', dialog).click()
  await page.getByText('Permission denied.', { exact: true }).first().waitFor()
  assert.deepEqual(await page.evaluate(() => window.writes), [])
  assert.equal(calls.length, 1)
})
test('isolated agent review and project reads each need a fresh approval', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { page, draw, trigger, allow, calls, dialog, button, origins } = ui
  const launch = { kind: 'launchAgent', name: 'Casey', role: 'Reviewer' }
  const github = { kind: 'githubIssues' }
  const diff = { kind: 'gitDiff' }
  for (const [operation, project] of [
    [github, { ...fixture, demo: true }],
    [task, { ...fixture, workers: [{ ...owner, provider: 'claude' }] }],
  ]) {
    await draw(make(operation), project)
    await trigger()
    await page.locator('.component-receipt').filter({ hasText: 'unavailable' }).waitFor()
    assert.equal(await dialog.count(), 0)
  }
  await draw(make(launch), { ...fixture, isolated: true })
  await trigger()
  await dialog.getByText(/isolated checkout/).waitFor()
  await dialog.getByText(launch.name, { exact: true }).waitFor()
  await dialog.getByText(launch.role, { exact: true }).waitFor()
  assert.deepEqual(calls, [])
  await allow.click()
  await page.getByText('new-agent').waitFor()
  assert.equal(calls[0].expectedIsolated, true)
  await draw(make(github), fixture, true)
  await trigger()
  await page.locator('.component-receipt').filter({ hasText: 'Keep this design' }).waitFor()
  assert.deepEqual(origins, [])
  await draw(make(github))
  await trigger()
  await dialog.getByText('github.com/team/example', { exact: true }).waitFor()
  await button('Deny', dialog).click()
  await page.locator('.cv-text').filter({ hasText: 'Permission denied.' }).waitFor()
  assert.equal(calls.length, 1)
  assert.deepEqual(origins, [{ project: 'p' }])
  for (const [operation, target, response] of [
    [diff, 'Entire checkout', 'Private diff'],
    [github, 'Read GitHub issues and pull requests', 'team/example'],
  ]) {
    const n = calls.length
    await draw(make(operation))
    await trigger()
    await dialog.getByText(target, { exact: true }).waitFor()
    assert.equal(calls.length, n)
    await allow.click()
    await page.getByText(response).waitFor()
  }
  assert.deepEqual(
    calls.map((c) => c.operation),
    [launch, diff, github],
  )
  assert.deepEqual(origins, [{ project: 'p' }, { project: 'p' }])
  assert.equal(calls[2].expectedRepo, 'team/example')
  assert.equal(new Set(calls.map((c) => c.key)).size, 3)
  assert.doesNotMatch(JSON.stringify(await page.evaluate(() => window.writes)), /Private diff|team\/example/)
})

test('generated steps can create a synthetic agent then assign it work without contacting Relay', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, calls, origins } = app
  const component = {
    name: 'Pair',
    permissions: ['launchAgent', 'createTask'],
    source: `function render({project,event,state}){
     const worker=project.agents.find(a=>a.name==='Iris')?.id
     const view={type:'column',children:[
       {type:'button',text:'Create',id:'add',disabled:!!worker},
       {type:'button',text:'Queue',id:'task',disabled:!worker},
       {type:'text',text:project.tasks.length+' tasks'}
     ]}
     if(!event||event.result)return {state,view}
     return {state,view,request:event.id==='add'?{kind:'launchAgent',name:'Iris',role:'Reviewer'}:{kind:'createTask',worker,title:'Test'}}
   }`,
    checks: [
      { id: 'add', value: 'true', expect: '', operation: 'launchAgent' },
      { id: 'task', value: 'true', expect: '2 tasks', operation: 'createTask' },
    ],
  }
  await page.evaluate((c) => window.simulate([c, c]), component)
  await assert.rejects(
    page.evaluate((c) => window.simulate([c]), {
      ...component,
      source: component.source.replace('worker,title:', "worker:'unknown',title:"),
    }),
    /existing agent/,
  )
  assert.deepEqual(calls, [])
  assert.deepEqual(origins, [])
})

const handler = {
  id: 'project-info',
  description: 'Project summary',
  inputs: [{ name: 'query', type: 'string' }],
  resources: ['gitHistory', 'fileIndex'],
  files: ['src/index.ts'],
  source: 'function handle({input}) {return {data:{text:input.query}}}',
  tests: [{ input: '{"query":"Test"}', expect: '{"text":"Test"}' }],
}
const componentApi = {
  ...make({ kind: 'api', id: handler.id, input: { query: 'Ada' } }),
  apis: [handler],
}
test('generated API consent binds a kept component to its exact handler, resources, input and project', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { page, draw, trigger, dialog, button, allow, calls } = ui
  for (const attempt of [
    { ...componentApi, apis: [] },
    { ...componentApi, apis: [handler, handler] },
    { ...componentApi, apis: [{ ...handler, id: 'different' }] },
    { ...make({ kind: 'api', id: handler.id, input: { query: 3 } }), apis: [handler] },
    { ...make({ kind: 'api', id: handler.id, input: { query: 'Ada', extra: 'field' } }), apis: [handler] },
  ]) {
    await draw(attempt)
    await trigger()
    await page.locator('.live-component [role=alert]').waitFor()
    assert.equal(await dialog.count(), 0)
    assert.deepEqual(calls, [])
  }
  const component = {
    ...componentApi,
    source: `function render({state,event}){
   if(event?.id==='query')state.query=event.value
   if(event?.result)state.response=event.result.ok?event.result.data.text:event.result.error
   const view={type:'column',children:[
     {type:'input',id:'query',value:state.query||'',label:'Search term'},
     {type:'button',text:'Just see a preview',id:'press'},
     {type:'text',text:state.response||'Ready'}
   ]}
   return {state,view,request:event?.id==='press'&&!event.result?{kind:'api',id:'project-info',input:{query:state.query||''}}:null}
 }`,
  }
  await draw(component, fixture, true)
  await trigger()
  await page.locator('.component-receipt').filter({ hasText: 'Keep this design' }).waitFor()
  assert.equal(await dialog.count(), 0)
  await draw(component, { ...fixture, demo: true })
  await trigger()
  await page.locator('.component-receipt').filter({ hasText: 'unavailable' }).waitFor()
  assert.equal(await dialog.count(), 0)
  await draw(component)
  const query = page.getByLabel('Search term')
  await query.fill('Before approval')
  await trigger()
  await dialog.waitFor()
  assert.deepEqual(await page.evaluate(() => window.writes), [])
  for (const detail of [
    'Run a generated API',
    'tool / project-info',
    'Read Git history',
    'Read project file names',
    'src/index.ts',
    'Before approval',
    'Atlas',
    '/example',
  ]) {
    assert.ok((await dialog.innerText()).includes(detail), detail)
  }
  await dialog.getByText('Inspect source').click()
  assert.equal(await dialog.locator('pre').innerText(), handler.source)
  assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await button('Deny', dialog).click()
  await page.locator('.cv-text').filter({ hasText: 'Permission denied.' }).waitFor()
  await trigger()
  await dialog.waitFor()
  // Even an edit that keeps the component id and UI JS intact revokes
  // consent to the previous API implementation.
  const revision = { ...handler, source: handler.source + '\n// revised' }
  const revised = { ...component, apis: [revision] }
  await draw(revised)
  assert.equal(await dialog.count(), 0)
  await trigger()
  await dialog.waitFor()
  await draw(revised, { ...fixture, id: 'p2' })
  assert.equal(await dialog.count(), 0)
  assert.deepEqual(calls, [])
  await query.fill('Actual input')
  await trigger()
  await allow.click()
  await page.getByText('Private API response', { exact: true }).waitFor()
  assert.equal(calls.length, 1)
  const { key, ...body } = calls[0]
  assert.ok(key)
  assert.deepEqual(body, {
    project: 'p2',
    component: 'tool',
    operation: { kind: 'api', id: handler.id, input: { query: 'Actual input' } },
    api: revision,
  })
  await query.fill('changed')
  await trigger()
  await button('Deny', dialog).click()
  await page.locator('.cv-text').filter({ hasText: 'Permission denied.' }).waitFor()
  assert.equal(calls.length, 1)
  assert.deepEqual(await page.evaluate(() => window.writes), [])
})

test('generated storage permissions disclose durable changes and the code editor keeps edits scoped', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { page, draw, trigger, dialog, button, calls } = ui
  const durable = {
    ...handler,
    resources: ['store'],
    files: [],
    source: 'function handle({input}){return {data:{text:input.query},store:input}}',
  }
  const component = { ...componentApi, apis: [durable] }
  await draw(component)
  await trigger()
  await dialog.getByText(/replace saved data/).waitFor()
  await dialog.getByText(/Read and write this API/).waitFor()
  await button('Deny', dialog).click()
  const other = { ...componentApi, id: 'other', name: 'Other' }
  const design = { components: [component, other] }
  await page.evaluate((value) => window.inspect(value), design)
  await page
    .locator('.design-access')
    .getByText(/Read and write this API/)
    .waitFor()
  await page
    .locator('.design-access')
    .getByText(/src\/index.ts/)
    .waitFor()
  await page.locator('.design-code summary').click()
  const code = page.getByLabel('Test component / project-info API source', { exact: true })
  assert.equal(await code.inputValue(), durable.source)
  await code.fill('  ')
  assert.ok(await button('Preview code').isDisabled())
  await button('Revert edits').click()
  assert.equal(await code.inputValue(), durable.source)
  assert.equal(await page.evaluate(() => window.changed), false)
  const next = durable.source + '\n// edited'
  await code.fill(next)
  assert.equal(await page.evaluate(() => window.changed), true)
  await button('Preview code').click()
  assert.deepEqual(await page.evaluate(() => window.draft), {
    components: [{ ...component, apis: [{ ...durable, source: next }] }, other],
  })
  assert.deepEqual(calls, [])
})
