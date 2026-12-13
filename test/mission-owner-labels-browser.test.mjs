import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'

test('matching owner names, roles, branches and ID suffixes stay distinct from import through launch', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for mission ownership checks')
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
 const root=createRoot(document.querySelector('.modal'))
 window.actions=[]
 const open=panel=>window.actions.push(panel)
 const act=async(type,data)=>window.actions.push({type,data})
 window.show=p=>flushSync(()=>root.render(<Missions p={p} panel={{kind:'missions',tab:'plan'}} open={open} close={()=>{}} act={act} snapshot={{projects:[p],online:true,signedIn:true}}/>))
 `,
    },
    bundle: true,
    jsx: 'automatic',
    write: false,
    outdir: 'memory',
  })
  const code = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 568 } })
  page.setDefaultTimeout(3500)
  const errors = []
  page.on('pageerror', (err) => errors.push(err.message))
  await page.route('**/*', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><style>${code('.css')}</style><div class="app"><div class="shade panel-missions"><div class="modal"></div></div></div><script>${code('.js')}</script>`,
    }),
  )
  await page.goto('https://relay.invalid/')
  const p = makeProject('Web', '/fixture', 'main')
  const ids = ['first-123456', 'second-123456', 'solo']
  p.workers = ids.map((id, i) => ({
    id,
    name: i === 2 ? 'Ari' : 'Kai',
    role: 'Engineer',
    branch: 'main',
    skin: 1,
    chat: [],
    missionVersion: String(i + 1).repeat(64),
  }))
  const show = () => page.evaluate((p) => window.show(p), p)
  const press = (name) => page.getByRole('button', { name, exact: true }).press('Enter')
  const editor = page.locator('select[name=worker]')
  const options = (el) =>
    el.evaluate((s) => Object.fromEntries(Array.from(s.options, (o) => [o.value, o.text])))
  const events = () => page.evaluate(() => window.actions.splice(0))
  await show()
  const labels = await options(editor)
  assert.notEqual(labels[ids[0]], labels[ids[1]])
  assert.equal(labels.solo, 'Ari · Engineer · main')
  await press('JSON')
  const source = {
    version: 1,
    goal: 'Check changes',
    steps: ['css', 'tests'].map((id) => ({
      id,
      title: 'Check ' + id,
      files: 'src/' + id,
      owner: 'Kai',
      deps: [],
    })),
  }
  const json = page.getByLabel('Workflow JSON', { exact: true })
  await json.fill(JSON.stringify(source))
  await press('Preview import')
  const owner = (n) => page.getByLabel('Owner for stage ' + n)
  assert.equal(await owner(1).inputValue(), '')
  for (const id of ids) assert.equal((await options(owner(1)))[id], labels[id])
  // Native select typeahead cycles through both Kai options without a mouse.
  await owner(1).press('k')
  await owner(2).press('k')
  await owner(2).press('k')
  assert.equal(await owner(1).inputValue(), ids[0])
  assert.equal(await owner(2).inputValue(), ids[1])
  p.workers.reverse()
  await show()
  assert.equal(await owner(1).inputValue(), ids[0])
  assert.equal(await owner(2).inputValue(), ids[1])
  await press('Apply to draft')
  assert.equal(await editor.inputValue(), ids[0])
  await editor.press('k')
  assert.equal(await editor.inputValue(), ids[1])
  await editor.press('k')
  assert.equal(await editor.inputValue(), ids[0])
  const names = ids.slice(0, 2).map((id) => labels[id].split(' · Engineer')[0])
  assert.deepEqual(await page.locator('.ms-node .ms-owner .ms-truncate').allTextContents(), names)
  await press('Launch preview')
  assert.deepEqual(await page.locator('.ms-forecast-owner').allTextContents(), names)
  const line = page.locator('.ms-owner-line').filter({ hasText: 'Stage 2' })
  await line.getByRole('button', { name: names[1], exact: true }).press('Enter')
  assert.deepEqual(await events(), [{ kind: 'thread', id: ids[1] }])
  await press('Launch preview')
  p.workers[1].missionVersion = '9'.repeat(64)
  await show()
  await press('Review owner changes')
  assert.equal(await page.locator('.ms-owner-review article > strong').textContent(), names[1])
  assert.ok(await page.locator('.missions').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await press('Use current settings')
  await press('JSON')
  assert.deepEqual(
    JSON.parse(await json.inputValue()).steps.map((s) => s.owner),
    ['Kai', 'Kai'],
  )
  await json.press('Escape')
  assert.deepEqual(await events(), [])
  await press('Launch mission')
  const launches = await events()
  assert.equal(launches.length, 1)
  const [launch] = launches
  assert.equal(launch.type, 'launchMission')
  assert.deepEqual(Object.fromEntries(launch.data.expectedOwners.map(({ id, version }) => [id, version])), {
    [ids[0]]: '1'.repeat(64),
    [ids[1]]: '9'.repeat(64),
  })
  assert.deepEqual(
    launch.data.steps.map(({ worker, files }) => [worker, files]),
    [
      [ids[0], 'src/css'],
      [ids[1], 'src/tests'],
    ],
  )
  assert.deepEqual(errors, [])
})
