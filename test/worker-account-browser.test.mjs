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
  { ...studio, id: 'changed', name: 'Design', accountChanged: true },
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
        window.list = ({accountId}) => [
          {id:'existing', name:accountId === 'studio' ? 'Studio release' : 'Imported'}
        ]
        async function act(type,data) {
          window.calls.push({type,...data})
          return type === 'listThreads' ? window.list(data) : 'created'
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
  const thread = input('Codex thread')
  const name = input('Agent name')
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

  await t.test(
    'a changed single login blocks creation until restoration, ordinary offline setup still works',
    async () => {
      await show({}, [{ ...primary, accountChanged: true }])
      await identity()
      await page.getByText(/Sign-in changed. Restore the original sign-in/).waitFor()
      await blocked()
      await show({}, [{ ...primary, online: false, signedIn: false }])
      assert.equal(await account.count(), 0)
      assert.ok(await create.isEnabled())
    },
  )

  await t.test('only an explicit nondefault choice travels with the new agent', async () => {
    await show()
    await identity()
    assert.equal(await account.inputValue(), 'default')
    assert.deepEqual(
      await account.locator('option:disabled').evaluateAll((rows) => rows.map((row) => row.value)),
      ['offline', 'changed', 'signed-out'],
    )
    assert.equal(await account.locator('option[value="changed"]').textContent(), 'Design · Sign-in changed')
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
    await thread.waitFor()
    assert.equal(await account.inputValue(), 'default')
    assert.deepEqual(await options(model), ['', 'alpha'])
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

  await t.test('an unscoped preview uses the default account, including its availability', async () => {
    const panel = { importThread: { id: 'existing', cwd: project.cwd } }
    await show(panel, [{ ...primary, online: false }, studio])
    await page.getByText(/Reconnect to Codex/).waitFor()
    assert.deepEqual(await calls(), [])
    await show(panel)
    await page.getByTitle('Refresh threads').click()
    await thread.selectOption('existing')
    await role.fill('Review the API')
    assert.deepEqual(await calls(), [{ type: 'listThreads' }])
    const action = await submit('Import thread')
    assert.equal(action.importId, 'existing')
    assert.ok(!Object.hasOwn(action, 'accountId'))
  })

  const studioPreview = { importThread: { id: 'existing', cwd: project.cwd, accountId: studio.id } }
  const listDefault = { type: 'listThreads' }
  const listStudio = { type: 'listThreads', accountId: studio.id }
  await t.test('manual imports recheck the chosen account and thread across tab changes', async () => {
    await show({ tab: 'manual-import' })
    await button('Import from Codex').click()
    await thread.selectOption('existing')
    assert.equal(await name.inputValue(), 'Imported')
    await role.fill('Review the release')
    await account.selectOption(studio.id)
    assert.equal(await thread.inputValue(), '')
    assert.equal(await name.inputValue(), '')
    assert.ok(await button('Import thread').isDisabled())
    assert.deepEqual(await options(model), ['', 'beta', 'delta'])
    await thread.selectOption('existing')
    assert.equal(await name.inputValue(), 'Studio release')
    await page.locator('.rd-agent-options summary').click()
    await model.selectOption('delta')
    await effort.selectOption('high')
    await button('Create').click()
    assert.equal(await account.inputValue(), 'default')
    assert.equal(await role.inputValue(), '')
    await button('Import from Codex').click()
    assert.equal(await account.inputValue(), studio.id)
    assert.equal(await thread.inputValue(), 'existing')
    assert.equal(await name.inputValue(), 'Studio release')
    assert.equal(await role.inputValue(), 'Review the release')
    assert.deepEqual(await calls(), [listDefault, listStudio, listStudio])
    const action = await submit('Import thread')
    assert.equal(action.accountId, studio.id)
    assert.equal(action.importId, 'existing')
    assert.equal(action.model, 'delta')
    assert.equal(action.effort, 'high')
  })

  await t.test('a preview is bound to its account even when two accounts list the same ID', async () => {
    await show(studioPreview, [{ ...primary, online: false }, studio])
    assert.equal(await thread.inputValue(), 'existing')
    assert.equal(await account.inputValue(), studio.id)
    assert.equal(await name.inputValue(), 'Studio release')
    await role.fill('Studio only')
    assert.deepEqual(await calls(), [listStudio])
    const action = await submit('Import thread')
    assert.equal(action.accountId, studio.id)
    assert.equal(action.importId, 'existing')
    await show({ importThread: { id: 'existing', cwd: project.cwd } })
    assert.equal(await thread.inputValue(), 'existing')
    assert.equal(await account.inputValue(), 'default')
    assert.equal(await name.inputValue(), 'Imported')
    assert.equal(await role.inputValue(), '')
    assert.deepEqual(await calls(), [listDefault])
    await page.locator('.rd-agent-options summary').click()
    await model.selectOption('alpha')
    await effort.selectOption('high')
    await account.selectOption(studio.id)
    assert.equal(await thread.inputValue(), '')
    assert.equal(await name.inputValue(), '')
    assert.equal(await model.inputValue(), '')
    assert.equal(await effort.inputValue(), '')
    assert.deepEqual(await calls(), [listStudio])
    assert.ok(await button('Import thread').isDisabled())
  })

  await t.test(
    'missing accounts never fall back and a lost selection stays cleared on reconnect',
    async () => {
      await show(studioPreview, [primary])
      assert.equal(await account.inputValue(), '')
      assert.equal(await thread.count(), 0)
      assert.deepEqual(await calls(), [])
      await show(studioPreview)
      await page.getByTitle('Refresh threads').click()
      assert.equal(await thread.inputValue(), '')
      await thread.selectOption('existing')
      await name.fill('My name')
      await role.fill('Release audit')
      await button('Create').click()
      await show(studioPreview, [primary, { ...studio, signedIn: false }])
      await show(studioPreview)
      await button('Import from Codex').click()
      assert.equal(await account.inputValue(), studio.id)
      assert.equal(await thread.inputValue(), '')
      assert.equal(await name.inputValue(), 'My name')
      assert.deepEqual(await calls(), [listStudio, listStudio])
      await thread.selectOption('existing')
      await show(studioPreview, [])
      assert.equal(await thread.count(), 0)
      assert.ok(await button('Import thread').isDisabled())
      await account.selectOption('default')
      assert.equal(await thread.inputValue(), '')
      assert.equal(await name.inputValue(), 'My name')
      assert.equal(await role.inputValue(), 'Release audit')
      assert.deepEqual(await calls(), [listDefault])
    },
  )

  await t.test('stale reads cannot auto-select even after switching accounts twice', async () => {
    await page.evaluate(() => {
      const list = window.list
      window.list = () => {
        window.list = list
        return new Promise((resolve) => (window.finish = resolve))
      }
    })
    await show({ ...studioPreview, tab: 'slow-import' })
    await page.getByText('Reading Codex threads…').waitFor()
    await account.selectOption('default')
    await thread.selectOption('existing')
    await account.selectOption(studio.id)
    assert.equal(await thread.inputValue(), '')
    await page.evaluate(() => window.finish([{ id: 'late', name: 'Previous list' }]))
    await thread.selectOption('existing')
    assert.deepEqual(await options(thread), ['', 'existing'])
    assert.equal(await name.inputValue(), 'Studio release')
    assert.deepEqual(await calls(), [listStudio, listDefault, listStudio])
    await role.fill('Review dates')
    await account.evaluate((el) => {
      el.value = 'default'
      el.form.requestSubmit()
    })
    assert.deepEqual(await calls(), [])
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
