// Real production designers and stored drafts. Both profiles and generation replies are synthetic.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const cli = `#!/usr/bin/env node
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const {id,method}=JSON.parse(line)
  if(id==null)return
  let result={}
  if(method==='account/read'){
    const home=process.env.CODEX_HOME
    const email=(home.endsWith('studio')?'work':'default')+'@synthetic.invalid'
    const account=require('node:fs').existsSync(home+'/signed-out') ? null : {type:'chatgpt',email}
    result={account,requiresOpenaiAuth:true}
  }
  if(method==='config/read')result={config:{}}
  if(method==='model/list')result={data:[]}
  console.log(JSON.stringify({id,result}))
})
`
const layout = {
  name: 'Studio dashboard',
  summary: 'Review the launch.',
  rules: [],
  panels: [],
  components: [
    {
      id: 'studio',
      name: 'Studio',
      location: 'workspace',
      permissions: [],
      source: "function render(){return {state:{},view:{type:'text',text:'Studio check-in'}}}",
    },
  ],
}
const app = {
  name: 'Studio dashboard',
  summary: 'Review the launch.',
  apis: [],
  source: 'function Workspace(){ return <h1>Studio check-in</h1> }',
}
const button = (root, name) => root.getByRole('button', { name, exact: true })
const field = (root, name) => root.getByRole('textbox', { name, exact: true })
const draft = 'Keep my private deadline reminder.'
const error = 'Connect the selected Codex account or choose another one.'

for (const full of [false, true])
  for (const removed of [false, true]) {
    const mode = full ? 'Full workspace' : 'Tools & layout'
    test(
      mode +
        ' protects the request and local previews when a profile is ' +
        (removed ? 'removed' : 'signed out'),
      async (t) => {
        const relay = relayServer('designer-accounts', { built: true, provider: 'fake.cjs' })
        let browser
        t.after(() => relay.cleanup(browser))
        const home = join(relay.home, 'studio')
        mkdirSync(home)
        writeFileSync(relay.env.CODEX_BIN, cli, { mode: 0o700 })
        relay.env.CODEX_HOME = relay.home
        relay.env.RELAY_CODEX_ACCOUNTS = JSON.stringify([{ name: 'Studio', home }])
        const url = await relay.start()
        browser = await chromium.launch({ env: relay.env })
        const page = await browser.newPage({ viewport: { width: 840, height: 560 } })
        page.setDefaultTimeout(12000)
        const requests = [],
          errors = []
        page.on('pageerror', (e) => errors.push(e.message))
        await page.route('**/*', (route) => {
          const r = route.request()
          if (r.url() === url + '/api/workspace-design') {
            const body = r.postDataJSON()
            requests.push(body)
            if (requests.length === 2) return route.fulfill({ status: 400, json: { error } })
            return route.fulfill({ json: { design: full ? app : layout } })
          }
          if (new URL(r.url()).origin === url) return route.continue()
          errors.push(r.url())
          return route.abort()
        })
        const editor = page.getByRole('region', {
          name: full ? 'Build a full workspace' : 'Customize Relay',
          exact: true,
        })
        const picker = editor.getByRole('combobox', { name: 'Codex account' })
        const input = field(editor, 'Describe your workspace')
        const view = button(editor, full ? 'View preview' : 'View workspace')
        const send = button(editor, full ? 'Build frontend' : 'Refine with Codex')
        const saved = () =>
          page
            .getByRole('region', { name: 'Saved designer drafts' })
            .getByText('Saved on this device', { exact: true })
            .waitFor()
        await page.goto(url + '/#start')
        await button(page, 'Operations').click()
        await button(page, 'Build with Codex').click()
        if (full) await button(page, mode).click()
        await picker.selectOption({ label: 'Studio' })
        const id = await picker.inputValue()
        if (!full) await editor.getByRole('checkbox', { name: /Review and repair/ }).uncheck()
        await input.fill('Make a studio dashboard')
        await button(editor, full ? 'Build frontend' : 'Generate with Codex').click()
        await view.waitFor()
        assert.equal(requests[0].account, id)
        await input.fill(draft)
        await saved()
        // The server can discover a lost connection just before the picker updates.
        await input.press('ControlOrMeta+Enter')
        await editor.getByText(error, { exact: true }).waitFor()
        await picker.selectOption('default')
        assert.equal(await editor.getByText(error, { exact: true }).count(), 0)
        await picker.selectOption(id)
        await relay.stop()
        if (removed) relay.env.RELAY_CODEX_ACCOUNTS = '[]'
        else writeFileSync(join(home, 'signed-out'), '1')
        assert.equal(await relay.start(), url)
        const warning = editor.getByRole('status').filter({ hasText: /choose another Codex account/i })
        await warning.waitFor()
        assert.match(await warning.innerText(), removed ? /Unavailable/ : /Signed out/)
        assert.equal(await picker.inputValue(), id)
        assert.equal(await send.isDisabled(), true)
        await input.press('ControlOrMeta+Enter')
        assert.equal(await input.inputValue(), draft)
        assert.equal(await view.isEnabled(), true)

        // Manual edits and recovery never need the selected provider.
        if (full) await button(editor, 'Frontend code').click()
        else await editor.locator('.design-code summary').click()
        const code = field(editor, full ? 'Workspace.tsx' : 'Studio source')
        const original = await code.inputValue()
        if (!full) {
          await code.fill('function render(){return {}}')
          await button(editor, 'Preview code').click()
          assert.equal(await button(editor, 'Fix with Codex').isDisabled(), true)
        }
        await code.fill(original.replace('Studio check-in', 'Local studio changes'))
        await button(editor, full ? 'Preview TSX' : 'Preview code').click()
        await page.getByText('Local studio changes', { exact: true }).waitFor()
        await saved()
        assert.equal(requests.length, 2)
        await page.reload()
        await button(page, 'Build with Codex').click()
        if (full) await button(page, mode).click()
        await button(editor, full ? 'Resume design draft' : 'Resume layout draft').click()
        await page.getByText('Local studio changes', { exact: true }).waitFor()
        await warning.waitFor()
        assert.equal(await input.inputValue(), draft)
        assert.equal(await send.isDisabled(), true)
        assert.equal(requests.length, 2)

        await picker.selectOption('default')
        await warning.waitFor({ state: 'hidden' })
        assert.equal(await send.isEnabled(), true)
        if (full) await send.click()
        else await input.press('ControlOrMeta+Enter')
        await page.getByText('Studio check-in', { exact: true }).waitFor()
        await input.and(page.locator(':placeholder-shown')).waitFor()
        assert.deepEqual(
          requests.map((r) => r.account),
          [id, id, undefined],
        )
        assert.equal(requests[2].request, draft)
        assert.deepEqual(errors, [])
      },
    )
  }
