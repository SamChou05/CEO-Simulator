import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { integrationService } from '../server/integrations/service.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const origin = 'https://relay.invalid'
const button = (page, name) => page.getByRole('button', { name, exact: true })
const tools = [
  {
    name: 'find_issues',
    description: 'Search the team backlog.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keywords. Docs at https://docs.invalid/search' },
        limit: { type: 'integer', minimum: 1 },
        closed: { type: 'boolean' },
        team: { type: 'string', enum: ['Mobile', 'Desktop'] },
      },
      required: ['query', 'closed'],
    },
  },
  {
    name: 'lookup',
    description: 'Read a collection.',
    inputSchema: { type: 'object', properties: { filters: { type: 'object' } }, required: ['filters'] },
  },
  { name: 'disabled', inputSchema: { type: 'object' } },
].map((item) => ({ ...item, annotations: { readOnlyHint: true } }))

async function bundle() {
  const { outputFiles } = await build({
    absWorkingDir: root,
    bundle: true,
    write: false,
    jsx: 'automatic',
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
    stdin: {
      loader: 'tsx',
      resolveDir: root,
      contents: `
        import { createRoot } from 'react-dom/client'
        import './src/style.css'
        import './src/themes.css'
        import Tool from './src/panes/Tool'
        import { captureTool } from './src/panes/toolSources'
        window.capture = () => captureTool('backlog-tab', 'connected')
        const root = createRoot(document.getElementById('root'))
        window.show = space => root.render(
          <Tool space={space} tab={{ id:'backlog-tab', title:'Connected app', kind:'connected' }}
            content={{ tab:'backlog-tab', revision:0, url:'', text:'', messages:[] }}
            change={() => {}} navigate={() => {}} />
        )
        window.show('content')
      `,
    },
  })
  return outputFiles
}

