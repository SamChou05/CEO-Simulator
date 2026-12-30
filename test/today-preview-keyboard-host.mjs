// Production Today, workspace storage and preview renderer. Both replies are local fixtures.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const prompt =
  'Build a workspace for weekly launch planning, with a client field, a notes field, and upcoming actions.'
const reply = {
  text: 'I can build a weekly planner for launch reviews with a client field, upcoming actions, and notes for your weekly sync. Review the app brief before sending your request to the designer.',
  kind: 'app',
  name: 'Launch planning',
  instructions: prompt,
  fields: [],
}
const initial = {
  name: 'Launch planner',
  summary: 'Review a client and add notes about upcoming actions.',
  source: `function Workspace({call}){return <main><h1>Launch planner</h1><label>Client<input /></label>
    <button onClick={()=>call('log')}>Log meeting</button></main>}`,
  apis: [
    {
      id: 'log',
      description: 'Log a meeting',
      inputs: [],
      files: [],
      resources: ['store'],
      source: 'function handle(){return {data:{logged:true},store:{logged:true}}}',
      tests: [{ input: '{}', expect: '{"logged":true}' }],
    },
  ],
}

test('Tab reveals Today reply actions and Edit app returns to the preview request', async (t) => {
  const relay = relayServer('today-preview-keyboard', { built: true })
  let browser
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  browser = await chromium.launch({ env: relay.env })
  const page = await browser.newPage({ viewport: { width: 840, height: 560 } })
  page.setDefaultTimeout(8000)
  const requests = []
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (route) => {
    const request = route.request()
    if (request.url() === url + '/api/component-api') {
      errors.push('Unapproved action')
      return route.abort()
    }
    if (request.url() === url + '/api/desks/routine-assist') return route.fulfill({ json: { result: reply } })
    if (request.url() === url + '/api/workspace-design') {
      requests.push(request.postDataJSON())
      const design =
        requests.length === 1
          ? initial
          : {
              ...initial,
              name: 'Launch review',
              source: 'function Workspace(){return <h1>Launch review</h1>}',
            }
      return route.fulfill({ json: { design } })
    }
    if (new URL(request.url()).origin === url) return route.continue()
    errors.push(request.url())
    return route.abort()
  })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const field = (name) => page.getByRole('textbox', { name, exact: true })
  const press = (key) => page.keyboard.press(key)
  async function tabTo(target) {
    await target.waitFor()
    for (let i = 0; i < 40; i++) {
      if (await target.evaluate((el) => el === document.activeElement)) return
      await press('Tab')
    }
    assert.fail('Could not reach ' + target)
  }
  // isVisible alone also passes for a focused control covered by the sticky composer.
  async function focused(target) {
    assert.ok(
      await target.evaluate((el) => {
        const { left, width, top, bottom } = el.getBoundingClientRect()
        const hit = (y) => el.contains(document.elementFromPoint(left + width / 2, y))
        return document.activeElement === el && hit(top + 3) && hit(bottom - 3)
      }),
      'Expected visible keyboard focus on ' + target,
    )
  }
  async function activate(name) {
    await tabTo(button(name).and(page.locator(':enabled')))
    await press('Enter')
  }

  await page.goto(url + '/#start')
  await field('Message Relay').and(page.locator(':focus')).waitFor()
  await page.keyboard.type(prompt)
  await press('Enter')
  await t.test('reply actions stay above the composer', async () => {
    for (const action of ['Review app', 'Edit draft', 'Copy answer']) {
      await tabTo(button(action))
      await focused(button(action))
    }
  })
  await activate('Review app')
  await activate('Continue to designer')
  const request = field('Describe your workspace')
  await request.waitFor()
  assert.equal(await request.inputValue(), prompt)
  await activate('Build preview')
  await activate('View preview')
  await page.getByRole('heading', { name: 'Launch planner' }).waitFor()
  await page.locator('.front-canvas').getByRole('button', { name: 'Log meeting' }).press('Enter')
  await page
    .getByRole('status')
    .filter({ hasText: /Choose “Use this app” before running actions/ })
    .waitFor()
  await activate('Edit app')
  await t.test('revision typing starts in the existing editor and returns to the same draft', async () => {
    await focused(request)
    const change = 'Rename it to Launch review'
    await page.keyboard.type(change)
    await activate('View preview')
    await activate('Edit app')
    await focused(request)
    assert.equal(await request.inputValue(), change)
    await press('Tab')
    await focused(button('Update preview'))
    await press('Enter')
    await page
      .getByRole('region', { name: 'Build a full workspace' })
      .getByText('Launch review', { exact: true })
      .waitFor()
    await activate('View preview')
    await page.getByRole('heading', { name: 'Launch review' }).waitFor()
    assert.deepEqual(
      requests.map((r) => r.request),
      [prompt, change],
    )
    assert.deepEqual(requests[1].previous, initial)
    await activate('Use this app')
    await button('Use built-in view').waitFor()
  })
  assert.deepEqual(errors, [])
})
