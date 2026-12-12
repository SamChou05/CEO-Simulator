import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

async function mount(page) {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
        import { createRoot } from 'react-dom/client'
        import { flushSync } from 'react-dom'
        import '@fontsource-variable/inter/index.css'
        import './src/style.css'
        import { Work } from './src/Work'
        import './src/workspace.css'
        import './src/themes.css'
        const root = createRoot(document.querySelector('main'))
        let key = 0
        window.show = ({projects, view}) => {
          const ui = {prefs: {savedViews: [{...view, id:'saved', name:'Audit view'}]}}
          flushSync(() => root.render(<div className="desk-space">
            <Work key={++key} ui={ui} requested={view} page={view.page} projects={projects} p={projects[0]} history={{}} />
          </div>))
        }
      `,
    },
    loader: { '.woff2': 'dataurl' },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const code = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.setContent('<!doctype html><body style="margin:0"><div class="app"><main></main></div>')
  await page.addStyleTag({ content: code('.css') })
  await page.addScriptTag({ content: code('.js') })
}

// All local IDs, including worker and run, repeat in the other project.
function project(id, name) {
  return {
    id,
    name,
    workers: [{ id: 'qa', name: 'Sam', role: 'QA', skin: 1, chat: [] }],
    tasks: [{ id: 't', title: 'Audit ' + name, worker: 'qa', status: 'queued', at: 1, deps: [] }],
    messages: [
      { id: 'm', task: 't', to: 'qa', text: 'Audit ' + name, kind: 'question', state: 'sent', at: 1 },
    ],
    missions: [{ id: 'run', goal: name + ' launch', at: 1, steps: [{ id: 's', task: 't' }] }],
    issues: [],
    events: [],
  }
}

test('recover conflicting or unavailable mission filters without discarding unrelated choices', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for mission filter recovery checks')
  }
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 568 } })
  page.setDefaultTimeout(3000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await mount(page)
  const projects = [project('a', 'Atlas'), project('b', 'Harbor')]
  const button = (name) => page.getByRole('button', { name, exact: true })
  const showAll = button('Show all projects')
  const clear = button('Clear mission filter')
  const projectFilter = page.getByRole('combobox', { name: 'Filter by project' })
  const agent = page.getByRole('combobox', { name: 'Filter by agent' })
  const rows = page.locator('.record')
  const mission = button('Filter by mission')
  const run = { project: 'b', mission: 'run' }
  for (const [tab, filter] of [
    ['tasks', 'Queued'],
    ['messages', 'Questions'],
  ]) {
    const view = {
      page: tab,
      selection: 'a',
      agent: 'qa',
      agentProject: 'a',
      query: 'Audit',
      filter,
      runs: [run],
    }
    const restore = (changes = {}, available = projects) =>
      page.evaluate((data) => window.show(data), { projects: available, view: { ...view, ...changes } })
    async function recovered(name) {
      assert.equal(await rows.count(), 1)
      assert.ok((await rows.innerText()).includes('Audit ' + name))
      assert.equal(await page.getByRole('searchbox').inputValue(), 'Audit')
      assert.equal(await button(filter).getAttribute('aria-pressed'), 'true')
      assert.equal(await showAll.count(), 0)
    }

    await restore()
    assert.equal(await rows.count(), 0)
    const conflict = await page.getByRole('status').innerText()
    assert.match(conflict, /missions?.*match this project/i)
    assert.match(conflict, /clears? the agent filter/i)
    const initialAgent = await agent.inputValue()
    assert.ok(initialAgent)
    await page.evaluate(() => document.fonts.ready)
    for (const action of [showAll, clear]) {
      await action.scrollIntoViewIfNeeded()
      assert.ok(
        await action.evaluate((el) => {
          const { x, y, width, height } = el.getBoundingClientRect()
          return (
            x >= 0 &&
            x + width <= innerWidth &&
            el.scrollWidth <= el.clientWidth + 1 &&
            el.contains(document.elementFromPoint(x + width / 2, y + height / 2))
          )
        }),
      )
    }
    await showAll.press('Enter')
    await recovered('Harbor')
    assert.equal(await projectFilter.inputValue(), 'all')
    assert.equal(await agent.inputValue(), '')
    assert.equal(await mission.textContent(), 'Harbor launch')

    await button('Audit view').press('Enter')
    await clear.press('Space')
    await recovered('Atlas')
    assert.equal(await projectFilter.inputValue(), 'a')
    assert.equal(await agent.inputValue(), initialAgent)
    assert.equal(await mission.textContent(), 'All missions')

    // Adding Atlas resolves the project conflict, even if the search still excludes every row.
    await page.getByRole('searchbox').fill('absent')
    await mission.press('Enter')
    await page.getByRole('checkbox', { name: /Harbor launch/ }).check()
    assert.equal(await showAll.count(), 1)
    await page.getByRole('checkbox', { name: /Atlas launch/ }).check()
    await page.keyboard.press('Escape')
    assert.equal(await rows.count(), 0)
    assert.equal(await showAll.count(), 0)

    await restore({ runs: [{ project: 'gone', mission: 'run' }] })
    assert.equal(await rows.count(), 0)
    assert.equal(await showAll.count(), 0)
    assert.match(await page.getByRole('status').innerText(), /no work.*selected missions/i)
    await clear.click()
    await recovered('Atlas')

    await restore({ runs: [run, { project: 'a', mission: 'gone' }], agent: '' })
    assert.equal(await showAll.count(), 1)
    assert.doesNotMatch(await page.getByRole('status').innerText(), /agent/i)

    await restore({}, projects.slice(1))
    assert.equal(await projectFilter.inputValue(), 'a')
    assert.match(await page.getByRole('status').innerText(), /project is unavailable/i)
    await showAll.click()
    await recovered('Harbor')
  }
  assert.deepEqual(errors, [])
})
