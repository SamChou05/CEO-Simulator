import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { presentProject } from '../server/workspace-tools.mjs'
import { presentScheduleVersions } from '../server/missions/schedule-review.mjs'

async function planner(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for mission owner checks')
  }
  t.after(() => browser.close())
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
        import Missions from './src/missions/Missions'
        const root = createRoot(document.querySelector('.modal'))
        window.sent = []
        window.show = snapshot => flushSync(() => root.render(
          <Missions p={snapshot.projects[0]} snapshot={snapshot} panel={{kind:'missions',tab:'plan'}}
            open={()=>{}} close={()=>{}} act={async(type,data)=>window.sent.push({type,data})} />
        ))
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 640 } })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  t.after(() => assert.deepEqual(errors, []))
  await page.route('**/*', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><div class="app"><div class="shade panel-missions"><div class="modal"></div></div></div>',
    }),
  )
  await page.goto('https://relay.invalid/')
  const code = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  await page.addStyleTag({ content: code('.css') })
  await page.addScriptTag({ content: code('.js') })
  return page
}

test('owner review distinguishes a proposed delegate on the lead account from an existing held agent', async (t) => {
  const page = await planner(t)
  if (!page) return
  const p = makeProject('Release', '/fixture', 'main')
  p.workerLimit = 4
  p.effortPolicy = 'high'
  p.workerModel = 'Builder'
  const worker = { role: 'Engineer', skin: 1, chat: [] }
  p.workers = [
    { ...worker, id: 'lead', name: 'Ada', lead: true, accountId: 'work', model: 'Planner' },
    { ...worker, id: 'peer', name: 'Ben', model: 'Legacy' },
    { ...worker, id: 'excluded', name: 'Cam', receiveDelegation: false },
  ]
  const account = { online: true, signedIn: true }
  const primary = {
    ...account,
    id: 'default',
    name: 'Personal',
    models: [
      { id: 'Builder', efforts: ['high'] },
      { id: 'Legacy', efforts: [] },
    ],
  }
  async function show(efforts) {
    const studio = {
      ...account,
      id: 'work',
      name: 'Studio',
      models: [
        { id: 'Planner', efforts: ['xhigh'] },
        { id: 'Builder', efforts },
      ],
    }
    const catalog = { ...primary, accounts: [primary, studio] }
    const project = presentScheduleVersions(
      presentProject(p, catalog, () => true, { limit: 0, occupied: 0 }),
      catalog,
    )
    await page.evaluate((s) => window.show(s), { ...catalog, projects: [project] })
    return project.workers
  }
  const button = (name) => page.getByRole('button', { name, exact: true })
  const launch = button('Launch mission')
  await show(['medium'])
  await page.getByLabel('Mission goal').fill('Release the app')
  await page.getByLabel('Stage goal').fill('Verify the build')
  await page.locator('select[name=worker]').selectOption('lead')
  await button('Launch preview').press('Enter')
  const owner = page.locator('.ms-owner-line')
  await owner.getByText('Owner settings', { exact: true }).press('Enter')
  assert.match(await owner.innerText(), /1 new agent · Builder · medium reasoning · Account Studio/)

  // Only the inherited worker model changes. Ada's own turn remains compatible.
  const [lead, peer] = await show(['low', 'xhigh'])
  await button('Review owner changes').press('Enter')
  const review = page.getByRole('region', { name: 'Changed owner settings' })
  const text = await review.innerText()
  assert.match(text, /Planner · xhigh reasoning · Account Studio/)
  assert.doesNotMatch(text, /Reasoning unknown|Cam/)
  const proposed = await review.locator('p').filter({ hasText: '1 new agent' }).innerText()
  assert.match(proposed, /Builder · Account Studio · Next turn on hold/)
  assert.match(proposed, /supporting Medium or High/)
  const existing = await review.locator('p').filter({ hasText: 'Ben' }).innerText()
  assert.match(existing, /Legacy · Account Personal · Next turn on hold/)
  assert.ok(peer.effortHold && existing.includes(peer.effortHold))
  assert.ok(await review.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await button('Use current settings').press('Enter')
  assert.deepEqual(await page.evaluate(() => window.sent), [])
  assert.ok(await launch.isEnabled())
  // A held agent can also be explicitly queued as a stage owner.
  await button('Add parallel').press('Enter')
  await page.getByLabel('Stage goal').fill('Check rendering')
  await page.locator('select[name=worker]').selectOption(peer.id)
  await button('Launch preview').press('Enter')
  const peerRow = owner.filter({ has: button(peer.name) })
  await peerRow.getByText('Owner settings', { exact: true }).press('Enter')
  assert.ok((await peerRow.innerText()).includes(peer.effortHold))
  await launch.press('Enter')
  const [action] = await page.evaluate(() => window.sent)
  assert.equal(action.type, 'launchMission')
  assert.deepEqual(
    action.data.expectedOwners,
    [lead, peer].map((w) => ({ id: w.id, version: w.missionVersion })),
  )
})
