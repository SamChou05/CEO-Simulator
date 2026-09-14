import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

test('narrow preview keeps account order, names idle alternatives and respects stage pins on refresh', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 640 } })
  page.setDefaultTimeout(3500)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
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
      import './src/missions/missions.css'
      import LaunchPreview from './src/missions/LaunchPreview'
      const root=createRoot(document.querySelector('.ms-launch'))
      const steps=[{id:'s1',title:'Review',worker:'Ada',deps:[],files:'a.ts',codeDeps:[]}]
      window.events=[]
      window.show=({p,s})=>flushSync(()=>root.render(
        <LaunchPreview p={p} snapshot={s} steps={steps} ready={true} busy={false}
          open={v=>events.push(v)} edit={v=>events.push(v)} launchButton={<button>Launch</button>}/>
      ))
    `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  await page.setContent(
    '<html data-theme="dark"><div class="app"><div class="shade panel-missions"><div class="modal"><div class="ms-launch"></div></div></div></div></html>',
  )
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const catalog = {
    online: true,
    signedIn: true,
    defaultModel: 'Alpha',
    models: [{ id: 'Alpha', efforts: ['medium'] }],
  }
  const order = [
    { id: 'work', name: 'Studio' },
    { id: 'default', name: 'Default' },
  ]
  const worker = { id: 'Ada', name: 'Ada', role: 'Dev', nextSettings: { model: 'Alpha', effort: 'medium' } }
  const candidate = { ...worker, id: 'Ben', name: 'Ben', accountId: 'work' }
  async function show(changes = {}, extra = {}) {
    const workers = [worker, { ...candidate, ...changes }]
    const p = {
      id: 'repo',
      workers,
      cwd: '/fixture',
      effortPolicy: 'medium',
      issues: [],
      tasks: [],
      messages: [],
      accountRecommendations: { order, revision: 1 },
      usage: {
        limits: { concurrent: 2 },
        waits: [],
        workers: workers.map((w) => ({ worker: w.id, active: false })),
      },
      ...extra,
    }
    const s = {
      ...catalog,
      accounts: order.map((a) => ({ ...catalog, ...a })),
      projects: [p],
      workspaceCapacity: { revision: 0, limit: 2, occupied: 0, connecting: 0 },
    }
    await page.evaluate((input) => window.show(input), { p, s })
  }
  await show({ queuePaused: true })
  await page.getByRole('button', { name: 'Launch preview' }).press('Enter')
  await page.locator('.ms-accounts > summary').press('Space')
  const advice = page.locator('.ms-account-advice')
  const text = () => advice.innerText()
  assert.match(await text(), /Consider Studio.*Ben · Agent queue paused.*Idle alternative · Ada on Default/s)
  await show(
    { queuePaused: true },
    {
      accountRecommendations: {
        order: [...order].reverse(),
        revision: 2,
        rolePreferences: { worker: 'work' },
      },
    },
  )
  assert.match(
    await text(),
    /Consider Studio · Worker preference.*Ben · Agent queue paused.*Idle alternative · Ada on Default/s,
  )
  const pin = page.getByLabel('Pin stage 1 to Default')
  await pin.press('Space')
  await show()
  assert.match(await text(), /Pinned for this preview/)
  assert.doesNotMatch(await text(), /Studio|alternative · Ada/)
  await pin.press('Space')
  assert.match(await text(), /Ben · Idle queue/)
  assert.doesNotMatch(await text(), /Idle alternative/)
  await show({}, { issues: [{ id: 'approval', kind: 'permission', worker: 'Ben' }] })
  assert.match(await text(), /Inbox decision pending/)
  await show({ nextSettings: undefined })
  assert.match(await text(), /Next settings unknown/)
  await show({ archived: true })
  assert.match(await text(), /No matching worker here.*add one/)
  await show({ queuePaused: true }, { paused: true })
  assert.doesNotMatch(await text(), /Idle alternative/)
  await advice.locator('summary').press('Enter')
  assert.match(await text(), /Ada · Project paused/)
  assert.ok(
    await page
      .locator('.ms-preview-details')
      .evaluate((el) => el.scrollWidth <= el.clientWidth && el.clientWidth > 0),
  )
  assert.deepEqual(await page.evaluate(() => window.events), [])
  assert.deepEqual(errors, [])
})
