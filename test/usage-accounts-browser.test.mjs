import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const primary = { id: 'default', name: 'Default', online: true, signedIn: true, provider: 'codex' }
const team = { ...primary, id: 'second', name: 'Studio' }
const p = {
  id: 'release',
  name: 'Release',
  tasks: [],
  messages: [],
  issues: [],
  workers: [
    { id: 'a', name: 'Kai', skin: 1, archived: true },
    { id: 'b', name: 'Lee', skin: 2, accountId: 'second' },
    { id: 'c', name: 'Rae', skin: 3, accountId: 'second' },
  ],
  usage: {
    limits: { concurrent: 0, turns: 0, peer: 0 },
    waits: [],
    roots: [],
    workers: [
      { worker: 'a', active: false, turns: 1, elapsedMs: 10 },
      { worker: 'b', active: false, turns: 2, tokens: 1234, elapsedMs: 15000 },
      { worker: 'c', active: true, turns: 1, elapsedMs: 0 },
    ],
  },
}

test('Usage scopes each quota read to the selected connection and discards late responses', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (e) {
    if (!e.message.includes("Executable doesn't exist")) throw e
    return t.skip('Install Playwright Chromium for Usage checks')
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
        import Usage from './src/usage/Usage'
        const root = createRoot(document.querySelector('.modal'))
        window.actions = []
        window.complete = []
        const act = (type, data) => new Promise(resolve => {
          window.actions.push([type, data])
          window.complete.push(usedPercent => resolve({status:'ok', checkedAt:Date.now(),
            buckets:[{label:'Codex', windows:[{kind:'primary', minutes:300, usedPercent}]}]}))
        })
        window.show = ({p, accounts}) => flushSync(() => root.render(
          <Usage p={p} panel={{kind:'usage'}} act={act} open={()=>{}} close={()=>{}}
            snapshot={{online:true, signedIn:true, projects:[p], accounts}} />
        ))
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({
    offline: true,
    viewport: { width: 360, height: 800 },
    locale: 'en-US',
  })
  page.setDefaultTimeout(3500)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.setContent(
    '<html data-theme="dark"><div class="app"><div class="shade panel-usage"><div class="modal"></div></div></div></html>',
  )
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const show = (accounts, project = p) =>
    page.evaluate((input) => window.show(input), { p: project, accounts })
  const actions = () => page.evaluate(() => window.actions)
  const picker = page.getByRole('combobox', { name: 'Quota for' })
  const check = page.getByRole('button', { name: 'Check quota' })
  const meter = page.locator('.usage-quota-track')
  const table = page.getByRole('table', { name: 'Usage by account' })

  await show([team, { ...primary, online: false, signedIn: false }])
  assert.deepEqual(await page.locator('.usage-stats dd').allTextContents(), ['1', '4', '1,234'])
  assert.deepEqual(await table.locator('tbody td').allTextContents(), [
    '1',
    '3',
    '1,234Partial',
    '0',
    '1',
    'Unknown',
  ])
  assert.match(await page.locator('.usage-agents').innerText(), /Kai\s+Default\s+Archived/)
  assert.equal(await picker.inputValue(), 'default')
  assert.match(await page.locator('.usage-quota').innerText(), /offline/)
  assert.equal(await check.isDisabled(), true)
  assert.deepEqual(await actions(), [])
  assert.equal(await page.locator('.usage-body').evaluate((el) => el.scrollWidth <= el.clientWidth), true)

  await picker.press('s')
  assert.equal(await picker.inputValue(), 'second')
  await picker.press('Tab')
  assert.equal(await check.evaluate((el) => el === document.activeElement), true)
  await page.keyboard.press('Enter')
  assert.deepEqual(await actions(), [['readQuota', { accountId: 'second' }]])
  await show([primary, team])
  assert.equal(await picker.inputValue(), 'second')
  await picker.selectOption('default')
  await check.click()
  await page.evaluate(() => window.complete[1](47))
  assert.equal(await meter.getAttribute('aria-valuenow'), '47')
  await page.evaluate(() => window.complete[0](83))
  await page.evaluate(() => new Promise(requestAnimationFrame))
  assert.equal(await meter.getAttribute('aria-valuenow'), '47')
  await show([{ ...primary, signedIn: false }, team])
  assert.equal(await meter.count(), 0)
  assert.match(await page.locator('.usage-quota').innerText(), /Sign in/)
  assert.equal(await check.isDisabled(), true)

  await picker.selectOption('second')
  await check.click()
  await show([primary])
  assert.equal(await picker.inputValue(), 'second')
  assert.equal(await check.count(), 0)
  assert.match(await table.innerText(), /Unavailable · second/)
  // Even if the catalog reverts to a legacy single account and there is
  // no longer a secondary worker, do not silently redirect a pending read.
  await show(undefined, { ...p, workers: [], usage: { ...p.usage, workers: [] } })
  assert.equal(await picker.inputValue(), 'second')
  assert.equal(await check.count(), 0)
  assert.equal(await table.count(), 0)
  await show([primary, team])
  await page.evaluate(() => window.complete[2](91))
  await page.evaluate(() => new Promise(requestAnimationFrame))
  assert.equal(await meter.count(), 0)
  assert.equal(await check.isEnabled(), true)
  assert.deepEqual(
    await actions(),
    ['second', 'default', 'second'].map((accountId) => ['readQuota', { accountId }]),
  )
  // A different provider can reuse the same profile id, display name and
  // connection flags. It owns neither the worker totals nor the last read.
  await check.click()
  await page.evaluate(() => window.complete[3](62))
  assert.equal(await meter.getAttribute('aria-valuenow'), '62')
  await show([primary, { ...team, provider: 'claude' }])
  assert.equal(await meter.count(), 0)
  assert.equal(await check.count(), 0)
  assert.equal(await picker.inputValue(), 'second')
  assert.equal((await actions()).length, 4)
  assert.deepEqual(await table.locator('tbody th').allTextContents(), [
    'Default',
    'Studio',
    'Codex · second (historical)',
  ])
  assert.deepEqual(await table.locator('tbody td').allTextContents(), [
    '0',
    '1',
    'Unknown',
    '0',
    '0',
    '—',
    '1',
    '3',
    '1,234Partial',
  ])
  assert.match(await page.locator('.usage-agents').innerText(), /Lee\s+Codex · second \(historical\)/)
  assert.deepEqual(await page.locator('.usage-stats dd').allTextContents(), ['1', '4', '1,234'])
  assert.ok(await page.locator('.usage-body').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await show([primary, team], { ...p, demo: true })
  assert.equal(await table.count(), 0)
  assert.equal(await picker.count(), 0)
  assert.equal(await check.count(), 0)
  assert.deepEqual(errors, [])
})
