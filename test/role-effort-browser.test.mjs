import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { projectDefaults } from '../server/project-defaults.mjs'

test('role effort previews follow the draft and account, reject stale edits and allow offline disable', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for project settings checks')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
        import { createRoot } from 'react-dom/client'
        import { flushSync } from 'react-dom'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import { PreferencesPanel } from './src/PreferencesPanel'
        import { defaults } from './src/preferences'
        const root=createRoot(document.querySelector('.modal'))
        const ui={prefs:defaults,view:()=>{}}
        window.actions=[]
        const act=async(type,data)=>window.actions.push(JSON.parse(JSON.stringify({type,...data})))
        window.show=({p,s,key})=>flushSync(()=>root.render(
          <PreferencesPanel key={key} p={p} s={{...s,projects:[p]}} ui={ui} act={act} close={()=>{}}/>
        ))
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 1200, height: 800 } })
  page.setDefaultTimeout(3500)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.setContent(
    '<div class="app"><div class="shade panel-settings"><div class="modal"></div></div></div>',
  )
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const model = (id, efforts) => ({ id, name: id, efforts, defaultEffort: efforts[0] })
  const models = [model('Alpha', ['medium', 'high', 'low']), model('Beta', ['xhigh', 'high', 'medium'])]
  const primary = {
    provider: 'codex',
    id: 'default',
    name: 'Default',
    online: true,
    signedIn: true,
    models,
    defaultModel: 'Alpha',
  }
  const second = {
    ...primary,
    id: 'second',
    name: 'Studio',
    models: [model('Gamma', ['high'])],
    defaultModel: 'Gamma',
  }
  const s = { ...primary, accounts: [primary, second] }
  const p = {
    id: 'project',
    name: 'Garden',
    effort: 'low',
    workers: [
      { id: 'a', name: 'Ari', lead: true, effort: 'low', run: { settings: { effort: 'low' } } },
      { id: 'b', name: 'Bea', effort: 'xhigh', nextSettings: { effort: 'xhigh' } },
      { id: 'c', name: 'Cal', effort: 'high' },
      { id: 'd', name: 'Dan', accountId: 'second' },
      { id: 'e', name: 'Eli', archived: true },
    ],
  }
  const show = (key = 'live') => page.evaluate((data) => window.show(data), { p, s, key })
  const actions = () => page.evaluate(() => window.actions)
  const policy = page.getByLabel('Role effort policy')
  const leadModel = page.getByLabel('Lead model', { exact: true })
  const workerModel = page.getByLabel('Worker model', { exact: true })
  const rows = page.getByRole('list', { name: 'Next turn settings' }).getByRole('listitem')
  const save = page.getByRole('button', { name: 'Save settings' })
  await show()
  assert.equal(await policy.inputValue(), 'off')
  assert.equal(await leadModel.count(), 0)
  assert.equal(await rows.count(), 0)
  await policy.selectOption('medium')
  assert.equal(await rows.count(), 4)
  assert.match(await rows.nth(0).innerText(), /Ari · Lead\s+Default · Alpha\s+high/)
  assert.match(await rows.nth(1).innerText(), /Bea\s+Default · Alpha\s+medium/)
  assert.match(await rows.nth(2).innerText(), /Cal\s+Default · Alpha\s+high/)
  assert.match(await rows.nth(3).innerText(), /Dan\s+Studio · Gamma\s+high/)
  await page.getByRole('combobox', { name: 'Model', exact: true }).selectOption('Beta')
  assert.match(await rows.nth(0).innerText(), /Beta\s+xhigh/)
  assert.deepEqual(await actions(), [])
  await save.click()
  assert.equal((await actions())[0].effortPolicy, 'medium')
  assert.deepEqual((await actions())[0].expectedDefaults, projectDefaults(p))

  await page.setViewportSize({ width: 320, height: 650 })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  second.models = [model('Gamma', ['low'])]
  second.name = 'Client'.repeat(20)
  await show('edit')
  await policy.selectOption('high')
  await page.getByText('Would wait', { exact: true }).waitFor()
  assert.ok(await rows.nth(3).locator('.pref-effort-hold').innerText())
  assert.ok(await page.locator('.pref-content').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  p.effortPolicy = 'medium'
  await show('edit')
  assert.equal(await policy.inputValue(), 'high')
  assert.ok(await save.isDisabled())
  await page.getByRole('button', { name: 'Reload defaults' }).press('Enter')
  assert.equal(await policy.inputValue(), 'medium')
  s.online = false
  s.models = []
  s.accounts = []
  await show('edit')
  assert.equal(await page.getByText('Would wait', { exact: true }).count(), 4)
  await policy.selectOption('off')
  await page.getByText(/Work waiting on this policy may start/).waitFor()
  await save.click()
  const [, off] = await actions()
  assert.equal(off.effortPolicy, 'off')
  assert.deepEqual(off.expectedDefaults, projectDefaults(p))
  assert.ok(!('model' in off || 'effort' in off))
  await show('unrelated')
  await page.getByLabel('Team size limit').fill('8')
  await save.click()
  assert.ok(!('effortPolicy' in (await actions())[2]))

  // Use only the secondary catalog for one role. The primary workers
  // must wait or keep their own explicit model, never change account.
  Object.assign(s, { online: true, models, accounts: [primary, second] })
  second.name = 'Studio'
  second.models = [model('Gamma', ['high'])]
  p.workers[2].model = 'Alpha'
  await show('models')
  await leadModel.selectOption('Beta')
  await workerModel.selectOption('Gamma')
  assert.match(await rows.nth(0).innerText(), /Default · Beta\s+xhigh\s+Lead default/)
  assert.match(await rows.nth(1).innerText(), /Default · Gamma\s+Would wait.*Worker default/s)
  assert.match(await rows.nth(2).innerText(), /Default · Alpha\s+high\s+Agent override/)
  assert.match(await rows.nth(3).innerText(), /Studio · Gamma\s+high\s+Worker default/)
  assert.ok(await page.locator('.pref-content').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  s.accounts = [primary]
  await show('models')
  assert.ok(await save.isDisabled())
  assert.equal(await workerModel.inputValue(), 'Gamma')
  assert.match(await workerModel.locator('option:checked').innerText(), /unavailable/)
  s.accounts = [primary, second]
  await show('models')
  await save.click()
  const chosen = (await actions())[3]
  assert.equal(chosen.leadModel, 'Beta')
  assert.equal(chosen.workerModel, 'Gamma')
  assert.deepEqual(chosen.expectedDefaults, projectDefaults(p))
  Object.assign(p, { leadModel: 'Beta', workerModel: 'Gamma' })
  await show('clear')
  await workerModel.selectOption('')
  assert.match(await rows.nth(1).innerText(), /Default · Alpha\s+medium\s+Account default/)
  p.leadModel = 'Alpha'
  await show('clear')
  assert.ok(await save.isDisabled())
  await page.getByRole('button', { name: 'Reload defaults' }).press('Enter')
  assert.equal(await leadModel.inputValue(), 'Alpha')
  assert.equal(await workerModel.inputValue(), 'Gamma')
  Object.assign(s, { online: false, models: [], accounts: [] })
  await show('clear')
  await workerModel.selectOption('')
  await save.click()
  const cleared = (await actions())[4]
  assert.equal(cleared.workerModel, '')
  assert.ok(!('leadModel' in cleared))
  assert.deepEqual(cleared.expectedDefaults, projectDefaults(p))
  p.demo = true
  await show('demo')
  assert.equal(await policy.count(), 0)
  assert.deepEqual(errors, [])
})
