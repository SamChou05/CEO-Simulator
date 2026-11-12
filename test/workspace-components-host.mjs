import assert from 'node:assert/strict'
import test from 'node:test'
import { loopbackHost, button } from './helpers/loopback-host.mjs'

// Actual JavaScript supplied through a scripted loopback provider. Relay has
// no native calculator, accumulator, series or handlers for these event IDs.
const source = `function render({project,state,event}) {
  if ('fetch' in globalThis || 'document' in globalThis || 'localStorage' in globalThis) throw Error()
  const amount = event?.id === 'amount' ? event.value : (state.amount ?? '2')
  const name = event?.id === 'label' ? event.value : (state.name ?? '')
  let points = state.points || []
  if (event?.id === 'record' && Number(amount)>0) points = [...points, Number(amount)].slice(-20)
  if (event?.id === 'clear') points = []
  const total = points.reduce((a,b)=>a+b,0)
  return {state:{points, name, amount},view:{type:'row',css:'gap:16px;padding:4px 8px',children:[
    {type:'column',children:[
      {type:'heading',text:'Focus log'},
      {type:'text',text:total+' min logged',css:'color:#108578;font-weight:600'}
    ]},
    {type:'input',label:'Session',id:'label',value:name},
    {type:'select',label:'Minutes',id:'amount',value:amount,options:['2','5','15','25']},
    {type:'button',id:'record',text:'Log session',css:'background:#137870;color:white;border-radius:10px'},
    {type:'button',id:'clear',text:'Clear log'},
    {type:'chart',variant:'bar',label:'Recent sessions',values:points.length?points:[0],css:'color:#137870'}
  ]}}
}`
const component = { id: 'log', name: 'Focus sessions', location: 'workspace', source }
const design = {
  name: 'Focus desk',
  summary: 'A project-specific focus log and session chart.',
  components: [component],
  panels: [],
  rules: [],
}
const broken = {
  ...design,
  components: [
    {
      ...component,
      location: 'chat',
      source:
        "function render({event}){if(event) while(true){}; return {state:{},view:{type:'button',text:'Stuck',id:'stuck'}}}",
    },
  ],
}
const payload = (body) => JSON.parse(body.input.findLast((x) => x.role === 'user').content[0].text)
const read = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('relay:interface:v1')))

test(
  'installed CLI to browser worker, interaction, repair, source edit and undo',
  { timeout: 60000 },
  async (t) => {
    const { page, requests, errors, actions, current } = await loopbackHost(t, 'code-components', (_, n) =>
      JSON.stringify(n === 2 ? broken : design),
    )
    const click = (name) => button(page, name).click()
    const prior = actions.length
    const app = page.getByRole('region', { name: component.name })
    const label = app.getByLabel('Session', { exact: true })
    const minutes = app.getByLabel('Minutes')
    const logged = (n) => app.getByText(n + ' min logged', { exact: true }).waitFor()
    const prompt = page.getByRole('textbox', { name: 'Describe your workspace' })
    const first = page.getByRole('textbox', { name: 'First assignment', exact: true })
    const settings = async () => {
      await page.keyboard.press('ControlOrMeta+,')
      await click('Workspace')
      await prompt.waitFor()
    }
    await first.fill('/ui Build a focus session log with a chart.')
    await first.press('Enter')
    await page.getByRole('checkbox', { name: /Review and repair/ }).uncheck()
    await click('Generate with Codex')
    await button(page, 'View workspace').waitFor({ timeout: 12000 })
    assert.ok(requests[0].text.format.schema.properties.components)
    await click('View workspace')
    await logged(0)
    await minutes.selectOption('5')
    await label.pressSequentially('private sample')
    await click('Log session')
    await logged(5)
    assert.equal(await label.inputValue(), 'private sample')
    assert.equal(await read(page), null)
    await click('Keep design')
    await page.reload()
    await logged(5)
    assert.equal(await label.inputValue(), 'private sample')
    await minutes.selectOption('15')
    await click('Log session')
    await logged(20)
    await button(app, 'Log session').evaluate((b) => {
      for (let i = 0; i < 6; i++) b.click()
    })
    await logged(110)
    await settings()
    await prompt.fill('Add a chat toggle')
    await click('Refine with Codex')
    await page.getByText(/failed its preview check/).waitFor()
    assert.equal(await prompt.inputValue(), 'Add a chat toggle')
    assert.deepEqual((await read(page)).current, design)
    assert.deepEqual(payload(requests[1]), { previous: design, request: 'Add a chat toggle' })
    assert.doesNotMatch(JSON.stringify(requests), /private sample/)
    await click('Fix with Codex')
    await button(page, 'View workspace').waitFor()
    assert.deepEqual(payload(requests[2]).previous, broken)
    assert.match(payload(requests[2]).request, /failed its preview check/)
    await click('View workspace')
    await logged(110)
    await click('Clear log')
    await logged(0)
    await click('Discard')
    await logged(110)

    await settings()
    await page.locator('.design-code summary').click()
    const editor = page.getByLabel('Focus sessions source')
    assert.equal(await editor.inputValue(), source)
    await editor.fill(source.replace('min logged', 'minutes spent'))
    await click('Preview code')
    await click('View workspace')
    await app.getByText('0 minutes spent').waitFor()
    await click('Keep design')
    assert.equal(requests.length, 3)
    await settings()
    await click('Undo design')
    await click('Close settings')
    await logged(110)
    assert.equal(await label.inputValue(), 'private sample')
    assert.equal(actions.length, prior)
    assert.deepEqual((await current()).workers, [])
    assert.deepEqual(errors, [])
  },
)

