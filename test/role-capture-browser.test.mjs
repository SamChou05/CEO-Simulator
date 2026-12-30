// Production bundle and a simulated local workspace. Observe JSON actions
// without creating a real provider thread, checkout or account.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { qualify } from '../server/accounts/handles.mjs'
import { makeProject } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

test('Edit agent can save a portable role and review a fresh agent without copying its source', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const output = await workspaceBundle({ production: true, fonts: true })
  const page = await browser.newPage({
    offline: true,
    viewport: { width: 1360, height: 842 },
    reducedMotion: 'reduce',
  })
  page.setDefaultTimeout(5000)
  const errors = []
  const actions = []
  page.on('pageerror', (e) => errors.push(e.message))
  const p = makeProject('Garden', '/fixture/Garden', 'main')
  const source = {
    id: 'worker-source',
    name: 'Ari',
    role: 'Engineering',
    skin: 4,
    lead: true,
    receiveDelegation: false,
    accountId: 'studio',
    codex: qualify('studio', 'thread-private'),
    model: 'fast',
    effort: 'high',
    instructions: 'Run tests',
    cwd: '/fixture/secret',
    branch: 'private-branch',
    chat: [{ id: 'chat-private', role: 'assistant', text: 'Private report', at: Date.now() }],
  }
  p.workers = [source, { id: 'peer', name: 'Bea', role: 'QA', skin: 2, chat: [] }]
  p.completionRules = [
    {
      id: 'rule-private',
      from: source.id,
      to: 'peer',
      note: 'Private automation',
      includeResult: true,
      defer: true,
      fromAccount: 'studio',
      toAccount: 'default',
    },
  ]
  const primary = {
    id: 'default',
    name: 'Default',
    provider: 'codex',
    online: true,
    signedIn: true,
    models: [{ id: 'fast', name: 'Fast', efforts: ['low', 'high'], defaultEffort: 'low' }],
    defaultModel: 'fast',
  }
  const state = {
    ...primary,
    accounts: [primary, { ...primary, id: 'studio', name: 'Studio' }],
    projects: [p],
  }
  await page.route('**/*', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:0"><div id="root"></div>',
      })
    if (path === '/relay.svg')
      return route.fulfill({ path: 'public/relay.svg', contentType: 'image/svg+xml' })
    if (path === '/api/state') return route.fulfill({ json: state })
    if (path === '/api/action') {
      const action = route.request().postDataJSON()
      actions.push(action)
      if (action.type === 'worker') p.workers.push({ ...action, id: 'new-worker', chat: [] })
      return route.fulfill({ json: { result: 'new-worker' } })
    }
    return route.fulfill({ status: 204 })
  })
  const load = async () => {
    await page.goto('https://relay.invalid/')
    await page.evaluate((state) => {
      localStorage.setItem('relay:view', 'map')
      window.EventSource = class {
        set onmessage(handler) {
          window.publish = (next) => handler({ data: JSON.stringify(next) })
          window.publish(state)
        }
        close() {}
      }
    }, state)
    await page.addStyleTag({ content: output('.css') })
    await page.addScriptTag({ content: output('.js') })
    await page.locator('header h1').waitFor()
  }
  const button = (name) => page.getByRole('button', { name, exact: true })
  const field = (name) => page.getByRole('textbox', { name, exact: true })
  const select = (name) => page.getByRole('combobox', { name, exact: true })
  const save = button('Save as role preset')
  const library = () => page.evaluate(() => JSON.parse(localStorage.getItem('relay:teams:v1')))
  const fits = async () => {
    const dialog = page.getByRole('dialog')
    assert.ok(
      await dialog.evaluate((element) => {
        const body = element.querySelector('.rd-body')
        const footer = element.querySelector('.rd-foot')
        const box = footer.getBoundingClientRect()
        return (
          box.left >= 0 &&
          box.right <= innerWidth &&
          box.bottom <= innerHeight &&
          body.scrollWidth <= body.clientWidth + 1 &&
          footer.scrollWidth <= footer.clientWidth + 1
        )
      }),
    )
  }
  await load()
  await button('Open Ari conversation').click()
  await button('Thread options').click()
  await button('Edit agent').click()
  const role = 'Release reviewer'
  const instructions = 'Prioritize behavior changes.\nCall out missing tests.'
  await field('Role or purpose').fill(role)
  await page.getByText('Model, reasoning & instructions', { exact: true }).click()
  await field('Custom instructions').fill(instructions)
  await save.click()
  const name = field('Preset name')
  await name.fill('Release checks')
  await fits()
  await page.evaluate((snapshot) => {
    snapshot.projects[0].workers[0].profileRevision = 1
    window.publish(snapshot)
  }, state)
  await page.getByText('This agent changed. Return to the draft and review it first.').waitFor()
  assert.ok(await button('Save preset').isDisabled())
  await page.evaluate((snapshot) => window.publish(snapshot), state)
  await name.press('Escape')
  assert.equal(await field('Role or purpose').inputValue(), role)
  assert.equal(await library(), null)
  await page.setViewportSize({ width: 320, height: 568 })
  await save.click()
  await name.fill('Release checks')
  await fits()
  await name.press('Enter')
  await button('New agent from preset').waitFor()
  await fits()
  const [saved] = await library()
  assert.deepEqual(saved, {
    id: saved.id,
    name: 'Release checks',
    kind: 'role',
    members: [
      {
        name: 'Ari',
        role,
        model: 'fast',
        effort: 'high',
        skin: 4,
        lead: false,
        isolated: null,
        instructions,
      },
    ],
  })
  assert.deepEqual(actions, [])
  await button('New agent from preset').click()
  assert.ok((await page.getByRole('region', { name: 'Role preview' }).innerText()).includes('Ari 2'))
  await button('Apply role').click()
  assert.equal(await select('Codex account').inputValue(), 'default')
  assert.equal(await field('Agent name').inputValue(), 'Ari 2')
  assert.equal(await field('Role or purpose').inputValue(), role)
  await button('Cancel').click()
  await save.waitFor()
  assert.equal(await field('Role or purpose').inputValue(), role)
  await page.getByText('Model, reasoning & instructions', { exact: true }).click()
  assert.equal(await field('Custom instructions').inputValue(), instructions)
  await save.click()
  await name.fill('release checks')
  assert.ok(await button('Save preset').isDisabled())
  await name.fill('Release checks 2')
  await button('Save preset').click()
  await button('New agent from preset').click()
  // Saving the same slot in a different tab must invalidate this preview.
  await page.evaluate(() => {
    const key = 'relay:teams:v1'
    const rows = JSON.parse(localStorage.getItem(key))
    rows[0].members[0].instructions = 'Changed in another tab'
    localStorage.setItem(key, JSON.stringify(rows))
    window.dispatchEvent(new StorageEvent('storage', { key }))
  })
  await page.getByText('This preset changed or was removed. Choose a role again.').waitFor()
  assert.ok(await button('Apply role').isDisabled())
  await select('Team member or role preset').selectOption(JSON.stringify([saved.id, 0]))
  await button('Apply role').click()
  assert.deepEqual(actions, [])
  await button('Create agent').click()
  await page.getByRole('heading', { name: 'Ari 2', exact: true }).waitFor()
  assert.equal(actions.length, 1)
  const [{ key, ...sent }] = actions
  assert.ok(key)
  assert.deepEqual(sent, {
    type: 'worker',
    project: p.id,
    name: 'Ari 2',
    role,
    instructions,
    model: 'fast',
    effort: 'high',
    skin: 2,
    lead: false,
    receiveDelegation: true,
    isolated: false,
  })
  assert.equal(source.instructions, 'Run tests')
  assert.equal(p.completionRules.length, 1)

  await page.setViewportSize({ width: 1360, height: 842 })
  await load()
  await page.keyboard.press('ControlOrMeta+k')
  await select('Search workspace').fill('Team templates')
  await page
    .getByRole('option', { name: /Team templates/ })
    .first()
    .click()
  await button('New team').click()
  await select('Add from role preset').selectOption(saved.id)
  assert.equal(await field('Agent name').inputValue(), 'Ari')
  assert.equal(await field('Role or purpose').inputValue(), role)
  assert.equal(await field('Custom instructions').inputValue(), instructions)
  assert.equal(await button('Avatar 5').count(), 0)
  assert.equal(await page.locator('.rt-identity canvas').count(), 1)
  assert.equal(actions.length, 1)
  assert.deepEqual(errors, [])
})
