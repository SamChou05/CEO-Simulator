import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const specialistFor = { task: 'plan', proposal: 'proposal', stage: 'check' }
const original = {
  id: 'proposal',
  worker: 'lead',
  goal: 'Build form',
  attempt: 'turn',
  at: 1,
  steps: [
    {
      id: 'check',
      title: 'Test the form',
      worker: 'owner',
      review: true,
      deps: [],
      codeDeps: [],
      files: 'src/form.ts',
      expected: 'Report on keyboard access',
      context: 'Use a fixture',
    },
  ],
  specialist: {
    stage: 'check',
    name: 'Sky',
    role: 'QA',
    instructions: 'Check navigation',
    reason: 'A second pair of eyes.',
  },
}
const project = {
  id: 'forms',
  effortPolicy: 'medium',
  workerModel: 'standard',
  workers: [
    { id: 'lead', name: 'Sam', lead: true },
    { id: 'owner', name: 'Bo', role: 'Engineer' },
  ],
  tasks: [{ id: 'plan', planOnly: true, status: 'blocked', worker: 'lead', proposal: original }],
  issues: [{ kind: 'review', task: 'plan', worker: 'lead', proposalId: 'proposal' }],
  notes: [],
}
function account(id, name, model) {
  return {
    id,
    name,
    provider: 'codex',
    online: true,
    signedIn: true,
    defaultModel: model,
    models: [{ id: model, efforts: ['low', 'medium', 'high', 'xhigh'] }],
  }
}
const snapshot = { accounts: [account('default', 'Default', 'standard'), account('studio', 'Studio', 'pro')] }

