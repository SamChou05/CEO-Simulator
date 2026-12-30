// Run with a production build and a disposable SQLite installation. Restore
// hand-authored source from local storage. No provider or HTTP interception.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const counter = {
  id: 'counter',
  name: 'Session counter',
  location: 'workspace',
  source: `function render({space,state,event,project}){
    if (project !== undefined) throw new Error()
    const n=(state.n || 0)+(event?.id==='add'?1:0)
    return {state:{n},view:{type:'button',id:'add',text:space+' sessions '+n}}
  }`,
}
const report = {
  id: 'report',
  name: 'Latest item',
  location: 'abovePrompt',
  permissions: ['api'],
  apis: [
    {
      id: 'latest',
      inputs: [],
      description: 'Find the most recent item in this workspace.',
      resources: ['records'],
      files: [],
      source: `function handle({records}){return {data:{title:records[0]?.title || ''}}}`,
      tests: [{ input: '{}', expect: '{"title":""}' }],
    },
  ],
  checks: [{ id: 'read', value: 'true', operation: 'api', expect: '' }],
  source: `function render({event,state}){
    if(event?.result) state={title:event.result.ok?event.result.data.title:'No permission'}
    const view={type:'column',children:[
      {type:'button',id:'read',text:'Find latest'},
      {type:'text',text:state.title || 'Waiting'}
    ]}
    if(event && !event.result) return {view,state,request:{kind:'api',id:'latest',input:{}}}
    return {view,state}
  }`,
}
const design = {
  name: 'Local dashboard',
  summary: 'Count work sessions and find the most recently saved item.',
  components: [counter, report],
  panels: [],
  rules: [{ target: 'workspace', css: 'background-color:#123456' }],
}

test(
  'desk components preserve local versions and isolate real permissioned reads',
  { timeout: 90000 },
  async (t) => {
    const relay = relayServer('desk-design-runtime', { built: !process.argv.includes('--dev') })
    let browser
    t.after(() => relay.cleanup(browser))
    const url = await relay.start()
    browser = await chromium.launch()
    const page = await browser.newPage({ viewport: { width: 1360, height: 840 } })
    page.setDefaultTimeout(10000)
    const failures = [],
      calls = []
    page.on('pageerror', (e) => failures.push(e.message))
    page.on('request', (r) => {
      if (r.url() === url + '/api/component-api') calls.push(r.postDataJSON())
      if (r.url() === url + '/api/workspace-design') failures.push('Unexpected provider request')
    })
    const button = (name, root = page) => root.getByRole('button', { name, exact: true })
    const click = (name, root) => button(name, root).click()
    const switchTo = (name) => click(name, page.locator('.desk-side'))
    const key = 'relay:interface:v1'
    const saved = (space) => page.evaluate((k) => localStorage.getItem(k), key + (space ? ':' + space : ''))
    await page.goto(url)
    await button('Switch workspace').waitFor()
    await page.evaluate(
      ({ key, design }) => {
        for (const name of ['content', 'operations'])
          localStorage.setItem(key + ':' + name, JSON.stringify({ current: design, previous: null }))
      },
      { key, design },
    )
    await click('Switch workspace')
    await click('Content')
    await click('content sessions 0')
    await button('content sessions 1').waitFor()
    const background = () =>
      page.locator('.desk-stage:visible').evaluate((el) => getComputedStyle(el).backgroundColor)
    assert.equal(await background(), 'rgb(18, 52, 86)')
    await click('New post')
    const title = 'Release notes for the editorial calendar'
    await page.getByRole('textbox', { name: 'Title', exact: true }).fill(title)
    await page.getByRole('textbox', { name: 'Draft', exact: true }).fill('Private editorial changes')
    await click('Save post')
    await page.getByText(title, { exact: true }).waitFor()
    const dialog = page.getByRole('dialog', { name: 'Allow component action?' })
    async function read(name, approve) {
      await click('Find latest')
      await dialog.getByText(name, { exact: true }).waitFor()
      await dialog.getByText(/Read up to 100 active records/).waitFor()
      await click(approve ? 'Allow once' : 'Deny', dialog)
    }
    const report = page.getByRole('region', { name: 'Latest item' })
    await read('Content', false)
    await report.getByText('No permission').waitFor()
    assert.equal(calls.length, 0)
    await read('Content', true)
    await report.getByText(title, { exact: true }).waitFor()
    assert.ok(!(await saved('content')).includes(title))
    await switchTo('Today')
    assert.notEqual(await background(), 'rgb(18, 52, 86)')
    assert.equal(await page.locator('.live-component:visible').count(), 0)
    await switchTo('Operations')
    await button('operations sessions 0').waitFor()
    await read('Operations', true)
    await report.getByText(/API latest · Done/).waitFor()
    assert.equal(await page.getByText(title, { exact: true }).count(), 0)
    assert.deepEqual(
      calls.map((c) => c.space),
      ['content', 'operations'],
    )
    for (const call of calls)
      assert.deepEqual(Object.keys(call).sort(), ['api', 'component', 'key', 'operation', 'space'])
    assert.equal(await saved(), null)
    const initialOperations = await saved('operations')
    await switchTo('Content')
    await button('content sessions 1').waitFor()
    const prompt = page.getByRole('textbox', { name: 'Ask Codex in Content' })
    const controls = page.locator('.workspace-prompt')
    await prompt.fill('/ui')
    await prompt.press('Enter')
    for (const term of ['edits', 'reviews']) {
      const code = controls.locator('.design-code')
      if (!(await code.evaluate((el) => el.open))) await code.locator('summary').click()
      await code
        .getByRole('textbox', { name: 'Session counter source' })
        .fill(counter.source.replace('sessions', term))
      await click('Preview code', controls)
      await click('Keep design', controls)
      await button('content ' + term + ' 0').waitFor({ state: 'attached' })
    }
    const history = controls.locator('.design-history')
    await history.locator('summary').click()
    await button('Restore version', history).nth(1).click()
    await button('content sessions 1').waitFor({ state: 'attached' })
    await relay.restart(page)
    await button('content sessions 1').waitFor()
    assert.equal(await saved('operations'), initialOperations)
    assert.equal(calls.length, 2)
    assert.deepEqual(failures, [])
  },
)
