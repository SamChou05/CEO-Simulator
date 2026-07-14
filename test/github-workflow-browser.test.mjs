import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const key = 'relay:missions:templates:catalog'
const item = { repo: 'Cedar/Store', kind: 'pr', number: 42 }
const project = {
  id: 'catalog',
  name: 'Catalog',
  workers: [
    { id: 'dev', name: 'June', role: 'Developer', branch: 'ui' },
    { id: 'qa', name: 'Iris' },
    { id: 'old', name: 'Finn', archived: true },
  ],
}
const stage = (id, worker, extra = {}) => ({
  id,
  worker,
  title: 'Review cart',
  deps: [],
  codeDeps: [],
  review: false,
  files: '',
  expected: '',
  context: '',
  ...extra,
})
const workflow = {
  id: 'cart',
  name: 'Checkout',
  goal: 'Ship the cart view',
  turnLimit: 10,
  steps: [
    stage('check', 'qa', { review: true, deps: ['build'], codeDeps: ['build'], expected: 'Tests pass' }),
    stage('build', 'dev', { context: 'Use fixtures', files: 'src/cart.ts' }),
  ],
}

async function harness() {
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
        import GitHubWorkflow from './src/missions/GitHubWorkflow'
        const root = createRoot(document.querySelector('.app'))
        window.calls=[]
        window.ids=[]
        const generate = crypto.randomUUID.bind(crypto)
        crypto.randomUUID = () => {
          const id = generate()
          window.ids.push(id)
          return id
        }
        const prepare = (plan,stepId) => window.calls.push({plan,stepId})
        const open = panel => window.calls.push({panel})
        const close = () => window.calls.push('closed')
        window.show = ([p,github]) => flushSync(() => root.render(
          <div className="shade panel-missions">
            <div className="modal" role="dialog">
              <button className="back">Back</button>
              <GitHubWorkflow p={p} github={github} prepare={prepare} open={open} close={close}/>
            </div>
          </div>
        ))
      `,
    },
    bundle: true,
    write: false,
    outdir: 'memory',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  return `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>${output('.css')}</style><div class="app"></div><script>${output('.js')}</script>`
}

test('GitHub saved workflow chooser', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium to test GitHub workflow selection')
  }
  t.after(() => browser.close())
  const body = await harness()
  const origin = 'http://127.0.0.1:49611/'
  async function setup(t, templates, mobile = false) {
    const context = await browser.newContext({
      offline: true,
      viewport: mobile ? { width: 320, height: 568 } : { width: 1250, height: 810 },
      colorScheme: mobile ? 'dark' : 'light',
      isMobile: mobile,
      hasTouch: mobile,
    })
    context.setDefaultTimeout(4000)
    const errors = []
    context.on('weberror', (e) => errors.push(e.error().message))
    t.after(async () => {
      await context.close()
      assert.deepEqual(errors, [])
    })
    await context.route('**/*', (route) => {
      if (route.request().url() === origin) return route.fulfill({ contentType: 'text/html', body })
      errors.push(route.request().url())
      return route.abort()
    })
    const page = await context.newPage()
    await page.goto(origin)
    const initial = {
      [key]: JSON.stringify(templates),
      'relay:missions:templates:other': JSON.stringify([workflow]),
      'relay:missions:draft:catalog': 'ordinary draft sentinel',
      'relay:missions:draft:other': 'unrelated draft sentinel',
    }
    await page.evaluate(
      ([rows, compact]) => {
        if (compact) Object.assign(document.documentElement.dataset, { density: 'compact', theme: 'dark' })
        for (const [key, text] of Object.entries(rows)) localStorage.setItem(key, text)
      },
      [initial, mobile],
    )
    const render = (github = item, p = project) => page.evaluate((data) => window.show(data), [p, github])
    await render()
    const button = (name) => page.getByRole('button', { name, exact: true })
    const prepare = button('Prepare draft')
    const menu = page.getByLabel('Workflow template', { exact: true })
    const stages = page.getByRole('radio')
    const history = () => page.evaluate(() => ({ calls: window.calls, ids: window.ids }))
    const storage = () => page.evaluate(() => ({ ...localStorage }))
    return { page, render, button, menu, stages, prepare, history, initial, storage }
  }

  await t.test(
    'only Prepare creates fresh IDs, remaps the chosen recipient and preserves the workflow',
    async (t) => {
      const { page, render, menu, stages, prepare, history, initial, storage } = await setup(t, [
        {
          ...workflow,
          steps: workflow.steps.map((step) => ({ ...step, github: item, evidence: 'PRIVATE' })),
        },
      ])
      await render({ ...item, body: 'PRIVATE BODY', title: 'PRIVATE TITLE' })
      await page.getByText('https://github.com/Cedar/Store/pull/42', { exact: true }).waitFor()
      assert.equal(await page.getByText(/PRIVATE/).count(), 0)
      assert.ok(await prepare.isDisabled())
      await menu.selectOption(workflow.id)
      await page.getByText(workflow.goal).waitFor()
      await page.getByText(/No mission turn limit/).waitFor()
      await page.getByText(/After stage 2 · Code required from stage 2 · Review required/).waitFor()
      assert.equal(await stages.count(), 2)
      assert.ok(await prepare.isDisabled())
      await stages.last().check()
      await stages.first().check()
      assert.equal(await stages.last().isChecked(), false)
      assert.deepEqual(await history(), { calls: [], ids: [] })
      await prepare.evaluate((button) => {
        button.click()
        button.click()
      })
      const { calls, ids } = await history()
      assert.equal(calls.length, 1)
      const [{ plan, stepId }] = calls
      const [check, build] = plan.steps
      assert.equal(stepId, check.id)
      assert.equal(new Set([check.id, build.id, plan.missionId]).size, 3)
      assert.deepEqual(ids.toSorted(), [check.id, build.id, plan.missionId].toSorted())
      assert.deepEqual(plan, {
        missionId: plan.missionId,
        goal: workflow.goal,
        steps: [
          { ...workflow.steps[0], id: check.id, deps: [build.id], codeDeps: [build.id] },
          { ...workflow.steps[1], id: build.id },
        ],
      })
      assert.deepEqual(await storage(), initial)
    },
  )

  await t.test(
    'changing templates clears even a shared stage ID, and keyboard selection works',
    async (t) => {
      const alternate = { ...workflow, id: 'next', name: 'Alternate', goal: 'Review taxes' }
      const { page, render, menu, stages, prepare, history } = await setup(t, [workflow, alternate])
      await menu.selectOption(workflow.id)
      await stages.first().check()
      await menu.selectOption(alternate.id)
      assert.ok(await prepare.isDisabled())
      await stages.first().focus()
      await page.keyboard.press('ArrowDown')
      assert.ok(await stages.last().isChecked())
      // A new project snapshot can require a repair. Never substitute another owner.
      await render(item, {
        ...project,
        workers: project.workers.map((w) => (w.id === 'dev' ? { ...w, archived: true } : w)),
      })
      await page.getByText('June (archived)').waitFor()
      await page.keyboard.press('Tab')
      await page.keyboard.press('Enter')
      const { calls } = await history()
      assert.equal(calls.length, 1)
      assert.equal(calls[0].plan.goal, alternate.goal)
      assert.equal(calls[0].plan.steps[1].worker, 'dev')
      assert.equal(calls[0].stepId, calls[0].plan.steps[1].id)
    },
  )

  await t.test('unreadable saved templates cannot be prepared from a stale copy', async (t) => {
    const { page, menu, stages, prepare, history } = await setup(t, [workflow])
    await menu.selectOption(workflow.id)
    await stages.first().check()
    await prepare.evaluate((button) => {
      Storage.prototype.getItem = () => {
        throw new DOMException('Storage blocked', 'SecurityError')
      }
      button.click()
    })
    await page.getByRole('alert').waitFor()
    assert.deepEqual(await history(), { calls: [], ids: [] })
  })

  await t.test('another tab updating the same template invalidates the prior recipient', async (t) => {
    const { page, menu, stages, prepare, history } = await setup(t, [workflow])
    const peer = await page.context().newPage()
    await peer.goto(origin)
    await menu.selectOption(workflow.id)
    await stages.last().check()
    const revised = { ...workflow, goal: 'Revised goal', steps: [...workflow.steps].reverse() }
    await peer.evaluate(([key, row]) => localStorage.setItem(key, JSON.stringify([row])), [key, revised])
    await page.getByRole('alert').waitFor()
    assert.ok(await prepare.isDisabled())
    await menu.selectOption(workflow.id)
    await page.getByText(revised.goal).waitFor()
    assert.ok(await prepare.isDisabled())
    await stages.last().check()
    // Force the gap before a storage event could be delivered.
    await prepare.evaluate((button, key) => {
      localStorage.removeItem(key)
      button.click()
    }, key)
    await page.getByRole('alert').waitFor()
    assert.deepEqual(await history(), { calls: [], ids: [] })
  })

  await t.test(
    'compact mobile previews repairs and resets the choice on item or project changes',
    async (t) => {
      const draft = {
        ...workflow,
        goal: ' ',
        steps: [
          stage('first', 'old', { title: '' }),
          stage('second', 'missing'),
          stage('third', ''),
          stage('fourth', 'dev', { title: 'LongTitle'.repeat(32) }),
        ],
      }
      const { page, render, menu, stages, prepare, history, initial, storage } = await setup(t, [draft], true)
      const issue = { ...item, kind: 'issue', repo: 'Fork/' + 'store'.repeat(20) }
      await render(issue)
      await page.getByText('https://github.com/' + issue.repo + '/issues/42', { exact: true }).waitFor()
      await menu.selectOption(draft.id)
      for (const message of [
        'Add a mission goal',
        'Add a stage goal',
        'Finn (archived)',
        'Owner unavailable',
        'Unassigned',
        'June · Developer · ui',
      ])
        await page.getByText(message).waitFor()
      assert.ok(await page.getByRole('dialog').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      assert.ok(await page.locator('.ms-gh-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      await stages.last().check()
      assert.ok(await prepare.isEnabled())
      await render({ ...issue, number: 43 })
      assert.equal(await menu.inputValue(), '')
      await menu.selectOption(draft.id)
      await stages.first().check()
      await render({ ...issue, number: 43 }, { ...project, id: 'other' })
      assert.equal(await menu.inputValue(), '')
      assert.deepEqual(await history(), { calls: [], ids: [] })
      assert.deepEqual(await storage(), initial)
    },
  )

  await t.test(
    'empty, ambiguous and invalid sources cannot launch or replace an existing draft',
    async (t) => {
      const { page, button, render, history, storage, initial, menu } = await setup(t, [
        {},
        workflow,
        workflow,
      ])
      assert.equal(await menu.count(), 0)
      await page.getByText('Save as template', { exact: true }).waitFor()
      await button('Open planner').click()
      await render({ ...item, repo: 'invalid/repo/path' })
      await page.getByRole('alert').waitFor()
      assert.equal(await page.getByText(/https:/).count(), 0)
      await button('Close').click()
      assert.deepEqual(await history(), {
        calls: [{ panel: { kind: 'missions', tab: 'plan' } }, 'closed'],
        ids: [],
      })
      assert.deepEqual(await storage(), initial)
    },
  )
})