async function bundle() {
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
    import {createRoot} from 'react-dom/client'
    import {flushSync} from 'react-dom'
    import './src/style.css'
    import './src/workspace.css'
    import './src/themes.css'
    import './src/missions/missions.css'
    import {SpecialistReview} from './src/missions/SpecialistReview'
    const root=createRoot(document.querySelector('.ms-plan'))
    window.sent=[]
    window.chosen=[]
    async function act(type,data) {
      window.sent.push({type,data})
      if(window.delay)return new Promise(resolve=>window.done=resolve)
      if(window.fail)throw Error('offline')
      return 'created'
    }
    window.show=props=>flushSync(()=>root.render(<SpecialistReview {...props} taskId="plan" act={act} onSelect={id=>window.chosen.push(id)} />))
    `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const code = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  return `<!doctype html><style>${code('.css')}</style>
  <div class="app"><div class="shade panel-missions"><div class="modal"><div class="missions"><div class="ms-plan"></div></div></div></div></div>
  <script>${code('.js')}</script>`
}

test('optional specialist review', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (e) {
    if (!e.message.includes("Executable doesn't exist")) throw e
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const html = await bundle()
  async function setup(t, width = 1100) {
    const page = await browser.newPage({ offline: true, viewport: { width, height: 740 } })
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    t.after(async () => {
      await page.close()
      assert.deepEqual(errors, [])
    })
    page.setDefaultTimeout(3000)
    await page.setContent(html)
    const show = (props = {}) =>
      page.evaluate((data) => window.show(data), {
        original,
        p: project,
        snapshot,
        disabled: false,
        ...props,
      })
    await show()
    const button = (name) => page.getByRole('button', { name, exact: true })
    const result = () => page.evaluate(() => ({ sent: window.sent, chosen: window.chosen }))
    return { page, show, button, result }
  }

  await t.test(
    'mobile preview, explicit create only, account-specific role policy and a single confirmed selection',
    async (t) => {
      const { page, show, button, result } = await setup(t, 360)
      await button('Review specialist').press('Enter')
      const review = page.locator('.ms-specialist')
      for (const text of [
        'Test the form',
        'src/form.ts',
        'Report on keyboard access',
        'Use a fixture',
        'A second pair of eyes.',
        'standard · medium reasoning',
      ])
        assert.ok((await review.innerText()).includes(text))
      assert.equal(await review.evaluate((el) => el.scrollWidth <= el.clientWidth), true)
      const delegation = page.getByRole('checkbox', {
        name: 'Also accept automatic assignments from the lead',
      })
      assert.ok(!(await delegation.isChecked()))
      await delegation.press('Space')
      await page.getByLabel('Agent name').fill('Nimbus')
      await page.getByLabel('Role or purpose').fill('Reviewer')
      await page.getByLabel('Custom instructions').fill('Run tests')
      await page.getByLabel('Codex account for Nimbus').selectOption('studio')
      assert.match(await review.innerText(), /On hold.*role model/)
      await page.getByLabel('Model', { exact: true }).selectOption('pro')
      const levels = page.getByLabel('Reasoning effort')
      assert.deepEqual(await levels.locator('option').allTextContents(), ['Default', 'medium', 'high'])
      await levels.selectOption('high')
      await page.getByLabel('Checkout', { exact: true }).selectOption('isolated')
      assert.match(await review.innerText(), /Studio · pro · high reasoning/)
      await show({ snapshot: { accounts: [snapshot.accounts[0]] } })
      assert.ok(await button('Create and select').isDisabled())
      assert.match(await review.innerText(), /Choose an available Codex account/)
      await show()
      assert.deepEqual(await result(), { sent: [], chosen: [] })
      await page.evaluate(() => (window.delay = true))
      await button('Create and select').evaluate((el) => {
        el.click()
        el.click()
      })
      const { sent, chosen } = await result()
      assert.equal(sent.length, 1)
      assert.deepEqual(chosen, [])
      const [
        {
          type,
          data: { key, skin, ...data },
        },
      ] = sent
      assert.equal(type, 'worker')
      assert.ok(key && Number.isInteger(skin))
      assert.deepEqual(data, {
        name: 'Nimbus',
        role: 'Reviewer',
        instructions: 'Run tests',
        lead: false,
        receiveDelegation: true,
        accountId: 'studio',
        model: 'pro',
        effort: 'high',
        isolated: true,
        specialistFor,
      })
      await page.evaluate(() => window.done('created'))
      await page.waitForFunction(() => window.chosen.length === 1)
      assert.deepEqual(await result(), { sent, chosen: ['created'] })
    },
  )

  await t.test('skip and existing selection use no actions and refuse stale or ambiguous IDs', async (t) => {
    const { page, button, show, result } = await setup(t)
    await show({ original: { ...original, specialist: undefined } })
    assert.equal(await button('Review specialist').count(), 0)
    const other = { id: 'other', name: 'Bo', role: 'Engineer' }
    const p = { ...project, workers: [...project.workers, other] }
    await show({ p })
    await button('Skip').click()
    await button('Review specialist').click()
    await button('Choose existing').click()
    await page.getByLabel('Existing agent').selectOption('other')
    const use = button('Use in draft')
    for (const extra of [[], [{ ...other, archived: true }], [other, other]]) {
      await show({ p: { ...project, workers: [...project.workers, ...extra] } })
      assert.ok(await use.isDisabled())
    }
    await show({ p, disabled: true })
    assert.ok(await use.isDisabled())
    await show({ p })
    assert.deepEqual(await result(), { sent: [], chosen: [] })
    await use.click()
    assert.deepEqual(await result(), { sent: [], chosen: ['other'] })
  })

  await t.test(
    'lost confirmation recovers by exact source only and never auto-selects on roster changes',
    async (t) => {
      const { page, button, show, result } = await setup(t)
      await button('Review specialist').click()
      await page.evaluate(() => (window.fail = true))
      const create = button('Create and select')
      await create.click()
      await page.getByRole('alert').waitFor()
      await create.click()
      const { sent } = await result()
      assert.equal(sent.length, 2)
      assert.deepEqual(sent[0], sent[1])
      const agent = { id: 'linked', name: 'Renamed', specialistFor }
      const unrelated = {
        id: 'unrelated',
        name: 'Sky',
        specialistFor: { ...specialistFor, stage: 'different' },
      }
      const roster = (...rows) =>
        show({ p: { ...project, workers: [...project.workers, unrelated, ...rows] } })
      await roster()
      assert.ok(await create.isDisabled())
      for (const rows of [[{ ...agent, archived: true }], [agent, { ...agent, id: 'duplicate' }]]) {
        await roster(...rows)
        assert.equal(await create.count(), 0)
        assert.equal(await button('Use in draft').count(), 0)
      }
      await roster(agent)
      assert.deepEqual(await result(), { sent, chosen: [] })
      await button('Use in draft').click()
      assert.deepEqual(await result(), { sent, chosen: ['linked'] })
    },
  )
  await t.test('early roster updates cannot substitute a different ID for a worker receipt', async (t) => {
    const { page, button, show, result } = await setup(t)
    await button('Review specialist').click()
    await page.evaluate(() => (window.delay = true))
    await button('Create and select').click()
    const roster = (id) =>
      show({ p: { ...project, workers: [...project.workers, { id, name: 'Sky', specialistFor }] } })
    await roster('unexpected')
    assert.ok(await button('Use in draft').isDisabled())
    await page.evaluate(() => window.done('created'))
    await page.getByRole('status').waitFor()
    assert.deepEqual((await result()).chosen, [])
    await roster('created')
    assert.deepEqual((await result()).chosen, [])
    await button('Use in draft').click()
    assert.deepEqual((await result()).chosen, ['created'])
  })
  await t.test('a policy change requires replacing a previous incompatible effort', async (t) => {
    const { page, button, show } = await setup(t)
    await show({ p: { ...project, effortPolicy: 'off' } })
    await button('Review specialist').click()
    const effort = page.getByLabel('Reasoning effort')
    await effort.selectOption('xhigh')
    await show()
    assert.ok(await button('Create and select').isDisabled())
    await effort.selectOption('')
    assert.ok(await button('Create and select').isEnabled())
  })
  await t.test('offline, stale project and replaced plan prevent late selection', async (t) => {
    const { page, button, show, result } = await setup(t)
    await button('Review specialist').click()
    for (const state of [
      { snapshot: { online: false } },
      { p: { ...project, activityStale: true } },
      { p: { ...project, storageHold: { id: 'hold' } } },
    ]) {
      await show(state)
      assert.ok(await button('Create and select').isDisabled())
    }
    await show()
    await page.evaluate(() => (window.delay = true))
    await button('Create and select').click()
    await show({ p: { ...project, issues: [] } })
    await page.getByRole('alert').waitFor()
    await page.evaluate(() => window.done('created'))
    await show()
    assert.deepEqual((await result()).chosen, [])
    assert.equal((await result()).sent.length, 1)
  })
})