test(
  'project isolation, live clock, cross-tab updates and rollback of failed events',
  { timeout: 45000 },
  async (t) => {
    const observer = {
      id: 'clock',
      name: 'Local clock',
      location: 'sidebar',
      source: `function render({project,state,now}){
    if(Object.hasOwn(project,'cwd') || project.agents.some(a=>'chat' in a))throw Error()
    return {state:{tick:now},view:{type:'column',children:[
      {type:'text',text:'Team '+project.agents.length},
      {type:'text',text:'Tick '+now}
    ]}}
   }`,
    }
    const trial = {
      ...design,
      components: [
        {
          ...component,
          source: component.source.replace(
            'const amount',
            "if(event?.value==='trap')throw Error(); const amount",
          ),
        },
        observer,
      ],
    }
    const { page, errors, current } = await loopbackHost(t, 'component-data', () => JSON.stringify(trial))
    const click = (name) => button(page, name).click()
    const first = page.getByRole('textbox', { name: 'First assignment', exact: true })
    const log = page.getByRole('region', { name: component.name })
    await first.fill('/ui Add a session tracker and clock')
    await first.press('Enter')
    await page.getByRole('checkbox', { name: /Review and repair/ }).uncheck()
    await click('Generate with Codex')
    await click('View workspace')
    await click('Log session')
    await log.getByText('2 min logged').waitFor()
    await log.getByLabel('Session', { exact: true }).fill('trap')
    await log.getByRole('alert').waitFor()
    assert.ok(await button(page, 'Keep design').isDisabled())
    await button(log, 'Retry').click()
    await log.getByText('2 min logged').waitFor()
    await click('Keep design')
    const saved = await read(page)
    const clock = page.getByText(/^Tick /)
    const start = await clock.innerText()
    await page.getByText(start, { exact: true }).waitFor({ state: 'hidden' })
    assert.deepEqual(await read(page), saved)
    const project = await current()
    await page.locator('.project-name').filter({ hasText: 'Demo' }).click()
    await log.getByText('0 min logged').waitFor()
    await page.getByText(/^Team [1-9]/).waitFor()
    await click('Log session')
    await click('Log session')
    await log.getByText('4 min logged').waitFor()
    await page.locator('.project-name').filter({ hasText: project.name }).click()
    await log.getByText('2 min logged').waitFor()
    await page.getByText('Team 0', { exact: true }).waitFor()
    const second = await page.context().newPage()
    second.setDefaultTimeout(6000)
    await second.goto(page.url())
    await second.getByText('2 min logged').waitFor()
    await button(second, 'Log session').click()
    await log.getByText('4 min logged').waitFor()
    const editor = async () => {
      await page.keyboard.press('ControlOrMeta+,')
      await click('Workspace')
      await page.locator('.design-code summary').click()
      return page.getByLabel('Focus sessions source')
    }
    const code = await editor()
    await code.fill('function render(){return 1}')
    await click('Preview code')
    await page.getByText(/failed its preview check/).waitFor()
    await click('Fix with Codex')
    await button(page, 'View workspace').waitFor()
    await click('Discard')
    await click('Close settings')
    await log.getByText('4 min logged').waitFor()
    assert.deepEqual(errors, [])
  },
)

