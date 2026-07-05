import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

async function bundle() {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
      import { createRoot } from 'react-dom/client'
      import './src/style.css'
      import './src/workspace.css'
      import './src/themes.css'
      import Missions from './src/missions/Missions'
      const root = createRoot(document.querySelector('.modal'))
      window.sent = []
      window.update = ([p,snapshot,draft]) => {
        if (draft) localStorage.setItem('relay:missions:draft:'+p.id,JSON.stringify(draft))
        root.render(<Missions p={p} panel={{kind:'missions'}} snapshot={snapshot}
          open={panel=>window.opened=panel} close={()=>root.unmount()}
          act={async(type,data)=>{window.sent.push({type,data});throw Error('Retry fixture')}} />)
      }
      window.addEventListener('keydown',e=>{if(e.key==='Escape'&&!e.defaultPrevented)root.unmount()})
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
    <div class="app"><div class="shade panel-missions"><div class="modal" role="dialog"></div></div></div>
    <script>${code('.js')}</script>`
}

const agent = (id, skin) => ({ id, name: id, skin, role: 'Engineer', chat: [] })
const project = {
  id: 'fixture',
  name: 'Orbit',
  cwd: '/repo',
  workers: [agent('Sam', 1), agent('Ari', 2), { ...agent('Maya', 3), run: { task: 'active' } }],
  tasks: [
    { id: 'active', worker: 'Maya', title: 'Update theme', status: 'working', files: 'src/theme' },
    { id: 'held', worker: 'Sam', title: 'Test layout', status: 'blocked', files: 'lib' },
  ],
  issues: [{ id: 'review', worker: 'Sam', title: 'Review layout', kind: 'review' }],
  messages: [{ id: 'question', kind: 'question', from: 'Ari', to: 'Sam', state: 'sent' }],
  usage: {
    workers: ['Sam', 'Ari', 'Maya'].map((worker) => ({ worker, active: worker === 'Maya' })),
    limits: { concurrent: 3, turns: 8, peer: 2 },
  },
}
const step = (id, worker, files) => ({
  id,
  title: id,
  files,
  worker,
  context: '',
  expected: '',
  review: false,
  deps: [],
  codeDeps: [],
})
const draft = {
  missionId: 'draft',
  goal: 'Ship pricing',
  steps: [
    { ...step('Style', 'Sam', 'src'), review: true },
    step('Implement', 'Ari', 'src/form'),
    { ...step('Check', 'Sam', 'test'), deps: ['Style'], codeDeps: ['Style'] },
  ],
}
const online = { online: true, signedIn: true }

test('advisory launch preview in an isolated planner', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (e) {
    if (!e.message.includes("Executable doesn't exist")) throw e
    return t.skip('Install Playwright Chromium for preflight checks')
  }
  t.after(() => browser.close())
  const body = await bundle()
  async function setup(t, p, plan, mobile = false) {
    const page = await browser.newPage({
      viewport: mobile ? { width: 320, height: 568 } : { width: 1250, height: 810 },
    })
    page.setDefaultTimeout(4000)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    t.after(async () => {
      await page.close()
      assert.deepEqual(errors, [])
    })
    await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body }))
    await page.goto('http://127.0.0.1:49453/')
    if (mobile)
      await page.evaluate(() => {
        document.documentElement.dataset.theme = 'dark'
        document.documentElement.style.setProperty('--accent', '#ae9cff')
      })
    const refresh = (...args) => page.evaluate((args) => window.update(args), args)
    await refresh(p, online, plan)
    const button = (name) => page.getByRole('button', { name, exact: true })
    const toggle = button('Launch preview')
    const launch = button('Launch mission')
    await toggle.waitFor()
    return { page, refresh, button, toggle, launch }
  }

  await t.test(
    'live updates and local comparisons keep project controls and the retry payload intact',
    async (t) => {
      const { page, refresh, button, toggle, launch } = await setup(t, project, draft)
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
      assert.match(await page.locator('.ms-preview-summary').innerText(), /2 independent · 2 of 3 slots free/)
      await toggle.press('Enter')
      const details = page.getByRole('region', { name: 'Launch details' })
      const content = await details.innerText()
      for (const fact of [
        'Stages 1, 2 · No prerequisites',
        'Your review',
        'verified commit',
        'Busy',
        'One at a time',
        'Turns 8',
        'Peer turns 2',
        'Possible overlaps',
      ])
        assert.ok(content.includes(fact), fact)
      for (const [name, kind, id] of [
        ['Review layout', 'issue', 'review'],
        ['Waiting for a reply', 'message', 'question'],
        ['Update theme · src/theme (working)', 'task', 'active'],
      ]) {
        await button(name).click()
        assert.deepEqual(await page.evaluate(() => window.opened), { kind, id })
      }
      const cap = page.getByLabel('Try a concurrent turn cap')
      await cap.fill('-1')
      await page.getByText(/whole number/).waitFor()
      await cap.fill('1')
      await page.getByText('Preview only · 0 free slots').waitFor()
      await cap.fill('0')
      await page.getByText('Preview only · no slot cap').waitFor()
      await cap.fill('6')
      await page.getByText('Preview only · 5 free slots').waitFor()
      assert.equal(await page.getByText(/2 of 3 slots free/).count(), 1)
      await refresh({ ...project, usage: undefined }, { online: false })
      await page.getByText(/Codex offline/).waitFor()
      await page.getByText('Preview only · free slots unknown').waitFor()
      await refresh({ ...project, paused: true }, { online: true, signedIn: false })
      await page.getByText(/Codex signed out/).waitFor()
      await page.getByText(/Project paused/).waitFor()
      assert.deepEqual(await page.evaluate(() => window.sent), [])
      assert.deepEqual(
        await page.evaluate(() => JSON.parse(localStorage.getItem('relay:missions:draft:fixture'))),
        draft,
      )
      await launch.click()
      await page.getByText('Retry fixture').waitFor()
      await launch.click()
      assert.deepEqual(
        await page.evaluate(() => window.sent),
        Array(2).fill({ type: 'launchMission', data: draft }),
      )
    },
  )

  await t.test('320×568 dark mode, keyboard return, file and owner corrections', async (t) => {
    const { page, button, toggle, launch } = await setup(t, project, draft, true)
    const fieldVisible = async (name) => {
      const field = page.locator('[name=' + name + ']:focus')
      await field.waitFor()
      assert.ok(
        await field.evaluate((el) => {
          const box = el.getBoundingClientRect()
          return (
            box.bottom <= document.querySelector('.ms-preflight').getBoundingClientRect().top &&
            box.top >= document.querySelector('.missions').getBoundingClientRect().top
          )
        }),
        name + ' hidden behind footer',
      )
    }
    const fits = async () =>
      assert.ok(
        await page.evaluate(() =>
          [...document.querySelectorAll('.missions,.ms-preflight,.ms-preview-details')].every(
            (el) => el.scrollWidth <= el.clientWidth,
          ),
        ),
      )
    await fits()
    await toggle.click()
    await fits()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Escape')
    assert.ok(await toggle.evaluate((el) => el === document.activeElement))
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
    await toggle.press('Space')
    await button('Stage 2 · src/form').click()
    await fieldVisible('files')
    assert.equal(await page.locator('[name=title]').inputValue(), 'Implement')
    await page.locator('[name=files]').fill('form')
    await page.getByText(/1 overlap ·/).waitFor()
    await toggle.click()
    await button('Change owner for stage 3').click()
    await fieldVisible('worker')
    assert.equal(await page.locator('[name=title]').inputValue(), 'Check')
    await fits()
    assert.ok(await launch.isEnabled())
    assert.deepEqual(await page.evaluate(() => window.sent), [])
  })

  await t.test('a single valid demo stage launches directly without opening the preview', async (t) => {
    const plan = { ...draft, steps: [step('Read', 'Sam', '')] }
    const { page, launch } = await setup(
      t,
      {
        ...project,
        demo: true,
        workers: [agent('Sam', 1)],
        usage: undefined,
        tasks: [],
        messages: [],
        issues: [],
      },
      plan,
      true,
    )
    await page.getByText(/Demo tasks use no model calls/).waitFor()
    await launch.click()
    await page.getByText('Retry fixture').waitFor()
    assert.deepEqual(await page.evaluate(() => window.sent), [{ type: 'launchMission', data: plan }])
  })
})
