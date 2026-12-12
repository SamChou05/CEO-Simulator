import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { resolveTurnSettings } from '../server/turn-settings.mjs'

const primary = {
  id: 'default',
  name: 'Default',
  provider: 'codex',
  online: true,
  signedIn: true,
  defaultModel: 'alpha',
  models: [{ id: 'alpha', efforts: ['low', 'high'], defaultEffort: 'low' }],
}
const studio = {
  ...primary,
  id: 'studio',
  name: 'Studio',
  defaultModel: 'beta',
  models: [
    { id: 'beta', efforts: ['low', 'medium'], defaultEffort: 'medium' },
    { id: 'delta', efforts: ['medium', 'high'], defaultEffort: 'high' },
  ],
}
const accounts = [
  primary,
  studio,
  { ...studio, id: 'offline', name: 'Other', online: false },
  { ...studio, id: 'signed-out', name: 'Personal', signedIn: false },
]
const worker = { id: 'ari', accountId: studio.id, name: 'Ari', role: 'Design', skin: 1, chat: [] }
const project = {
  id: 'calendar',
  name: 'Calendar',
  cwd: '/fixture',
  branch: 'main',
  model: 'alpha',
  effort: 'high',
  workers: [worker],
  notes: [],
  events: [],
  issues: [],
  messages: [],
  tasks: [],
}

