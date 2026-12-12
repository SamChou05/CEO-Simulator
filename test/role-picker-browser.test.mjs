import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const instructions = 'Verify boundaries 🧪\n<img src="invalid" onerror="window.executed=true">'
const role = {
  name: 'Ari',
  role: 'Audit releases',
  instructions,
  model: 'fast',
  effort: 'high',
  lead: true,
  receiveDelegation: false,
  isolated: true,
  skin: 5,
  cwd: '/private',
  goal: 'other goal',
  codex: 'other thread',
  messages: ['private'],
}
const team = {
  id: 'qa',
  name: 'Quality',
  kind: 'team',
  members: [
    role,
    { ...role, name: 'Lin', lead: false, model: 'retired', instructions: '長'.repeat(500) },
    { ...role, name: 'Mo', lead: false, effort: 'xhigh' },
  ],
}
const key = 'relay:teams:v1'

async function fixture() {
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
      import {createRoot} from 'react-dom/client'
      import './src/style.css'
      import {Details} from './src/Details'
      import './src/workspace.css'
      import './src/themes.css'
      const root=createRoot(document.querySelector('.modal'))
      window.calls=[]
      window.opened=[]
      async function act(type,data){
        window.calls.push({type,...data})
        if(type==='listThreads')return [{id:'old',name:'Old thread'}]
        return 'created'
      }
      const p={id:'p',name:'Garden',workers:[{id:'ari',name:'Ari',lead:true,role:'Build',skin:1}],
         issues:[],messages:[],tasks:[],branch:'main'}
      const snapshot={defaultModel:'fast',models:[{id:'fast',name:'Fast',efforts:['low','high'],defaultEffort:'low'}]}
      window.props={p,panel:{kind:'worker'},snapshot}
      window.render=()=>root.render(<Details {...window.props} act={act} open={item=>window.opened.push(item)} close={()=>{}} />)
    `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const code = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  return `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>${code('.css')}</style><div class="shade panel-worker"><div class="modal"></div></div>
    <script>${code('.js')}</script>`
}

test('Add agent role presets', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for role picker browser checks')
  }
  t.after(() => browser.close())
  const body = await fixture()
  async function scenario(name, check, mobile = false) {
    await t.test(name, async (child) => {
      const page = await browser.newPage({
        offline: true,
        isMobile: mobile,
        hasTouch: mobile,
        viewport: mobile ? { width: 360, height: 640 } : { width: 1200, height: 800 },
      })
      child.after(() => page.close())
      page.setDefaultTimeout(3500)
      const errors = []
      page.on('pageerror', (error) => errors.push(error.message))
      await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body }))
      await page.goto('http://127.0.0.1:49311/')
      await page.evaluate(
        ({ mobile, key, team }) => {
          document.documentElement.dataset.theme = mobile ? 'dark' : 'light'
          localStorage.setItem(key, JSON.stringify([team]))
          window.render()
        },
        { mobile, key, team },
      )
      const button = (name) => page.getByRole('button', { name, exact: true })
      const field = (name) => page.getByLabel(name, { exact: true })
      const click = (name) => button(name).click()
      const choose = (i) => field('Team member or role preset').selectOption(JSON.stringify(['qa', i]))
      await check({ page, button, field, click, choose })
      assert.deepEqual(errors, [])
    })
  }
  const start = 'Use a role preset',
    apply = 'Apply role',
    create = 'Create agent'
  await scenario(
    'preview and apply just one member, then create explicitly',
    async ({ page, button, field, click }) => {
      await click(start)
      const preview = page.getByRole('region', { name: 'Role preview' })
      assert.match(await preview.innerText(), /Quality · Ari/)
      assert.equal(await preview.locator('strong').innerText(), role.role)
      assert.deepEqual(await preview.locator('dd').allTextContents(), ['Ari 2', 'fast', 'high'])
      assert.equal(await preview.locator('.rd-copy').textContent(), instructions)
      assert.equal(await preview.locator('img').count(), 0)

      await button(apply).dblclick()
      await button(create).waitFor()
      assert.deepEqual(await page.evaluate(() => window.calls), [])
      assert.equal(await field('Team lead').isChecked(), false)
      assert.equal(await field('Checkout').inputValue(), 'shared')
      await click(create)
      const { calls, opened, raw } = await page.evaluate(
        (key) => ({ calls: window.calls, opened: window.opened, raw: localStorage.getItem(key) }),
        key,
      )
      assert.equal(calls.length, 1)
      const { key: requestId, ...data } = calls[0]
      assert.ok(requestId)
      assert.deepEqual(JSON.parse(JSON.stringify(data)), {
        type: 'worker',
        name: 'Ari 2',
        role: role.role,
        instructions,
        lead: false,
        receiveDelegation: true,
        isolated: false,
        skin: 1,
        model: 'fast',
        effort: 'high',
      })
      assert.deepEqual(opened, [{ kind: 'thread', id: 'created' }])
      assert.equal(raw, JSON.stringify([team]))
    },
  )
  await scenario(
    'preserve manual choices, protect edits and keep imports separate',
    async ({ page, field, click, button, choose }) => {
      await field('Agent name').fill('My agent')
      await field('Role or purpose').fill('My role')
      await field('Team lead').check()
      await field('Checkout').selectOption('isolated')
      await click('Appearance 4')
      await page.locator('.rd-agent-options summary').click()
      await field('Custom instructions').fill('My instructions')
      await field('Model').selectOption('fast')
      await field('Reasoning effort').selectOption('low')
      await click(start)
      await choose(1)
      assert.equal(await button(apply).isDisabled(), true)
      assert.match(await page.getByRole('status').innerText(), /retired/)

      assert.equal(await page.locator('.modal').evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true)
      await page.keyboard.press('Escape')
      assert.equal(await field('Custom instructions').inputValue(), 'My instructions')
      assert.equal(await field('Role or purpose').inputValue(), 'My role')
      assert.equal(await field('Reasoning effort').inputValue(), 'low')
      await click('Import from Codex')
      await field('Codex thread').selectOption('old')
      assert.equal(await button(start).count(), 0)
      assert.equal(await field('Custom instructions').inputValue(), '')
      await click('Create')
      await click(start)
      assert.equal(await button(apply).isDisabled(), true)
      await page.getByRole('checkbox').check()
      await choose(1)
      assert.equal(await button(apply).isDisabled(), true)
      await page.getByRole('checkbox').check()
      // Both taps land at the same screen point. The second now hits the Create button.
      const { x, y, width, height } = await button(apply).boundingBox()
      assert.ok(y >= 0 && y + height <= page.viewportSize().height)
      await page.touchscreen.tap(x + width / 2, y + height / 2)
      await page.touchscreen.tap(x + width / 2, y + height / 2)
      assert.equal(await field('Agent name').inputValue(), 'My agent')
      assert.equal(await field('Team lead').isChecked(), true)
      assert.equal(await field('Checkout').inputValue(), 'isolated')
      assert.equal(await button('Appearance 4').getAttribute('aria-pressed'), 'true')
      assert.equal(await field('Custom instructions').inputValue(), team.members[1].instructions)
      assert.equal(await field('Model').inputValue(), '')
      assert.equal(await field('Reasoning effort').inputValue(), '')
      await page.evaluate(() => {
        window.props.p.workers = [{ id: 'new-lead', name: 'Jo', lead: true }]
        window.render()
      })
      await page.getByRole('alert').waitFor()
      assert.equal(await button(create).isDisabled(), true)
      await click('Import from Codex')
      assert.equal(await field('Agent name').inputValue(), 'Old thread')
      assert.equal(await field('Custom instructions').inputValue(), '')
      assert.deepEqual(await page.evaluate(() => window.calls.map((c) => c.type)), [
        'listThreads',
        'listThreads',
      ])
    },
    true,
  )
  await scenario(
    'require fresh review on library or model changes',
    async ({ page, field, click, button, choose }) => {
      await click(start)
      await choose(2)
      assert.match(await page.getByRole('status').innerText(), /xhigh/)
      await page.getByRole('checkbox').check()
      await page.evaluate((key) => {
        const saved = JSON.parse(localStorage.getItem(key))
        saved[0].members[2].instructions = 'Updated elsewhere'
        localStorage.setItem(key, JSON.stringify(saved))
        window.dispatchEvent(new StorageEvent('storage', { key }))
      }, key)
      await page.getByRole('alert').waitFor()
      assert.equal(await button(apply).isDisabled(), true)
      await choose(2)
      assert.equal(await button(apply).isDisabled(), true)
      await page.getByRole('checkbox').check()
      await click(apply)
      assert.equal(await field('Custom instructions').inputValue(), 'Updated elsewhere')
      assert.equal(await field('Model').inputValue(), 'fast')
      assert.equal(await field('Reasoning effort').inputValue(), '')
      await page.evaluate(() => {
        window.props.snapshot.models = []
        window.render()
      })
      await page.getByRole('alert').waitFor()
      assert.equal(await button(create).isDisabled(), true)
      await click('Use defaults')
      assert.equal(await field('Model').inputValue(), '')
      assert.equal(await button(create).isEnabled(), true)
    },
  )

  for (const missing of ['models', 'efforts']) {
    await scenario(
      'inherited effort when Codex lists no ' + missing,
      async ({ page, button, field, click }) => {
        await page.evaluate((missing) => {
          const { p, snapshot } = window.props
          // The saved project and role both requested high before the catalog changed.
          p.model = 'fast'
          p.effort = 'high'
          if (missing === 'models') {
            snapshot.models = []
            delete snapshot.defaultModel
          } else snapshot.models[0].efforts = []
          window.render()
        }, missing)
        await click(start)
        assert.match(await page.getByRole('status').innerText(), /can’t verify/)
        assert.equal(await button(apply).isDisabled(), true)
        const shown = await page.locator('.rd-role-picker dd').last().innerText()
        assert.equal(shown, 'Default · high')
        await page.getByRole('checkbox').check()
        await click(apply)
        await page.locator('.rd-agent-options summary').click()
        assert.equal(await field('Reasoning effort').locator('option:checked').innerText(), shown)
        await click(create)
        const [{ model, effort }] = await page.evaluate(() => window.calls)
        assert.equal(model, missing === 'models' ? '' : 'fast')
        assert.equal(effort, '')
      },
    )
  }

  await scenario(
    'a retired default cannot silently replace a retired preset model',
    async ({ page, button, field, click, choose }) => {
      await page.evaluate(() => {
        window.props.p.model = 'retired'
        window.render()
      })
      await click(start)
      await choose(1)
      assert.match(await page.getByRole('status').innerText(), /Project default “retired” is unavailable/)
      await page.getByRole('checkbox').check()
      await click(apply)
      assert.equal(await button(create).isDisabled(), true)
      await click('Choose model')
      await field('Model').selectOption('fast')
      assert.equal(await button(create).isEnabled(), true)
      await click(create)
      assert.equal(await page.evaluate(() => window.calls[0].model), 'fast')
    },
  )
  await scenario(
    'offer the picker only on Create, with a distinct demo library',
    async ({ page, button, field, click }) => {
      for (const [target, title] of [
        [{ id: 'ari' }, 'Edit agent'],
        [{ worker: 'ari' }, 'Fork Ari'],
      ]) {
        await page.evaluate((target) => {
          window.props.panel = { kind: 'worker', ...target }
          window.render()
        }, target)
        await page.getByRole('heading', { name: title, exact: true }).waitFor()
        assert.equal(await button(start).count(), 0)
      }
      await page.evaluate(
        ({ role, key }) => {
          window.props.panel = { kind: 'worker' }
          window.props.p.demo = true
          localStorage.setItem(
            key + ':demo',
            JSON.stringify([{ id: 'd', kind: 'role', name: 'Sample', members: [role] }]),
          )
          window.render()
        },
        { role, key },
      )
      await click(start)
      assert.doesNotMatch(await field('Team member or role preset').textContent(), /Quality/)
      assert.match(await page.getByRole('region').innerText(), /Sample · Ari/)
      await click('Back to draft')
      assert.equal(await field('Agent name').inputValue(), '')
      await click(start)
      await click(apply)
      await click(create)
      const [sent] = await page.evaluate(() => window.calls)
      assert.equal(sent.model, '')
      assert.equal(sent.effort, '')
      assert.equal(sent.instructions, instructions)
      assert.equal(sent.lead, false)
    },
  )
})