// Use production permissions, tool checks, output filtering and receipts. The
// browser boundary is intercepted and the service's MCP transport is offline.
test('connected app read tools in an isolated desktop pane', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for connected app checks')
  }
  t.after(() => browser.close())
  const files = await bundle()

  async function setup(t) {
    const db = new DatabaseSync(':memory:')
    const context = await browser.newContext({ offline: true })
    const errors = []
    const requests = []
    const calls = []
    const mock = {
      reply: () => '<script>window.ran=true</script>\nRelease 4 is due Friday.',
      failList: false,
    }
    t.after(async () => {
      await context.close()
      db.close()
      assert.deepEqual(errors, [])
    })
    const service = integrationService(db, {
      open: async () => ({
        list: async () => tools,
        call: async (name, args) => {
          calls.push({ name, arguments: args })
          return { content: [{ type: 'text', text: await mock.reply() }] }
        },
      }),
    })
    const request = (body) => service.request({ space: 'content', ...body })
    const {
      connections: [app],
    } = await request({
      action: 'connect',
      name: 'Backlog',
      url: 'https://tools.example.com/mcp',
      token: 'test-only-credential',
    })
    const {
      connections: [grant],
    } = await request({
      action: 'permissions',
      id: app.id,
      revision: app.revision,
      enabled: ['find_issues', 'lookup'],
    })
    await context.route('**/*', async (route) => {
      const req = route.request()
      if (req.url() === origin + '/')
        return route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><div id="root" data-tool-slot="backlog-tab" style="width:290px;height:440px"></div>',
        })
      if (req.url() !== origin + '/api/desks/integrations' || req.method() !== 'POST') {
        errors.push(req.url())
        return route.abort()
      }
      const body = req.postDataJSON()
      requests.push(body)
      if (body.action === 'list' && mock.failList) return route.abort()
      try {
        const result = await service.request(body)
        return route.fulfill({ json: { result } })
      } catch (error) {
        if (!error.status) errors.push(error.message)
        return route.fulfill({ status: error.status ?? 500, json: { error: error.message } })
      }
    })
    const page = await context.newPage()
    page.on('pageerror', (error) => errors.push(error.message))
    page.setDefaultTimeout(5000)
    await page.goto(origin)
    await page.addStyleTag({ content: files.find((file) => file.path.endsWith('.css')).text })
    await page.addScriptTag({ content: files.find((file) => file.path.endsWith('.js')).text })
    const query = page.getByLabel('query')
    const run = button(page, 'Run read tool')
    const source = page.locator('[data-pane-source]')
    const fill = async () => {
      await query.fill('Release 4')
      await page.getByLabel('closed').selectOption('false')
    }
    return { page, requests, calls, mock, service, request, grant, query, run, source, fill }
  }

  await t.test(
    'opening is local, keyboard review matches the call and only plain results become shareable',
    async (t) => {
      const { page, requests, calls, service, grant, query, run, source, fill } = await setup(t)
      const address = page.getByLabel('App URL')
      await address.fill('https://example.invalid/unsaved')
      assert.deepEqual(requests, [])
      await button(page, 'Read from app').press('Enter')
      await query.waitFor()
      assert.equal(
        await page.getByRole('combobox', { name: 'Read tool', exact: true }).locator('option').count(),
        2,
      )
      assert.equal(await run.isDisabled(), true)
      assert.equal(await page.getByText(/docs.invalid/).count(), 0)
      await fill()
      await page.getByLabel('limit').fill('2.5')
      assert.equal(await run.isDisabled(), true)
      await page.getByLabel('limit').fill('4')
      await page.getByLabel('team').selectOption('Desktop')
      await query.press('Enter')
      assert.deepEqual(requests, [{ space: 'content', action: 'list' }])
      assert.equal(await page.evaluate(() => window.capture()), undefined)
      const preview = JSON.parse(await page.locator('.mcp-preview pre').innerText())
      assert.deepEqual(preview, {
        name: 'find_issues',
        arguments: { query: 'Release 4', limit: 4, closed: false, team: 'Desktop' },
      })
      assert.equal(await source.count(), 0)
      await run.press('Space')
      await source.waitFor()
      assert.deepEqual(calls, [preview])
      assert.deepEqual(requests[1], {
        space: 'content',
        action: 'call',
        id: grant.id,
        revision: grant.revision,
        tool: preview.name,
        args: preview.arguments,
      })
      const receipt = await source.getAttribute('data-pane-owner')
      const text = await source.textContent()
      assert.equal(text, '<script>window.ran=true</script>\nRelease 4 is due Friday.')
      assert.equal(await source.getAttribute('data-pane-source'), text)
      assert.equal(await source.getAttribute('tabindex'), '-1')
      assert.equal(await page.evaluate(() => window.ran), undefined)
      const snapshot = await page.evaluate(() => window.capture())
      assert.equal(snapshot.text, text)
      assert.equal(snapshot.receipt, receipt)
      assert.ok(service.verify('content', receipt, text))
      assert.ok(!service.verify('operations', receipt, text))
      assert.equal(
        await page.locator('.mcp-connected').evaluate((el) => el.scrollWidth > el.clientWidth),
        false,
      )
      await query.fill('Unsent change')
      assert.equal(await source.count(), 0)
      const listed = page.waitForResponse((response) => response.url().endsWith('/api/desks/integrations'))
      await button(page, 'Refresh tools').click()
      await listed
      assert.equal(await query.inputValue(), 'Unsent change')
      await button(page, 'Hide tools').click()
      assert.equal(await address.inputValue(), 'https://example.invalid/unsaved')
      await button(page, 'Integrations').press('Enter')
      await page.getByRole('dialog', { name: 'Integrations' }).waitFor()
      await page.keyboard.press('Escape')
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
      assert.equal(await address.inputValue(), 'https://example.invalid/unsaved')
      assert.equal(calls.length, 1)
    },
  )

  await t.test(
    'failed lists retry, JSON is validated locally and sensitive reads stay out of the pane',
    async (t) => {
      const { page, run, mock, calls, source } = await setup(t)
      mock.failList = true
      await button(page, 'Read from app').click()
      await page.getByRole('alert').waitFor()
      mock.failList = false
      await button(page, 'Refresh tools').click()
      await page
        .getByRole('combobox', { name: 'Read tool', exact: true })
        .selectOption({ label: 'Backlog · lookup' })
      const input = page.getByLabel('Inputs (JSON)')
      for (const invalid of [
        '{',
        '[]',
        '{}',
        '{"filters":{"secret":"private"}}',
        '{"filters":"https://private.invalid/"}',
      ]) {
        await input.fill(invalid)
        assert.equal(await run.isDisabled(), true)
      }
      assert.deepEqual(calls, [])
      const args = { filters: { ids: [1, 5], urgent: true } }
      await input.fill(JSON.stringify(args))
      mock.reply = () => 'The value is test-only-credential'
      await run.click()
      await page.getByText(/Relay hid a potentially sensitive result/).waitFor()
      assert.equal(await page.getByText(/test-only-credential/).count(), 0)
      assert.equal(await source.count(), 0)
      mock.reply = () => 'Two matches'
      await run.click()
      await source.waitFor()
      assert.deepEqual(calls, Array(2).fill({ name: 'lookup', arguments: args }))
      await page.evaluate(() => window.show('operations'))
      await button(page, 'Read from app').click()
      await page.getByText(/No read tools enabled/).waitFor()
      assert.equal(await source.count(), 0)
      assert.equal(await page.getByLabel('Inputs (JSON)').count(), 0)
    },
  )

  await t.test(
    'cancel ignores late results and revoked grants clear the source even across windows',
    { timeout: 20000 },
    async (t) => {
      const { page, mock, grant, request, run, source, fill, query } = await setup(t)
      await button(page, 'Read from app').click()
      await fill()
      const late = Promise.withResolvers()
      const started = Promise.withResolvers()
      t.after(() => late.resolve('Late answer'))
      mock.reply = () => {
        started.resolve()
        return late.promise
      }
      await run.click()
      await started.promise
      await button(page, 'Cancel').click()
      assert.equal(await query.inputValue(), 'Release 4')
      mock.reply = () => 'Current result'
      await run.click()
      await source.waitFor()
      late.resolve('Late answer')
      assert.equal(await source.textContent(), 'Current result')
      const {
        connections: [current],
      } = await request({
        action: 'permissions',
        id: grant.id,
        revision: grant.revision,
        enabled: ['lookup'],
      })
      await page.evaluate(() => window.dispatchEvent(new Event('relay-integrations-changed')))
      await page.getByLabel('Inputs (JSON)').fill('{"filters":{}}')
      assert.equal(await source.count(), 0)
      await run.click()
      await source.waitFor()
      await request({ action: 'disconnect', revision: current.revision, id: current.id })
      const other = await page.context().newPage()
      await other.goto(origin)
      await other.evaluate(() => {
        const channel = new BroadcastChannel('relay-integrations')
        channel.postMessage('content')
        channel.close()
      })
      await page.getByText(/No read tools enabled/).waitFor()
      assert.equal(await source.count(), 0)
      assert.equal(await run.count(), 0)
    },
  )
})
