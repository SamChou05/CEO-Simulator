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
  await scenario('a repository teammate can work without a checkout', async ({ page, field, click }) => {
    await field('Agent name').fill('Indigo')
    await field('Role or purpose').fill('Research')
    await field('Checkout').selectOption('none')
    const web = field('Allow hosted web search')
    assert.equal(await web.isChecked(), false)
    await web.check()
    await field('Checkout').selectOption('shared')
    assert.equal(await web.count(), 0)
    await field('Checkout').selectOption('none')
    assert.equal(await web.isChecked(), false)
    await web.check()
    await click(create)
    const [sent] = await page.evaluate(() => window.calls)
    assert.equal(sent.modules.sandbox, 'no-checkout')
    assert.ok(sent.modules.tools.includes('web_search'))
    assert.equal(sent.isolated, false)
  })
  await scenario(
    'create a custom role directly without picking a template or a skill',
    async ({ page, field, button, click }) => {
      assert.equal(await page.getByText('Start from').count(), 0)
      for (const label of ['Code review', 'Implement', 'Write tests'])
        assert.equal(await button(label).count(), 0)
      await field('Agent name').fill('Indigo')
      assert.ok(await button(create).isDisabled())
      await field('Role or purpose').fill('Summarize customer interviews')
      assert.ok(await button(create).isEnabled())
      await field('Custom instructions').fill('Group recurring themes and cite the original notes.')
      await click(create)
      const [sent] = await page.evaluate(() => window.calls)
      assert.equal(sent.role, 'Summarize customer interviews')
      assert.equal(sent.instructions, 'Group recurring themes and cite the original notes.')
      assert.equal(sent.modules, undefined)
    },
  )
  await scenario(
    'adapt a project agent without its identity, account or team permissions',
    async ({ page, field, button, click }) => {
      const modules = {
        sandbox: 'read-only',
        tools: ['relay_lookup'],
        skills: [{ name: 'Evidence', version: 3, instructions: 'Cite each source.' }],
      }
      await page.evaluate((modules) => {
        const p = window.props.p
        Object.assign(p.workers[0], {
          role: 'Research markets',
          modules,
          accountId: 'other',
          instructions: 'Track demand.',
          receiveDelegation: false,
          cwd: '/private',
          chat: [{ text: 'private discussion' }],
        })
        for (const [id, extra] of [
          ['gone', { archived: true }],
          ['other', { provider: 'claude' }],
          ['wrong', { threadAccountMismatch: true }],
          ['ambiguous', {}],
          ['ambiguous', {}],
        ])
          p.workers.push({ id, name: id, role: 'Hidden', skin: 2, ...extra })
        window.render()
      }, modules)
      await click(start)
      const list = field('Team member or role preset')
      const project = list.locator('optgroup[label="This project"] option')
      assert.equal(await project.count(), 1)
      const id = await project.getAttribute('value')
      await list.selectOption(id)
      const preview = page.getByRole('region', { name: 'Role preview' })
      assert.match(await preview.innerText(), /Cite each source/)
      assert.doesNotMatch(await preview.innerText(), /private discussion/)
      await page.evaluate(() => {
        window.props.p.workers[0].instructions = 'Track sales trends.'
        window.render()
      })
      await page.getByRole('alert').waitFor()
      assert.ok(await button(apply).isDisabled())
      await list.selectOption(id)
      await click(apply)
      assert.equal(await field('Agent name').inputValue(), 'Ari 2')
      assert.equal(await field('Custom instructions').inputValue(), 'Track sales trends.')
      await field('Role or purpose').fill('Research new product categories')
      await click(create)
      const [sent] = await page.evaluate(() => window.calls)
      assert.equal(sent.role, 'Research new product categories')
      assert.equal(sent.lead, false)
      assert.equal(sent.receiveDelegation, true)
      assert.equal(sent.isolated, false)
      assert.deepEqual(sent.modules, modules)
      assert.doesNotMatch(JSON.stringify(sent), /private|other|chat|fork|parentThread/)
    },
    true,
  )
  await scenario(
    'compose a specialist, save the draft and use its downloaded YAML without sharing permissions',
    async ({ page, button, field, click }) => {
      const yaml = 'Agent YAML'
      const instructions = field('Custom instructions')
      const events = () => page.evaluate(() => window.calls)
      const sprite = () => page.locator('.rd-head canvas').evaluate((el) => el.toDataURL())
      assert.equal(await page.getByRole('button', { name: /^Appearance/ }).count(), 0)
      await page.evaluate(() => {
        window.props.snapshot.models.push({ id: 'gpt-5.4', efforts: ['low', 'high'], defaultEffort: 'low' })
        window.props.p.workers.push({ id: 'scout', name: 'Scout', skin: 1 })
        window.render()
      })
      const pick = async (id, index = 0) => {
        await click(start)
        await field('Team member or role preset').selectOption(JSON.stringify([id, index]))
      }
      await pick('reviewer')
      await click(apply)
      assert.equal(await field('Agent name').inputValue(), 'Scout 2')
      assert.match(await instructions.inputValue(), /without editing/)
      await click('Skills & tools')
      await field('Security').check()
      await click('Apply modules')
      await pick('feature', 1)
      await page.getByRole('checkbox', { name: /Replace my role/ }).check()
      await click(apply)
      assert.equal(await field('Agent name').inputValue(), 'Scout 2')
      assert.match(await instructions.inputValue(), /agreed scope/)
      assert.doesNotMatch(await instructions.inputValue(), /input validation/)
      assert.match(await button('Skills & tools').innerText(), /Security v1/)
      await field('Agent name').fill('Audit')
      await pick('tester')
      await page.getByRole('checkbox', { name: /Replace my role/ }).check()
      await click(apply)
      assert.equal(await field('Agent name').inputValue(), 'Audit')
      assert.match(await instructions.inputValue(), /focused test/)
      await click('Undo role')
      await pick('reviewer')
      await page.getByRole('checkbox', { name: /Replace my role/ }).check()
      await click(apply)
      await click('Skills & tools')
      await field('Performance').check()
      await field('Security').uncheck()
      await field('Publish findings to the project').uncheck()
      await field('Codex sandbox').selectOption('read-only')
      await click('Apply modules')
      const brief = await instructions.inputValue()
      assert.doesNotMatch(brief, /input validation/)
      assert.doesNotMatch(brief, /costly operations/)
      await instructions.fill(brief + '\nCheck the cache.')
      await pick('feature', 1)
      assert.ok(await button(apply).isDisabled())
      await click('Back to draft')
      assert.equal(await instructions.inputValue(), brief + '\nCheck the cache.')
      await field('Team lead').check()
      await field('Receive assignments from lead').uncheck()
      await field('Checkout').selectOption('isolated')
      await page.locator('.rd-agent-options summary').click()
      const initial = await sprite()
      await field('Model').selectOption('gpt-5.4')
      const model = await sprite()
      assert.notEqual(model, initial)
      await field('Reasoning effort').selectOption('high')
      assert.notEqual(await sprite(), model)
      await click('Save as role preset')
      await field('Preset name').fill('Performance review')
      await click('Save preset')
      await page.getByRole('heading', { name: 'Role preset saved' }).waitFor()
      const saved = await page.evaluate((key) => JSON.parse(localStorage.getItem(key))[0], key)
      assert.equal(saved.members[0].lead, false)
      assert.equal(saved.members[0].instructions, brief + '\nCheck the cache.')
      await click('Back to draft')
      await click(yaml)
      const definition = field('Agent definition')
      const original = await definition.inputValue()
      await click('Save version')
      await button('Saved').waitFor()
      await definition.fill(original.replace('Check the cache.', 'Inspect cache hits.'))
      await click('Save version')
      await button('Saved').waitFor()
      await field('Saved versions').selectOption({ label: 'Audit · v1' })
      assert.equal(await definition.inputValue(), original)
      await page.evaluate(() =>
        Object.defineProperty(navigator, 'clipboard', {
          value: {
            writeText: async (text) => {
              window.copied = text
            },
          },
        }),
      )
      await click('Copy YAML')
      assert.equal(await page.evaluate(() => window.copied), await field('Agent definition').inputValue())
      const pending = page.waitForEvent('download')
      await click('Download YAML')
      const download = await pending
      assert.equal(download.suggestedFilename(), 'audit.agent.yaml')
      const file = await download.path()
      assert.doesNotMatch(
        await field('Agent definition').inputValue(),
        /lead|checkout|isolated|accountId|skin/,
      )
      await click('Back to draft')
      await field('Agent name').fill('Draft')
      await field('Checkout').selectOption('shared')
      await field('Team lead').uncheck()
      await field('Receive assignments from lead').check()
      await instructions.fill('My draft')
      await click(yaml)
      await page.locator('input[type=file]').setInputFiles(file)
      await click('Apply YAML')
      assert.equal(await field('Agent name').inputValue(), 'Audit')
      assert.equal(await instructions.inputValue(), brief + '\nCheck the cache.')
      assert.match(await button('Skills & tools').innerText(), /Performance v1.*Read-only/)
      assert.equal(await field('Checkout').inputValue(), 'shared')
      assert.equal(await field('Team lead').isChecked(), false)
      assert.equal(await field('Receive assignments from lead').isChecked(), true)
      assert.deepEqual(await events(), [])
      await click(create)
      const [sent] = await events()
      assert.equal(sent.instructions, brief + '\nCheck the cache.')
      assert.deepEqual(sent.modules, saved.members[0].modules)
      assert.equal(sent.modules.sandbox, 'read-only')
      assert.deepEqual(sent.modules.tools, ['relay_lookup', 'relay_receipt'])
      assert.equal(sent.modules.skills[0].name, 'Performance')
      assert.equal(sent.model, 'gpt-5.4')
      assert.equal(sent.effort, 'high')
    },
  )
  await scenario(
    'YAML errors, incompatible models, undo and explicit creation on a phone',
    async ({ page, field, click, button }) => {
      await page.setViewportSize({ width: 320, height: 568 })
      const fits = async () =>
        assert.ok(
          await page
            .locator('.rd-body,.rd-foot')
            .evaluateAll((rows) => rows.every((el) => el.scrollWidth <= el.clientWidth + 1)),
        )
      await field('Agent name').fill('Nova')
      await field('Role or purpose').fill('Plan events')
      await fits()
      await click('Agent YAML')
      const editor = field('Agent definition')
      await editor.fill('name: Ari\nrole: Review\nlead: true')
      await click('Apply YAML')
      await page.getByRole('alert').waitFor()
      await fits()
      await editor.fill(
        'name: Ari\nrole: Review\nmodel: removed\nskills: [{name: Contracts, version: 4, instructions: Check signatures}]',
      )
      await click('Apply YAML')
      assert.equal(await field('Agent name').inputValue(), 'Ari 2')
      assert.ok(await button(create).isDisabled())
      await click('Use defaults')
      await click('Skills & tools')
      await field('Contracts').uncheck()
      await field('Contracts').check()
      await click('Inspect Contracts')
      await fits()
      await click('Apply modules')
      assert.match(await button('Skills & tools').innerText(), /Contracts v4/)
      await field('Agent name').fill('Later edit')
      await click('Undo role')
      assert.equal(await field('Agent name').inputValue(), 'Later edit')
      assert.equal(await field('Role or purpose').inputValue(), 'Plan events')
      assert.deepEqual(await page.evaluate(() => window.calls), [])
      await fits()
    },
    true,
  )
  await scenario(
    'reusable skills pin revisions across agents and support updating or reverting explicitly',
    async ({ page, field, click, button }) => {
      await field('Agent name').fill('Nova')
      await field('Role or purpose').fill('Manage public APIs')
      await click('Skills & tools')
      await click('New skill')
      await field('Skill name').fill('API contracts')
      await field('Skill instructions').fill('Compare the released API.')
      await click('Save skill')
      assert.ok(await field('API contracts').isChecked())
      await click('Apply modules')
      await click('Save as role preset')
      await field('Preset name').fill('Compatibility')
      await click('Save preset')
      await page.getByRole('heading', { name: 'Role preset saved' }).waitFor()
      await click('Back to draft')
      await page.reload()
      await page.evaluate(() => window.render())
      await click('Skills & tools')
      assert.ok(!(await field('API contracts').isChecked()))
      await click('Inspect API contracts')
      await click('New version')
      await field('Skill instructions').fill('Check API and ABI.')
      await click('Save skill')
      await click('Apply modules')
      assert.match(await button('Skills & tools').innerText(), /API contracts v2/)
      await click(start)
      await page
        .getByRole('region', { name: 'Role preview' })
        .getByText('Compare the released API.')
        .waitFor()
      await page.getByRole('checkbox', { name: /Replace my role/ }).check()
      await click(apply)
      assert.match(await button('Skills & tools').innerText(), /API contracts v1/)
      await click('Skills & tools')
      await field('Version of API contracts').selectOption({ label: 'v2' })
      await click('Apply modules')
      await click(create)
      const [sent] = await page.evaluate(() => window.calls)
      assert.deepEqual(sent.modules.skills, [
        { name: 'API contracts', version: 2, instructions: 'Check API and ABI.' },
      ])
    },
    true,
  )
  for (const mobile of [false, true]) {
    await scenario(
      'opt in to a saved role checkout and undo without losing draft edits on ' +
        (mobile ? 'phone' : 'desktop'),
      async ({ page, button, field, click }) => {
        const preset = {
          id: 'release',
          name: 'Release reviewer',
          kind: 'role',
          members: [{ ...role, instructions: 'Check release notes.' }],
        }
        await page.evaluate(
          ([key, items]) => localStorage.setItem(key, JSON.stringify(items)),
          [key, [preset, team]],
        )
        await field('Agent name').fill('Draft agent')
        await field('Role or purpose').fill('My role')
        await page.locator('.rd-agent-options summary').click()
        await field('Custom instructions').fill('Keep my draft\nincluding this line.')
        await field('Reasoning effort').selectOption('low')
        await click(start)
        const checkout = field('Checkout preference')
        assert.equal(await checkout.inputValue(), 'draft')
        await checkout.selectOption('preset')
        await click('Back to draft')
        assert.equal(await field('Checkout').inputValue(), 'shared')
        assert.equal(await field('Role or purpose').inputValue(), 'My role')
        await click(start)
        assert.equal(await checkout.inputValue(), 'draft')
        await checkout.selectOption('preset')
        assert.ok(await button(apply).isDisabled())
        await page.getByRole('checkbox', { name: /Replace my role/ }).check()
        assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
        if (mobile) await button(apply).tap()
        else await button(apply).press('Enter')
        assert.equal(await field('Agent name').inputValue(), 'Draft agent')
        assert.equal(await field('Checkout').inputValue(), 'isolated')
        assert.equal(await field('Custom instructions').inputValue(), 'Check release notes.')
        assert.equal(await field('Reasoning effort').inputValue(), 'high')
        assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
        await field('Agent name').fill('Later name')
        await field('Receive assignments from lead').uncheck()
        if (mobile) await button('Undo role').tap()
        else await button('Undo role').press('Enter')
        assert.equal(await button('Undo role').count(), 0)
        assert.equal(await field('Agent name').inputValue(), 'Later name')
        assert.equal(await page.locator('.rd-head canvas').count(), 1)
        assert.equal(await field('Receive assignments from lead').isChecked(), false)
        assert.equal(await field('Role or purpose').inputValue(), 'My role')
        assert.equal(await field('Checkout').inputValue(), 'shared')
        assert.equal(await field('Custom instructions').inputValue(), 'Keep my draft\nincluding this line.')
        assert.equal(await field('Model').inputValue(), '')
        assert.equal(await field('Reasoning effort').inputValue(), 'low')
        assert.deepEqual(await page.evaluate(() => window.calls), [])
      },
      mobile,
    )
  }
  await scenario(
    'later edits, including a model and effort pair, survive undo and do not leak across Import',
    async ({ page, button, field, click, choose }) => {
      await field('Role or purpose').fill('Original purpose')
      await click(start)
      const checkout = field('Checkout preference')
      await checkout.selectOption('preset')
      await choose(1)
      assert.equal(await checkout.inputValue(), 'draft')
      await choose(0)
      await page.getByRole('checkbox', { name: /Replace my role/ }).check()
      await click(apply)
      await field('Agent name').fill('Manually chosen')
      await page.locator('.rd-agent-options summary').click()
      await field('Custom instructions').fill('After applying')
      await field('Reasoning effort').selectOption('low')
      await click('Import from Codex')
      assert.equal(await button('Undo role').count(), 0)
      await click('Create')
      await click('Undo role')
      assert.equal(await field('Role or purpose').inputValue(), 'Original purpose')
      assert.equal(await field('Agent name').inputValue(), 'Manually chosen')
      assert.equal(await field('Custom instructions').inputValue(), 'After applying')
      assert.equal(await field('Model').inputValue(), 'fast')
      assert.equal(await field('Reasoning effort').inputValue(), 'low')
      assert.deepEqual(await page.evaluate(() => window.calls.map((c) => c.type)), ['listThreads'])
    },
  )
  await scenario('a file review cannot opt into a different checkout', async ({ page, field, click }) => {
    await page.evaluate(() => {
      window.props.panel = { kind: 'worker', evidenceKind: 'review', file: 'foo.ts' }
      window.render()
    })
    await click(start)
    assert.equal(await field('Checkout preference').count(), 0)
    await click(apply)
    assert.equal(await field('Checkout').count(), 0)
    await click(create)
    assert.equal(await page.evaluate(() => window.calls[0].isolated), false)
  })
  await scenario('holding Enter on Apply cannot create an agent', async ({ page, button, click, field }) => {
    await click(start)
    await button(apply).focus()
    await page.keyboard.down('Enter')
    await field('Agent name').waitFor()
    await page.keyboard.down('Enter')
    await page.keyboard.up('Enter')
    assert.deepEqual(await page.evaluate(() => window.calls), [])
    await field('Agent name').press('Enter')
    assert.deepEqual(await page.evaluate(() => window.calls.map((c) => c.type)), ['worker'])
  })
  await scenario(
    'Undo never restores model settings from a previous account',
    async ({ page, field, click, choose }) => {
      await page.evaluate(() => {
        const { snapshot } = window.props
        const primary = {
          ...snapshot,
          id: 'default',
          name: 'Default',
          provider: 'codex',
          signedIn: true,
          online: true,
        }
        snapshot.accounts = [primary, { ...primary, id: 'studio', name: 'Studio' }]
        window.render()
      })
      await field('Role or purpose').fill('My role')
      await page.locator('.rd-agent-options summary').click()
      await field('Model').selectOption('fast')
      await field('Reasoning effort').selectOption('high')
      await click(start)
      await choose(1)
      await page.getByRole('checkbox', { name: /Replace my role/ }).check()
      await click(apply)
      await field('Codex account').selectOption('studio')
      await click('Undo role')
      assert.equal(await field('Codex account').inputValue(), 'studio')
      assert.equal(await field('Role or purpose').inputValue(), 'My role')
      assert.equal(await field('Model').inputValue(), '')
      assert.equal(await field('Reasoning effort').inputValue(), '')
      assert.deepEqual(await page.evaluate(() => window.calls), [])
    },
  )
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
      assert.equal(await page.locator('.rd-head canvas').count(), 1)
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
