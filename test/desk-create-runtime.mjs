// Offline browser trial against a disposable Relay host and its real SQLite database.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const post = {
  title: 'Publish the spring release notes',
  body: 'Achievements\n\nOpen questions',
  label: 'Newsletter',
  date: '2028-02-29',
  stage: 'scheduled',
}
const task = {
  title: 'Check attendance',
  body: 'Confirm the guest list',
  label: 'Events',
  date: '',
  stage: 'todo',
}

function createApi(input) {
  return {
    id: 'save-record',
    description: 'Save one record with the reviewed values.',
    resources: ['createRecord'],
    files: [],
    inputs: Object.keys(input).map((name) => ({ name, type: 'string' })),
    source: 'function handle({input}) { return {data:{title:input.title}} }',
    tests: [{ input: JSON.stringify(input), expect: JSON.stringify({ title: input.title }) }],
  }
}

function contentDesign() {
  return {
    name: 'Editorial controls',
    summary: 'Review and save one post from a generated control.',
    rules: [],
    panels: [],
    components: [
      {
        id: 'save-post',
        name: 'Editorial controls',
        location: 'abovePrompt',
        permissions: ['api'],
        apis: [createApi(post)],
        checks: [{ id: 'save', value: 'true', operation: 'api', expect: '' }],
        source: `function render({event}) {
          const view={type:'column',children:[
            {type:'button',id:'save',text:'Review post'},
            {type:'text',text:event?.result ? (event.result.ok ? 'Post saved' : event.result.error) : 'Ready'}
          ]}
          if (event?.id==='save' && !event.result)
            return {state:{},view,request:{kind:'api',id:'save-record',input:${JSON.stringify(post)}}}
          return {state:{},view}
        }`,
      },
    ],
  }
}

function operationsFrontend() {
  return {
    id: 'frontend-' + randomUUID(),
    enabled: true,
    versions: [
      {
        stamp: Date.now(),
        app: {
          name: 'Task controls',
          summary: 'Review and save one task from a generated frontend.',
          apis: [createApi(task)],
          source: `function Workspace({call,result}) {
            return <section>
              <button onClick={() => call('save-record', ${JSON.stringify(task)})}>Review task</button>
              <p>{result ? (result.ok ? 'Task saved' : result.error) : 'Ready'}</p>
            </section>
          }`,
        },
      },
    ],
  }
}

test(
  'trusted browser review gates real workspace creates and discards stale reviews',
  { timeout: 90000 },
  async (t) => {
    const relay = relayServer('desk-create-runtime', { built: true })
    let browser
    t.after(() => relay.cleanup(browser))
    const url = await relay.start()
    browser = await chromium.launch()
    const context = await browser.newContext({ viewport: { width: 1360, height: 840 } })
    context.setDefaultTimeout(15000)
    const page = await context.newPage()
    const calls = []
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('request', (request) => {
      if (request.url() === url + '/api/component-api') calls.push(request.postDataJSON())
    })
    const button = (name, root = page) => root.getByRole('button', { name, exact: true })
    const switchTo = (name, window = page) => button(name, window.locator('.desk-side')).click()
    const dialog = page.getByRole('dialog', { name: 'Allow component action?' })
    const designKey = 'relay:interface:v1:content'
    const design = contentDesign()
    const desks = async () => {
      const response = await fetch(url + '/api/desks')
      assert.ok(response.ok)
      return response.json()
    }
    const replay = (body) =>
      fetch(url + '/api/component-api', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: url },
        body: JSON.stringify(body),
      })
    const assertField = async (name, value) => {
      const detail = dialog.locator('dt').filter({ hasText: new RegExp('^' + name + '$') })
      assert.equal(await detail.locator('..').locator('dd').textContent(), value)
    }

    await page.goto(url)
    await button('Switch workspace').waitFor()
    await page.evaluate(
      ({ designKey, design, frontend }) => {
        localStorage.setItem(designKey, JSON.stringify({ current: design }))
        localStorage.setItem('relay:frontend:1:operations', JSON.stringify(frontend))
      },
      { designKey, design, frontend: operationsFrontend() },
    )
    await button('Switch workspace').click()
    await button('Content').click()
    await button('Review post').click()
    await dialog.getByText('Create a workspace record').waitFor()
    await assertField('Workspace', 'Content')
    await assertField('Title', JSON.stringify(post.title))
    await assertField('Draft', JSON.stringify(post.body))
    await assertField('Channel', JSON.stringify(post.label))
    await assertField('Stage', JSON.stringify(post.stage))
    await assertField('Publish date', JSON.stringify(post.date))
    await button('Allow once', dialog).dispatchEvent('click')
    assert.equal(await dialog.isVisible(), true)
    await button('Deny', dialog).click()
    await page.getByText('Permission denied.', { exact: true }).first().waitFor()
    assert.equal(calls.length, 0)
    assert.equal((await desks()).revision, 0)

    const peer = await context.newPage()
    await peer.goto(url)
    await peer.getByRole('region', { name: 'Editorial board' }).waitFor()
    await page.bringToFront()
    await button('Review post').click()
    await dialog.waitFor()
    const replacement = structuredClone(design)
    replacement.components[0].source = replacement.components[0].source.replace(
      'Review post',
      'Review revised post',
    )
    await peer.evaluate(
      ({ designKey, replacement }) =>
        localStorage.setItem(designKey, JSON.stringify({ current: replacement })),
      { designKey, replacement },
    )
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(calls.length, 0)
    assert.equal((await desks()).revision, 0)

    await button('Review revised post').click()
    await button('Allow once', dialog).click()
    await page.getByText('Post saved', { exact: true }).waitFor()
    await peer.getByRole('region', { name: 'Scheduled' }).getByText(post.title, { exact: true }).waitFor()
    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0].operation.input, post)
    const created = await desks()
    assert.equal(created.revision, 1)
    assert.equal(created.content.length, 1)
    assert.deepEqual(created.operations, [])
    const { id, revision, updatedAt, ...savedPost } = created.content[0]
    assert.match(id, /^[\da-f-]{36}$/)
    assert.equal(revision, 1)
    assert.ok(updatedAt > 0)
    assert.deepEqual(savedPost, { ...post, archived: false })
    const repeated = await replay(calls[0])
    assert.ok(repeated.ok)
    assert.deepEqual(await repeated.json(), { result: { title: post.title } })
    const redirected = await replay({
      ...calls[0],
      space: 'operations',
      operation: { ...calls[0].operation, input: task },
    })
    assert.equal(redirected.ok, false)
    assert.match((await redirected.json()).error, /different record creation/)
    assert.deepEqual(await desks(), created)

    await switchTo('Operations')
    await button('Review task').click()
    await assertField('Workspace', 'Operations')
    await assertField('Notes', JSON.stringify(task.body))
    await assertField('Owner', JSON.stringify(task.label))
    await assertField('Due date', JSON.stringify(task.date))
    await button('Allow once', dialog).click()
    await page.getByText('Task saved', { exact: true }).waitFor()
    const result = await desks()
    assert.equal(result.revision, 2)
    assert.deepEqual(result.content, created.content)
    assert.deepEqual(
      result.operations.map(({ id, updatedAt, ...record }) => record),
      [{ ...task, revision: 1, archived: false }],
    )
    assert.deepEqual(
      calls.map((call) => call.space),
      ['content', 'operations'],
    )
    assert.deepEqual(errors, [])
  },
)