test(
  'automatic repair replays the failing step and reviews synthetic layouts before preview',
  { timeout: 60000 },
  async (t) => {
    const log = (expect) => ({
      ...design,
      components: [
        { ...component, permissions: [], checks: [{ id: 'record', value: 'true', operation: '', expect }] },
      ],
    })
    const { page, requests, errors, current } = await loopbackHost(t, 'component-auto', (_, n) =>
      JSON.stringify(
        n === 1 ? log('99 min logged') : n === 2 ? log('2 min logged') : { approved: true, feedback: '' },
      ),
    )
    const first = page.getByRole('textbox', { name: 'First assignment', exact: true })
    await first.fill('/ui Create a focus log')
    await first.press('Enter')
    await button(page, 'Generate with Codex').click()
    await button(page, 'View workspace').waitFor({ timeout: 24000 })
    assert.equal(requests.length, 3)
    assert.deepEqual(payload(requests[1]).previous, log('99 min logged'))
    assert.match(payload(requests[1]).request, /interaction check 1/)
    assert.deepEqual(payload(requests[2]).previous, log('2 min logged'))
    assert.deepEqual(requests[2].text.format.schema.required, ['approved', 'feedback'])
    const images = (req) =>
      req.input.findLast((item) => item.role === 'user').content.filter((item) => item.type === 'input_image')
    assert.equal(images(requests[0]).length, 1)
    assert.equal(images(requests[2]).length, 2)
    assert.equal(JSON.stringify(requests).includes((await current()).cwd), false)
    await button(page, 'View workspace').click()
    await page.getByText('0 min logged').waitFor()
    assert.equal(await read(page), null)
    assert.deepEqual(errors, [])
  },
)

test(
  'review feedback and invalid model output are bounded to three turns with no automatic save',
  { timeout: 60000 },
  async (t) => {
    const { page, requests } = await loopbackHost(t, 'component-reject', (_, n) =>
      JSON.stringify(
        n === 2 ? { approved: false, feedback: 'Fix the chart' } : n === 3 ? { ...design, name: '' } : design,
      ),
    )
    const first = page.getByRole('textbox', { name: 'First assignment', exact: true })
    await first.fill('/ui Add a focus chart')
    await first.press('Enter')
    await button(page, 'Generate with Codex').click()
    await page.getByText(/unsupported design/).waitFor({ timeout: 24000 })
    assert.equal(requests.length, 3)
    assert.match(payload(requests[2]).request, /Fix the chart/)
    assert.equal(await read(page), null)
  },
)

test(
  'a generated assignment can follow agent creation before the live stream delivers the new roster',
  { timeout: 40000 },
  async (t) => {
    const agent = {
      ...component,
      permissions: ['launchAgent', 'createTask'],
      source: `function render({project,event,state}){
     let request=null
     if(event?.result?.ok)state.owner=event.result.data.worker
     if(event&&!event.result){
       request=event.id==='new'?{kind:'launchAgent',name:'Iris',role:'Reviewer'}:{kind:'createTask',title:'Check notes',worker:state.owner}
     }
     const view={type:'row',children:[
       {type:'button',id:'new',text:'New reviewer'},
       {type:'button',id:'queue',text:'Assign notes',disabled:!state.owner},
       {type:'text',text:'Assigned tasks '+project.tasks.length}
     ]}
     return {view,state,request}
   }`,
      checks: [
        { id: 'new', value: 'true', operation: 'launchAgent', expect: '' },
        { id: 'queue', value: 'true', operation: 'createTask', expect: 'Assigned tasks 2' },
      ],
    }
    const { page, current, errors } = await loopbackHost(t, 'component-agents', () =>
      JSON.stringify({ ...design, components: [agent] }),
    )
    const project = (await current()).id
    const response = await page.request.post(new URL('/api/action', page.url()).href, {
      data: { project, key: 'paused-test', type: 'pause', paused: true, expectedRevision: 0 },
    })
    assert.ok(response.ok(), await response.text())
    // Deliver only the initial snapshot. Subsequent writes must update the
    // workspace through the normal snapshot endpoint even with delayed SSE.
    await page.addInitScript(() => {
      const Native = window.EventSource
      window.EventSource = class extends Native {
        constructor(...args) {
          super(...args)
          let received = false
          this.addEventListener('message', (event) => {
            if (received) event.stopImmediatePropagation()
            received = true
          })
        }
      }
    })
    await page.reload()
    const first = page.getByRole('textbox', { name: 'First assignment', exact: true })
    await first.fill('/ui Build reviewer controls')
    await first.press('Enter')
    await page.getByRole('checkbox', { name: /Review and repair/ }).uncheck()
    await button(page, 'Generate with Codex').click()
    await button(page, 'View workspace').click()
    await button(page, 'Keep design').click()
    const dialog = page.getByRole('dialog', { name: 'Allow component action?' })
    await button(page, 'New reviewer').click()
    await button(dialog, 'Allow once').click()
    await button(page, 'Assign notes').click()
    await dialog.getByText('Check notes', { exact: true }).waitFor()
    await button(dialog, 'Allow once').click()
    await page.getByText('Assigned tasks 1', { exact: true }).waitFor()
    const p = await current()
    assert.equal(p.workers.length, 1)
    assert.equal(p.tasks.length, 1)
    assert.equal(p.tasks[0].worker, p.workers[0].id)
    assert.equal(p.tasks[0].status, 'queued')
    assert.deepEqual(errors, [])
  },
)