test('agent account choices and model catalogs stay scoped to the correct thread', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for agent account checks')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import {createRoot} from 'react-dom/client'
        import {flushSync} from 'react-dom'
        import {Details} from './src/Details'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        const root = createRoot(document.querySelector('.modal'))
        window.calls=[]
        async function act(type,data) {
          window.calls.push({type,...data})
          return type === 'listThreads' ? [{id:'existing',name:'Imported'}] : 'created'
        }
        window.show = ([p, snapshot, panel]) => flushSync(() => root.render(
          <Details p={p} snapshot={snapshot} panel={panel} act={act} close={()=>{}} open={()=>{}}/>
        ))
      `,
    },
    bundle: true,
    outdir: 'memory',
    write: false,
    jsx: 'automatic',
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 700 } })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('https://relay.invalid/', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<div class="shade panel-worker"><div class="modal"></div></div>',
    }),
  )
  await page.goto('https://relay.invalid/')
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const show = (panel = {}, choices = accounts) =>
    page.evaluate(
      (args) => window.show(args),
      [project, { ...primary, accounts: choices, projects: [project] }, { kind: 'worker', ...panel }],
    )
  const calls = () => page.evaluate(() => window.calls.splice(0))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const input = (label) => page.getByLabel(label, { exact: true })
  const account = input('Codex account')
  const model = input('Model')
  const effort = input('Reasoning effort')
  const role = input('Role or purpose')
  const create = button('Create agent')
  const options = (field) => field.locator('option').evaluateAll((rows) => rows.map((row) => row.value))
  const identity = async () => {
    await input('Agent name').fill('Nova')
    await role.fill('Test the calendar')
  }
  const blocked = async () => {
    assert.ok(await create.isDisabled())
    await role.evaluate((el) => el.form.requestSubmit())
    assert.deepEqual(await calls(), [])
  }
  const submit = async (label) => {
    await button(label).click()
    const actions = await calls()
    assert.equal(actions.length, 1)
    return actions[0]
  }

  await t.test('only an explicit nondefault choice travels with the new agent', async () => {
    await show()
    await identity()
    assert.equal(await account.inputValue(), 'default')
    assert.deepEqual(
      await account.locator('option:disabled').evaluateAll((rows) => rows.map((row) => row.value)),
      ['offline', 'signed-out'],
    )
    await page.locator('.rd-agent-options summary').click()
    await model.selectOption('alpha')
    await effort.selectOption('high')
    await input('Custom instructions').fill('Only work on calendar tests')
    await account.selectOption(studio.id)
    assert.equal(await model.inputValue(), '')
    assert.equal(await effort.inputValue(), '')
    assert.deepEqual(await options(model), ['', 'beta', 'delta'])
    assert.deepEqual(await options(effort), ['', 'low', 'medium'])
    assert.match(await model.locator('option:checked').innerText(), /beta/)
    assert.match(await effort.locator('option:checked').innerText(), /medium/)
    await model.selectOption('delta')
    await effort.selectOption('high')
    await button('Import from Codex').click()
    await input('Codex thread').waitFor()
    assert.equal(await account.count(), 0)
    assert.deepEqual(await options(model), ['', 'alpha'])
    await page.getByText(/Imports use the default/).waitFor()
    assert.deepEqual(await calls(), [{ type: 'listThreads' }])
    await button('Create').click()
    assert.equal(await account.inputValue(), studio.id)
    assert.equal(await input('Custom instructions').inputValue(), 'Only work on calendar tests')
    assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    const action = await submit('Create agent')
    assert.equal(action.name, 'Nova')
    assert.equal(action.role, 'Test the calendar')
    assert.equal(action.accountId, studio.id)
    assert.equal(action.model, 'delta')
    assert.equal(action.effort, 'high')
  })

  await t.test('account changes cannot silently reroute a draft after a connection loss', async () => {
    await show({ tab: 'draft' })
    await identity()
    await account.selectOption(studio.id)
    await show({ tab: 'draft' }, [primary, { ...studio, online: false }])
    assert.equal(await account.inputValue(), studio.id)
    await blocked()
    await show({ tab: 'draft' }, [])
    assert.equal(await account.inputValue(), '')
    await blocked()
    await account.selectOption('default')
    assert.equal(await account.count(), 0)
    assert.equal(await role.inputValue(), 'Test the calendar')
    assert.ok(!Object.hasOwn(await submit('Create agent'), 'accountId'))
  })

  await t.test('inherited settings match dispatch as account model availability changes', async () => {
    const panel = { tab: 'inherit' }
    await show(panel)
    await identity()
    await account.selectOption(studio.id)
    await page.locator('.rd-agent-options summary').click()
    const shared = { id: 'alpha', efforts: ['low'], defaultEffort: 'low' }
    for (const models of [studio.models, [...studio.models, shared]]) {
      const choices = [primary, { ...studio, models }]
      await show(panel, choices)
      const expected = resolveTurnSettings(
        project,
        { accountId: studio.id },
        { ...primary, accounts: choices },
      )
      assert.ok((await model.locator('option:checked').innerText()).includes(expected.model))
      assert.ok((await effort.locator('option:checked').innerText()).includes(expected.effort))
    }
    await account.selectOption('default')
    assert.ok(!Object.hasOwn(await submit('Create agent'), 'accountId'))
  })

  await t.test('edits and forks use the original account without sending an override', async () => {
    for (const [panel, label] of [
      [{ id: worker.id }, 'Save changes'],
      [{ worker: worker.id }, 'Fork thread'],
    ]) {
      await show(panel)
      await page.getByText(/Codex account · Studio/).waitFor()
      assert.equal(await account.count(), 0)
      assert.deepEqual(await options(model), ['', 'beta', 'delta'])
      const action = await submit(label)
      assert.ok(!Object.hasOwn(action, 'accountId'))
      assert.equal(action.id || action.fork, worker.id)
    }
  })

  await t.test('the import draft always uses the default account, including its availability', async () => {
    const panel = { importThread: { id: 'existing', cwd: project.cwd } }
    await show(panel, [{ ...primary, online: false }, studio])
    await page.getByText(/Reconnect to Codex/).waitFor()
    assert.deepEqual(await calls(), [])
    await show(panel)
    await page.getByTitle('Refresh threads').click()
    await input('Codex thread').selectOption('existing')
    await role.fill('Review the API')
    assert.deepEqual(await calls(), [{ type: 'listThreads' }])
    const action = await submit('Import thread')
    assert.equal(action.importId, 'existing')
    assert.ok(!Object.hasOwn(action, 'accountId'))
  })

  await t.test('role presets must review an override absent from this account', async () => {
    await page.evaluate(() => {
      const member = {
        name: 'Echo',
        role: 'Tester',
        instructions: 'Check dates',
        model: 'alpha',
        effort: 'high',
        isolated: false,
        lead: false,
        skin: 0,
      }
      localStorage.setItem(
        'relay:teams:v1',
        JSON.stringify([{ id: 'legacy', name: 'Saved alpha', kind: 'role', members: [member] }]),
      )
    })
    await show()
    await account.selectOption(studio.id)
    await button('Use a role preset').click()
    const preview = page.getByRole('region', { name: 'Role preview' })
    assert.match(await preview.innerText(), /alpha.*unavailable.*account defaults/)
    assert.match(await preview.innerText(), /Account default · beta/)
    assert.doesNotMatch(await preview.innerText(), /Project default/i)
    assert.ok(await button('Apply role').isDisabled())
    await page.getByRole('checkbox').check()
    await button('Apply role').click()
    assert.equal(await account.inputValue(), studio.id)
    assert.equal(await model.inputValue(), '')
    assert.equal(await effort.inputValue(), '')
    assert.deepEqual(await calls(), [])
  })

  await t.test('the queue notice follows the selected agent as account availability changes', async () => {
    const legacy = { id: 'lee', name: 'Lee', role: 'Tester', skin: 2, chat: [] }
    const p = { ...project, workers: [legacy, worker] }
    const task = (accounts, overrides = {}) =>
      page.evaluate(
        (args) => {
          document.querySelector('.shade').className = 'shade panel-task'
          window.show(args)
        },
        [p, { online: true, signedIn: true, projects: [p], accounts, ...overrides }, { kind: 'task' }],
      )
    const assignee = page.getByLabel('Assign to')
    const notice = page.getByRole('status').filter({ has: button('Connection settings') })
    const goal = page.locator('textarea[name=title]')
    const offline = { ...primary, online: false, signedIn: false }
    await task([offline, studio])
    assert.equal(await assignee.inputValue(), legacy.id)
    assert.match(await notice.innerText(), /Default is offline/)
    await goal.fill('Verify the release')
    await assignee.selectOption(worker.id)
    assert.equal(await notice.count(), 0)
    await task([offline, studio], { online: false, signedIn: false })
    assert.equal(await notice.count(), 0)
    await task([primary, { ...studio, signedIn: false }])
    assert.match(await notice.innerText(), /Studio is signed out/)
    assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await task([primary, { ...studio, online: false }])
    assert.match(await notice.innerText(), /Studio is offline/)
    await task([primary])
    assert.match(await notice.innerText(), /account is unavailable/)
    await task(undefined)
    assert.match(await notice.innerText(), /account is unavailable/)
    assert.equal(await assignee.inputValue(), worker.id)
    assert.equal(await goal.inputValue(), 'Verify the release')
    await assignee.selectOption(legacy.id)
    assert.equal(await notice.count(), 0)
    await task(undefined, { online: false })
    assert.match(await notice.innerText(), /Codex is offline. Assignments will queue./)
    await task([primary, { ...studio, signedIn: false }])
    await assignee.selectOption(worker.id)
    const action = await submit('Assign task')
    assert.equal(action.worker, worker.id)
    assert.equal(action.title, 'Verify the release')
    assert.ok(!Object.hasOwn(action, 'accountId'))
  })
  assert.deepEqual(errors, [])
})
