import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'

test('Files separates text-only agents from project and worktree sharing, including mission filters', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for the Team map')
  }
  t.after(() => browser.close())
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
        import {TeamMap} from './src/office/TeamMap'
        import {missionScope} from './src/missions/scope'
        const root = createRoot(document.getElementById('root'))
        window.actions=[]
        window.show=([p,id])=>flushSync(()=>root.render(<TeamMap p={p} scope={missionScope(p,id)} motion={false} open={panel=>window.actions.push(panel)}/>))
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 1280, height: 860 } })
  page.setDefaultTimeout(3000)
  const errors = []
  page.on('pageerror', (err) => errors.push(err.message))
  await page.setContent(
    '<!doctype html><body style="margin:0"><div id="root" class="desk-space" style="height:100dvh"></div>',
  )
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const p = makeProject('Guides', '/repo', 'main')
  const worker = (name, extra) => ({ id: 'id-' + name, name, role: 'Reviewer', chat: [], skin: 1, ...extra })
  const text = { provider: 'claude', accountId: 'notes', receiveDelegation: false }
  const worktree = { cwd: '/other', branch: 'isolated' }
  p.workers = [
    worker('Ada', { model: 'claude-local' }),
    worker('Ben', { provider: 'codex' }),
    worker('Lee', worktree),
    worker('Kai', text),
    worker('Ren', { ...text, accountId: 'studio', ...worktree }),
    worker('Former', { ...text, archived: true }),
  ]
  p.tasks = ['Ada', 'Kai'].map((name) => ({
    id: 'task-' + name,
    title: 'Review ' + name,
    worker: 'id-' + name,
    status: 'queued',
    deps: [],
  }))
  p.missions = [{ id: 'release', goal: 'Release', at: 1, steps: p.tasks.map((t) => ({ task: t.id })) }]
  const show = (id) => page.evaluate((data) => window.show(data), [p, id])
  await show()
  const button = (name) => page.getByRole('button', { name, exact: true })
  await button('Files').press('Enter')
  const files = page.getByRole('region', { name: 'Agents by checkout' })
  const repo = files.getByRole('region', { name: 'Project checkout · /repo' })
  const tree = files.getByRole('region', { name: 'Worktree · /other' })
  const notes = files.getByRole('region', { name: /Text only.*No checkout/i })
  assert.match(await repo.innerText(), /Shared by 2/)
  assert.match(await tree.innerText(), /1 agent/)
  assert.deepEqual(await notes.locator('.map-card-name strong').allTextContents(), ['Kai', 'Ren'])
  assert.equal(await notes.locator('code').count(), 0)
  assert.doesNotMatch(await notes.innerText(), /Shared by|main|isolated|Former/)
  assert.match(await notes.innerText(), /2 agents/)
  await button('Focus Kai').press('Enter')
  assert.equal(await button('Focus Kai').getAttribute('aria-pressed'), 'true')
  assert.equal(await page.getByRole('button', { name: /Focus checkout peer/ }).count(), 0)
  await button('Open Kai conversation').press('Space')
  assert.deepEqual(await page.evaluate(() => window.actions.splice(0)), [{ kind: 'thread', id: 'id-Kai' }])
  await page.setViewportSize({ width: 320, height: 680 })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  await show('release')
  assert.match(await repo.innerText(), /Outside this mission · Ben/)
  assert.doesNotMatch(await repo.innerText(), /Kai|Ren/)
  assert.equal(await tree.count(), 0)
  assert.match(await notes.innerText(), /1 agent/)
  assert.doesNotMatch(await notes.innerText(), /Ren|Outside this mission|Shared by/)
  assert.equal(await notes.locator('.map-card').count(), 1)
  assert.ok(await files.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await button('Focus Ada').press('Enter')
  await button('Open thread for Ben').press('Enter')
  assert.deepEqual(await page.evaluate(() => window.actions.splice(0)), [{ kind: 'thread', id: 'id-Ben' }])
  p.missions[0].steps = [{ task: 'task-Ada' }]
  await show('release')
  assert.equal(await notes.count(), 0)
  assert.doesNotMatch(await files.innerText(), /Kai|Ren|Text only/)
  p.missions[0].steps = [{ task: 'task-Kai' }]
  await show('release')
  assert.equal(await files.locator('section').count(), 1)
  assert.match(await notes.innerText(), /No access to files or tools/)
  assert.doesNotMatch(await files.innerText(), /Shared by|same checkout|Outside this mission/)
  await button('Open Kai conversation').press('Enter')
  assert.deepEqual(await page.evaluate(() => window.actions.splice(0)), [{ kind: 'thread', id: 'id-Kai' }])
  assert.deepEqual(errors, [])
})