test(
  'an unsupported design is regenerated without passing invalid code back to the model',
  { timeout: 40000 },
  async (t) => {
    const { page, requests } = await loopbackHost(t, 'component-unsupported', (_, n) =>
      JSON.stringify(
        n === 1
          ? {
              ...design,
              components: [{ ...component, source: 'invalid-output-only', permissions: ['shell'] }],
            }
          : n === 2
            ? design
            : { approved: true, feedback: '' },
      ),
    )
    const first = page.getByRole('textbox', { name: 'First assignment', exact: true })
    await first.fill('/ui Make a focus log')
    await first.press('Enter')
    await button(page, 'Generate with Codex').click()
    await button(page, 'View workspace').waitFor({ timeout: 24000 })
    assert.equal(requests.length, 3)
    assert.match(payload(requests[1]).request, /valid compact design/)
    assert.equal(payload(requests[1]).previous, null)
    assert.equal(JSON.stringify(requests[1]).includes('invalid-output-only'), false)
    await page.getByText(/Local checks and Codex review passed/).waitFor()
    assert.equal(await read(page), null)
  },
)

test(
  'a generated server handler is repaired, approved once per call and persisted through a host restart',
  { timeout: 60000 },
  async (t) => {
    const buildApi = (source) => ({
      ...design,
      components: [
        {
          ...component,
          id: 'ledger',
          name: 'Review points',
          permissions: ['api'],
          source: `function render({event,state}){
      let request=null
      if(event?.result)state.message=event.result.ok?'Score '+event.result.data.score:event.result.error
      else if(event?.id==='log')request={kind:'api',id:'award',input:{points:7}}
      return {state,request,view:{type:'row',children:[{type:'text',text:state.message||'New score'},{type:'button',text:'Award points',id:'log'}]}}
    }`,
          apis: [
            {
              id: 'award',
              description: 'Award points on the host',
              inputs: [{ name: 'points', type: 'number' }],
              resources: ['store'],
              files: [],
              source,
              tests: [{ input: '{"points":2}', expect: '{"score":2}' }],
            },
          ],
          checks: [
            { id: 'log', value: 'true', expect: 'Score 7', operation: 'api' },
            { id: 'log', value: 'true', expect: 'Score 14', operation: 'api' },
          ],
        },
      ],
    })
    const bad = buildApi('function handle(){return {data:{score:0}}}')
    const good = buildApi(
      'function handle({store,input}){const score=(store.score||0)+input.points;return {data:{score},store:{score}}}',
    )
    const { relay, page, requests, errors } = await loopbackHost(t, 'generated-api', (_, n) =>
      JSON.stringify(n === 1 ? bad : n === 2 ? good : { approved: true, feedback: '' }),
    )
    const live = []
    page.on('request', (r) => {
      if (r.url().endsWith('/api/component-api')) live.push(r.postDataJSON())
    })
    const first = page.getByRole('textbox', { name: 'First assignment', exact: true })
    await first.fill('/ui Store review points on the server')
    await first.press('Enter')
    await button(page, 'Generate with Codex').click()
    await button(page, 'View workspace').click({ timeout: 20000 })
    assert.equal(requests.length, 3)
    assert.match(payload(requests[1]).request, /Handler test 1/)
    assert.deepEqual(payload(requests[1]).previous, bad)
    const region = page.getByRole('region', { name: 'Review points' })
    await button(region, 'Award points').click()
    await region.locator('.component-receipt').filter({ hasText: 'Keep this design' }).waitFor()
    await button(page, 'Keep design').click()
    const consent = page.getByRole('dialog', { name: 'Allow component action?' })
    await button(region, 'Award points').click()
    await consent.getByText('ledger / award').waitFor()
    await button(consent, 'Deny').click()
    await region.locator('.component-receipt').filter({ hasText: 'Permission denied' }).waitFor()
    assert.deepEqual(live, [])
    const award = async (n) => {
      await button(region, 'Award points').click()
      await button(consent, 'Allow once').click()
      await region.getByText('Score ' + n, { exact: true }).waitFor()
      assert.deepEqual((await read(page)).data, {})
    }
    await award(7)
    await relay.restart(page)
    await award(14)
    assert.equal(live.length, 2)
    assert.deepEqual(live[0].api, good.components[0].apis[0])
    assert.notEqual(live[0].key, live[1].key)
    await page.keyboard.press('ControlOrMeta+,')
    await button(page, 'Workspace').click()
    await button(page, 'Undo design').click()
    await button(page, 'Close settings').click()
    assert.equal(await region.count(), 0)
    assert.equal(requests.length, 3)
    assert.deepEqual(errors, [])
  },
)
