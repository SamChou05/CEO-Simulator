import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const settings = { model: 'claude-sonnet-4-6', effort: 'medium' }
const primary = {
  id: 'default',
  name: 'Default',
  provider: 'codex',
  online: true,
  signedIn: true,
  models: [],
}
const text = {
  ...primary,
  id: 'text',
  name: 'Analysis',
  provider: 'claude',
  models: [{ id: settings.model, efforts: ['medium'] }],
}

// Simulate the accounts and snapshots. The separate host trial runs the
// resulting requests through a scripted executable and SQLite.
test('select a provider per role, then share only a reviewed excerpt with a fresh agent', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import {createRoot} from 'react-dom/client'
        import {flushSync} from 'react-dom'
        import Teams from './src/teams/Teams'
        import {Details} from './src/Details'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        const root=createRoot(document.querySelector('.modal'))
        window.calls=[]
        const act=async(type, payload)=>{window.calls.push({type,...payload});return 'id'+window.calls.length}
        window.show=([p,accounts,receipt])=>flushSync(()=>{
          const Panel=receipt ? Details : Teams
          const panel=receipt ? {kind:'issue',id:'review'} : {kind:'teams',id:'trio',tab:'preview'}
          const snapshot={online:true,signedIn:true,projects:[p],accounts}
          root.render(<Panel panel={panel} p={p} snapshot={snapshot} act={act} open={()=>{}} close={()=>{}} />)
        })
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 375, height: 750 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(4000)
  await page.route('https://relay.invalid/', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><div class="app"><div class="shade panel-teams"><div class="modal"></div></div></div>',
    }),
  )
  await page.goto('https://relay.invalid/')
  const code = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.addStyleTag({ content: code('.css') })
  await page.addScriptTag({ content: code('.js') })
  const p = {
    id: 'project',
    name: 'Garden',
    workers: [],
    tasks: [],
    issues: [],
    notes: [],
    messages: [],
    events: [],
    cwd: '/repo',
  }
  const show = (account = text, receipt = false) =>
    page.evaluate((data) => window.show(data), [p, [primary, account], receipt])
  const account = (name) => page.getByLabel('Provider and account for ' + name, { exact: true })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const calls = () => page.evaluate(() => window.calls)
  await show()
  assert.ok(
    await account('Luna')
      .locator('option[value="text"]')
      .evaluate((option) => option.disabled),
  )
  await account('Scout').selectOption('text')
  await page.getByText(/Text only · claude-sonnet-4-6/).waitFor()
  assert.equal(
    await page.getByLabel('Optional connection').locator('option').filter({ hasText: 'Scout' }).count(),
    0,
  )
  await button('Edit Scout').click()
  for (const label of ['Checkout', 'Model', 'Team lead'])
    assert.equal(await page.getByLabel(label, { exact: true }).count(), 0)
  await button('Done editing').click()
  await account('Rio').selectOption('text')
  const create = button('Create 3 agents')
  assert.ok(await create.isDisabled())
  await account('Rio').selectOption('default')
  await show({ ...text, provider: 'codex' })
  assert.ok(await create.isDisabled())
  assert.equal(await account('Scout').inputValue(), '')
  await show()
  assert.deepEqual(await calls(), [])
  await create.click()
  await page.getByText('3 agents created in Garden.').waitFor()
  const requests = await calls()
  assert.deepEqual(
    requests.map((x) => [x.name, x.accountId]),
    [
      ['Rio', 'default'],
      ['Scout', 'text'],
      ['Luna', 'default'],
    ],
  )
  const scout = requests[1]
  assert.equal(scout.expectedProvider, 'claude')
  assert.equal(scout.model, settings.model)
  assert.equal(scout.receiveDelegation, false)
  assert.equal(scout.isolated, false)
  assert.ok(!('provider' in scout || 'codexSettings' in scout))

  const worker = 'rio',
    result = 'PRIVATE alpha\nReviewed sentence\nPRIVATE beta'
  const reviewer = {
    ...scout,
    id: 'scout',
    provider: 'claude',
    chat: [],
    missionVersion: 'b'.repeat(64),
    nextSettings: settings,
  }
  p.workers.push({ id: worker, name: 'Rio', role: 'Developer', skin: 1, chat: [] }, reviewer)
  p.tasks.push({
    worker,
    id: 'task',
    at: 1,
    status: 'completed',
    title: 'PRIVATE GOAL',
    result,
    deps: [],
    attempts: [
      { id: 'attempt', worker, turn: 'turn', startedAt: 2, endedAt: 3, cwd: p.cwd, status: 'completed' },
    ],
  })
  p.issues.push({
    worker,
    id: 'review',
    task: 'task',
    kind: 'review',
    title: 'Review',
    at: 4,
    result,
    closed: 'Accept result',
    acceptance: { at: 5, attempt: 'attempt', decisions: [] },
  })
  await show(text, true)
  await page.getByText('Share an excerpt with Claude').click()
  const target = page.getByLabel('New Claude agent')
  await target.selectOption(reviewer.missionVersion)
  const excerpt = page.getByLabel('Select text from the accepted result')
  await excerpt.evaluate((area) =>
    area.setSelectionRange(area.value.indexOf('Reviewed'), area.value.indexOf('\nPRIVATE beta')),
  )
  await button('Use selected text').click()
  await page.getByLabel('Question for Claude').fill('Summarize this')
  const send = button('Send excerpt to Claude')
  assert.ok(await send.isEnabled())
  reviewer.missionVersion = 'c'.repeat(64)
  await show(text, true)
  assert.ok(await send.isDisabled())
  await target.selectOption(reviewer.missionVersion)
  await send.click()
  const task = (await calls()).at(-1)
  assert.equal(task.type, 'task')
  assert.equal(task.expectedTaskOwner, reviewer.missionVersion)
  assert.equal(task.context, 'Reviewed sentence')
  assert.deepEqual(task.reviewedText, {
    issue: 'review',
    attempt: 'attempt',
    fromAccount: 'default',
    toAccount: 'text',
  })
  assert.doesNotMatch(JSON.stringify(task), /PRIVATE/)
  assert.deepEqual(errors, [])
})
