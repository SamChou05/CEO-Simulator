import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

test('a mixed-account team waits for the selected connection and resumes without recreating agents', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for team browser checks')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import { createRoot } from 'react-dom/client'
        import Teams from './src/teams/Teams'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        const root = createRoot(document.querySelector('.modal'))
        const primary = { id:'default', name:'Default', provider:'codex', online:true, signedIn:true,
          models:[{ id:'standard', name:'Standard', efforts:['medium'],defaultEffort:'medium' }], defaultModel:'standard' }
        let workers = [], online = true
        window.calls = []
        function render() {
          const work = { id:'work', name:'Work', provider:'codex', online, signedIn:online,
            models:online ? [{ id:'studio', name:'Studio', efforts:['xhigh'] },
              { id:'work-only', name:'Work only', efforts:['medium','high','xhigh'] }] : [],
            defaultModel:online ? 'studio' : undefined }
          const p = { id:'p', name:'Garden', workers, effortPolicy:window.policy, tasks:[], messages:[],issues:[],
            accountRecommendations:{revision:1,order:[{id:'work',name:'Work'},{id:'default',name:'Default'}],
              rolePreferences:{worker:'work'}} }
          const snapshot = { ...primary, accounts:[primary, work], projects:[p] }
          root.render(<Teams p={p} panel={{kind:'teams'}} snapshot={snapshot} act={act}/>)
        }
        async function act(type, fields) {
          window.calls.push({ type, ...fields })
          const id = String(window.calls.length)
          workers = [...workers, { id, ...fields }]
          // Publish the disconnect with Rio's creation, before Echo's request.
          if (fields.name === 'Rio') online = false
          render()
          return id
        }
        window.reconnect = () => { online = true; render() }
        window.previewPolicy = value => { window.policy = value; render() }
        render()
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const code = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const origin = 'https://relay.invalid/'
  await page.route(origin, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><div class="shade panel-teams"><div class="modal"></div></div>',
    }),
  )
  await page.goto(origin)
  await page.addStyleTag({ content: code('.css') })
  await page.addScriptTag({ content: code('.js') })

  const button = (name) => page.getByRole('button', { name, exact: true })
  const account = (name) => page.getByLabel('Codex account for ' + name, { exact: true })
  const calls = () =>
    page.evaluate(() =>
      window.calls.map(({ type, name, accountId, model }) => [type, name, accountId, model]),
    )
  const template = async () => {
    await button('Export JSON').click()
    const json = await page.getByLabel('Preset JSON').inputValue()
    await button('Cancel').click()
    return json
  }
  await page.getByTitle('Feature squad', { exact: true }).click()
  const original = await template()
  assert.equal(JSON.parse(original).preset.name, 'Feature squad')
  await button('Preview').click()
  const echo = page.locator('.rt-member').filter({ has: account('Echo') })
  const advice = echo.locator('.rd-account-advice')
  await advice.locator('summary').press('Enter')
  assert.match(await advice.innerText(), /Selected match · Default/)
  assert.match(await advice.innerText(), /Worker preference · Would use studio instead of standard/)
  assert.equal(await account('Echo').inputValue(), 'default')
  await account('Rio').selectOption('work')
  await account('Echo').selectOption('work')
  assert.equal(await account('Luna').inputValue(), 'default')
  assert.equal(await account('Scout').inputValue(), 'default')
  await button('Edit Rio').click()
  const model = page.getByLabel('Model', { exact: true })
  assert.equal(await model.getByRole('option', { name: 'Standard' }).count(), 0)
  await model.selectOption('work-only')
  await page.getByLabel('Reasoning effort').selectOption('xhigh')
  await button('Done editing').click()
  await page.evaluate(() => window.previewPolicy('medium'))
  const row = (name) => page.locator('.rt-member').filter({ has: account(name) })
  await row('Rio')
    .getByText(/medium reasoning · Role effort policy/)
    .waitFor()
  await row('Echo')
    .getByText(/Next turn on hold/)
    .waitFor()
  await page.evaluate(() => window.previewPolicy('off'))
  await row('Rio').getByText('· xhigh reasoning', { exact: true }).waitFor()
  assert.deepEqual(await calls(), [])

  await button('Create 4 agents').click()
  await page.getByText('Connect Work before creating this agent.').waitFor()
  const resume = button('Create 3 agents')
  assert.ok(await resume.isDisabled())
  assert.equal(await account('Echo').inputValue(), 'work')
  const rio = ['worker', 'Rio', 'work', 'work-only']
  assert.deepEqual(await calls(), [rio])

  await page.evaluate(() => window.reconnect())
  await resume.click()
  await page.getByText('4 agents created in Garden.').waitFor()
  assert.equal(await page.getByText('Work', { exact: true }).count(), 2)
  assert.equal(await page.getByText('Default', { exact: true }).count(), 2)
  assert.deepEqual(await calls(), [
    rio,
    ['worker', 'Echo', 'work', ''],
    ['worker', 'Scout', 'default', ''],
    ['worker', 'Luna', 'default', ''],
  ])
  await button('Back to presets').click()
  assert.equal(await template(), original)
  assert.deepEqual(errors, [])
})
