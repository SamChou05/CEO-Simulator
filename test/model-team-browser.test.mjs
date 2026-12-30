import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

function account(provider, key, flags = {}) {
  return {
    provider,
    account: key,
    state: 'Ready',
    ...flags,
    choices: [{ provider, account: key, key, label: key, model: key }],
  }
}
const providers = [
  account('codex', 'astra'),
  account('gemini', 'helium'),
  account('claude', 'sonnet', { personal: true }),
  account('copilot', 'work', { managedLabel: 'work' }),
  account('grok', 'home', { managedLabel: 'home' }),
  account('claude', 'api-key'),
  account('gemini', 'offline', { state: 'Unavailable' }),
]

async function fixture(t, automatic = false) {
  const f = await detailsPage(t)
  if (!f) return
  const { page } = f
  const worker = {
    id: 'captain',
    name: 'Captain',
    role: 'Engineer',
    skin: 0,
    chat: [],
    lead: true,
    model: 'astra',
  }
  const project = {
    id: 'p',
    name: 'Store',
    cwd: '/demo',
    branch: 'main',
    workerLimit: 4,
    workers: [worker],
    tasks: [],
    messages: [],
    events: [],
    issues: [],
    notes: [],
  }
  const show = (accounts = providers, patch = {}, panel = { kind: 'task', worker: worker.id }) => {
    const p = { ...project, ...patch }
    return page.evaluate(
      (args) => window.show(args),
      [
        p,
        panel,
        {
          online: true,
          signedIn: true,
          projects: [p],
          subagentAccounts: accounts,
          automaticLeadModels: automatic ? ['astra'] : [],
        },
      ],
    )
  }
  await show()
  await page.locator('[name=title]').fill('Plan a release')
  return {
    ...f,
    show,
    lead: page.getByLabel('Lead model', { exact: true }),
    send: page.getByRole('button', { name: 'Assign task', exact: true }),
    all: page.getByRole('checkbox', { name: /All signed-in models/ }),
    actions: () => page.evaluate(() => window.events.filter((e) => e.type === 'task').map((e) => e.data)),
  }
}

test('any signed-in provider can lead a text task without its own model or key-based helpers', async (t) => {
  const f = await fixture(t, true)
  if (!f) return
  const { page, show, lead, send, actions, errors } = f
  const keys = ['astra', 'helium', 'sonnet', 'work', 'home']
  assert.equal(await lead.inputValue(), '')
  assert.deepEqual(await lead.locator('optgroup').evaluateAll((groups) => groups.map((g) => g.label)), [
    'Codex · astra',
    'Google · helium',
    'Claude Code · sonnet',
    'GitHub Copilot · work',
    'Grok Build · home',
  ])
  await page.locator('[name=delegate]').check()
  await page.locator('[name=context]').fill('Compare options')
  await page.locator('[name=expected]').fill('A recommendation')
  for (const key of keys) {
    await lead.selectOption(key)
    await send.click()
    const a = (await actions()).at(-1)
    assert.equal(a.worker, 'captain')
    assert.equal(a.modelLeadKey, key)
    assert.deepEqual(
      a.subagentKeys,
      keys.filter((k) => k !== key),
    )
    assert.equal(a.context, 'Compare options')
    assert.equal(a.expected, 'A recommendation')
  }
  const done = {
    id: 'done',
    title: 'Plan a release',
    worker: 'captain',
    at: 1,
    status: 'completed',
    deps: [],
    subagentGrant: { lead: providers[4].choices[0], routes: providers[1].choices },
  }
  await show(providers, { tasks: [done] }, { kind: 'task', id: 'done' })
  await page.getByText('Text lead · Grok Build · home · home').waitFor()
  assert.deepEqual(errors, [])
})

test('explicit teams require a current lead, a reviewed helper and a slot, without losing conflicting inputs', async (t) => {
  const f = await fixture(t)
  if (!f) return
  const { page, lead, send, all, show, actions, errors } = f
  const check = page.locator('[name=requireCheck]')
  const files = page.locator('[name=files]')
  const handoff = page.getByLabel(/Prepare a Claude Code handoff/)
  await check.check()
  await files.fill('src/index.ts')
  await handoff.check()
  await lead.selectOption('sonnet')
  await page.locator('summary').filter({ hasText: 'Subagent models' }).click()
  assert.equal(await page.getByRole('group', { name: /Claude Code/ }).count(), 0)
  await page.getByRole('group', { name: 'Codex · astra' }).getByRole('checkbox').check()
  assert(await send.isDisabled())
  assert.equal(await files.inputValue(), 'src/index.ts')
  await files.fill('')
  await check.click()
  assert(await send.isDisabled())
  await handoff.click()
  assert(await send.isEnabled())
  await show(providers, { workerLimit: 1 })
  assert(await send.isDisabled())
  await show([])
  assert(await send.isDisabled())
  assert.equal(await lead.inputValue(), 'sonnet')
  await show(providers.slice(1))
  assert(await send.isDisabled())
  await page.getByRole('button', { name: 'Clear selection' }).click()
  assert(await send.isDisabled())
  await all.check()
  assert(await send.isEnabled())
  await show()
  assert(await send.isDisabled(), 'a newly added account needs approval')
  await all.uncheck()
  assert(await send.isDisabled())
  await page.getByRole('group', { name: 'Google · helium' }).getByRole('checkbox').check()
  await send.click()
  assert.deepEqual((await actions())[0].subagentKeys, ['helium'])
  await lead.selectOption('')
  assert.equal(await all.isChecked(), false)
  await send.click()
  const native = (await actions())[1]
  assert(!native.modelLeadKey && !native.subagentKeys)
  assert.deepEqual(errors, [])
})
