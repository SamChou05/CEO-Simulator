import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const permission = { id: 'grant', worker: 'lead', kind: 'permission', title: 'Allow inspection?', at: 30 }
const proposal = {
  id: 'review',
  worker: 'lead',
  kind: 'review',
  task: 'plan',
  proposalId: 'draft',
  title: 'Review proposed mission',
  at: 10,
}
const change = {
  id: 'decision-change:later',
  worker: 'lead',
  kind: 'decision change',
  task: 'later',
  title: 'Review the updated policy',
  at: 20,
}

function project(name, issues, status = 'waiting') {
  const worker = { id: 'lead', name: 'Ari', lead: true, role: 'Lead', skin: 1, chat: [] }
  const task = { worker: worker.id, at: 1, deps: [] }
  const tasks = [{ ...task, id: 'later', title: 'Update forms', status }]
  if (issues.some((i) => i.proposalId && !i.closed))
    tasks.push({
      ...task,
      id: 'plan',
      title: 'Plan sign-in',
      status: 'blocked',
      planOnly: true,
      review: true,
      proposal: {
        id: 'draft',
        worker: worker.id,
        goal: 'Add sign-in',
        steps: [{ id: 'one', worker: 'ops', title: 'Verify sign-in', deps: [], codeDeps: [] }],
      },
    })
  return {
    id: name.toLowerCase(),
    name,
    workers: [worker, { ...worker, id: 'ops', name: 'Ops', lead: false }],
    issues: [{ ...permission, id: 'other', worker: 'ops' }, ...issues],
    tasks,
    events: [],
    messages: [],
    notes: [],
  }
}

async function mount(page) {
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import { createRoot } from 'react-dom/client'
        import { flushSync } from 'react-dom'
        import { defaults } from './src/preferences'
        import { ProjectTree } from './src/ProjectTree'
        import Attention from './src/attention/Attention'
        import './src/style.css'
        import './src/workspace.css'
        const root = createRoot(document.querySelector('.app'))
        window.routes = []
        const go = (panel, p) => window.routes.push(['sidebar', p.id, panel])
        const jump = (p, panel) => window.routes.push(['threads', p.id, panel])
        window.show = projects => flushSync(() => root.render(<>
          <aside className="sidebar">
            <ProjectTree projects={projects} current={projects[0]} page="office" ui={{prefs:defaults}} go={go} />
          </aside>
          <Attention p={projects[0]} snapshot={{projects}} panel={{kind:'attention', tab:'threads'}} jump={jump} />
        </>))
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.setContent('<!doctype html><div class="app"></div>')
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
}

test('sidebar and Attention review the same worker blocker', { timeout: 20_000 }, async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for worker review routing')
  }
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.setDefaultTimeout(3000)
  await mount(page)
  // Both projects have an Ari with the same ID. Harbor stays active.
  const harbor = project('Harbor', [permission])
  const sidebar = page.locator('.side-project').filter({ hasText: 'Atlas' })
  const thread = page.locator('.ac-thread').filter({ hasText: 'Atlas' }).filter({ hasText: 'Ari' })
  async function check(atlas, label, id, kind = 'issue') {
    await page.evaluate((projects) => window.show(projects), [harbor, atlas])
    await sidebar.getByRole('button', { name: 'Options for agent Ari' }).click()
    await page.getByRole('menuitem', { name: label, exact: true }).click()
    await thread.getByRole('button', { name: 'Review', exact: true }).click()
    assert.deepEqual(await page.evaluate(() => window.routes.splice(0)), [
      ['sidebar', 'atlas', { kind, id }],
      ['threads', 'atlas', { kind, id }],
    ])
  }

  // The snapshot prepends derived holds even when a review blocks the worker.
  const expired = { ...permission, closed: 'Expired' }
  await check(project('Atlas', [change, expired, proposal]), 'Review decision', proposal.id)
  await check(project('Atlas', [change, proposal, permission]), 'Review permission', permission.id)
  await check(project('Atlas', [expired, change]), 'Review decision', change.id)
  await check(project('Atlas', [expired], 'interrupted'), 'Review · Interrupted', 'later', 'task')
  const guidance = { ...change, id: 'move-brief:later', title: 'Review shared guidance for Update forms' }
  await check(project('Atlas', [guidance], 'queued'), 'Review decision', guidance.id)
  await page.getByRole('button', { name: 'Needs you' }).click()
  await page.locator('.ac-preview').filter({ hasText: 'Shared guidance changed' }).click()
  await page.getByRole('button', { name: 'Review shared guidance · Ari' }).click()
  assert.deepEqual(await page.evaluate(() => window.routes.splice(0)), [
    ['threads', 'atlas', { kind: 'issue', id: guidance.id }],
  ])
  assert.deepEqual(errors, [])
})
