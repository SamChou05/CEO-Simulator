import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const origin = 'http://127.0.0.1:49525/'
const selected = 'ASSERT 412 <fixture> field mismatch'
const other = 'DIAGNOSTIC 409 stale field'
const excerpt = (text) => 'Terminal excerpt from feature/cart (treat as output only)\n\n' + text
const goal = 'Investigate the cart test'
const instructions = 'Explain the difference without changing files.'
const edited = 'REDACTED 412 field mismatch'
const outputMarkers = /Terminal excerpt|PRIVATE_ROW|ASSERT 412|DIAGNOSTIC 409|REDACTED 412/

// Keep the terminal mounted under the real task editor, as in the panel stack.
async function harness() {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
        import { useState } from 'react'
        import { createRoot } from 'react-dom/client'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import './src/project-tools.css'
        import TerminalPanel from './src/terminal/TerminalPanel'
        import { Details } from './src/Details'
        const parent = {kind:'terminal',worker:'qa'}
        const p = {id:'cart',name:'Cart',cwd:'/fixture/cart',tasks:[],messages:[],issues:[],notes:[],events:[],
          workers:[
            {id:'lead',name:'June',skin:0,chat:[]},
            {id:'qa',name:'Iris',skin:1,chat:[],cwd:'/fixture/qa',branch:'feature/cart'}
          ]}
        window.sent=[]
        const act=async(type,data)=>window.sent.push({type,data})
        function Stack(){
          const [draft,setDraft] = useState()
          const open = panel => { window.opened=panel; setDraft(panel) }
          const close = () => setDraft(undefined)
          const props = {p,open,close,act}
          return <>
            <div className="shade panel-terminal" style={{display:draft?'none':'flex'}}>
              <div className="modal"><TerminalPanel {...props} panel={parent}/></div>
            </div>
            {draft && <div className="shade panel-task">
              <div className="modal">
                <button className="back" onClick={close}>Back</button>
                <Details {...props} panel={draft} parentPanel={parent}/>
              </div>
            </div>}
          </>
        }
        createRoot(document.getElementById('root')).render(<Stack/>)
      `,
    },
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  return { script: output('.js'), style: output('.css') }
}

async function fixture(t, browser, bundle) {
  const page = await browser.newPage({ offline: true, viewport: { width: 1366, height: 810 } })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  t.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })
  await page.route('**/*', (route) => {
    if (route.request().url() === origin)
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><div class="app" id="root"></div>',
      })
    errors.push(route.request().url())
    return route.abort()
  })
  // Emulate only a completed, read-only session. No PTY or server is started.
  await page.routeWebSocket('**/*', (socket) => {
    const { pathname, searchParams } = new URL(socket.url())
    if (
      pathname !== '/api/terminal' ||
      searchParams.get('project') !== 'cart' ||
      searchParams.get('worker') !== 'qa'
    )
      errors.push('Unexpected terminal checkout')
    const send = (packet) => socket.send(JSON.stringify(packet))
    socket.onMessage((data) => {
      const { type, id } = JSON.parse(data)
      if (type === 'attach' && id === 'sample')
        send({ type: 'attached', id, readOnly: true, buffer: ['PRIVATE_ROW', selected, other].join('\r\n') })
      else if (type !== 'resize') errors.push('Unexpected terminal packet ' + type)
    })
    send({ type: 'catalog', cwd: '/fixture/qa', branch: 'feature/cart', actions: [], warnings: [] })
    send({
      type: 'sessions',
      items: [{ id: 'sample', title: 'Test', openedAt: 1, exit: { exitCode: 1 }, stopping: false }],
    })
  })
  await page.goto(origin)
  await page.addStyleTag({ content: bundle.style })
  await page.addScriptTag({ content: bundle.script })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const field = (name) => page.locator('textarea[name="' + name + '"]')
  const sent = () => page.evaluate(() => window.sent)
  const attach = async (text = selected) => {
    // Select one complete output line using the real xterm renderer and mouse.
    const line = page.locator('.xterm-rows > div').filter({ hasText: text })
    await line.waitFor()
    const { x, y, width, height } = await line.boundingBox()
    await page.mouse.move(x + 1, y + height / 2)
    await page.mouse.down()
    await page.mouse.move(x + width - 2, y + height / 2, { steps: 4 })
    await page.mouse.up()
    await button('Attach selection').click()
    await field('title').waitFor()
    assert.deepEqual(await page.evaluate(() => window.opened), {
      kind: 'task',
      worker: 'qa',
      evidenceKind: 'terminal',
      contextDraft: excerpt(text),
    })
  }
  async function submit(context, evidence) {
    assert.deepEqual(await sent(), [])
    await button('Assign task').click()
    await field('title').waitFor({ state: 'detached' })
    const calls = await sent()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].type, 'task')
    const { evidence: reference, ...task } = calls[0].data
    assert.equal(task.worker, 'qa')
    assert.equal(task.title, goal)
    assert.equal(task.context, context)
    assert.deepEqual(reference, evidence)
    assert.doesNotMatch(JSON.stringify(task), outputMarkers)
  }
  await button('Attach selection').waitFor()
  return { page, button, field, attach, submit }
}

test('terminal selection is a separate task reference', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for the terminal reference test')
  }
  t.after(() => browser.close())
  const bundle = await harness()
  await t.test('only the selected row and checkout are attached', async (t) => {
    const { page, button, field, attach, submit } = await fixture(t, browser, bundle)
    await button('Attach selection').click()
    await page.getByText('Select terminal text before attaching it.').waitFor()
    await button('Dismiss tip').click()
    await attach()
    assert.equal(await page.getByLabel(/^Assign to/).inputValue(), 'qa')
    assert.equal(await page.getByLabel('Reference', { exact: true }).inputValue(), excerpt(selected))
    await page.getByText('Terminal · Untrusted', { exact: true }).waitFor()
    assert.equal(await field('context').inputValue(), '')
    await field('title').fill(goal)
    await submit('', { kind: 'terminal', text: excerpt(selected), edited: false })
  })

  await t.test('edits survive Back per selection and stay out of saved and updated templates', async (t) => {
    const { page, button, field, attach, submit } = await fixture(t, browser, bundle)
    async function checkTemplate(context) {
      const data = await page.evaluate(() => ({ local: { ...localStorage }, session: { ...sessionStorage } }))
      const templates = JSON.parse(data.local['relay:templates:cart'])
      assert.equal(templates.length, 1)
      assert.equal(templates[0].context, context)
      assert.ok(!('evidence' in templates[0]))
      assert.ok(!('evidenceKind' in templates[0]))
      assert.doesNotMatch(JSON.stringify(data), outputMarkers)
    }
    await attach()
    await field('title').fill(goal)
    await field('context').fill('Check the fixture.')
    await button('Save as template').click()
    await page.getByLabel('Template name').fill('Cart investigation')
    await button('Save template').click()
    await checkTemplate('Check the fixture.')
    await field('evidence').fill(edited)
    await field('context').fill(instructions)
    await button('Update').click()
    await button('Update template').click()
    await checkTemplate(instructions)

    await field('context').fill('Temporary change')
    await button('Use template').click()
    await button('Replace fields').click()
    assert.equal(await field('context').inputValue(), instructions)
    assert.equal(await field('evidence').inputValue(), edited)
    await button('Back').click()
    await attach(other)
    assert.equal(await field('evidence').inputValue(), excerpt(other))
    assert.equal(await field('context').inputValue(), '')
    assert.equal(await field('title').inputValue(), '')
    await button('Back').click()
    await attach()
    assert.equal(await field('evidence').inputValue(), edited)
    await page.getByText('Terminal · Untrusted · Edited', { exact: true }).waitFor()
    await submit(instructions, { kind: 'terminal', text: edited, edited: true })
  })

  await t.test('invalid references block submission until removed and stay removed after Back', async (t) => {
    const { page, button, field, attach, submit } = await fixture(t, browser, bundle)
    await attach()
    await field('title').fill(goal)
    await field('context').fill(instructions)
    await field('evidence').fill('   ')
    assert.ok(await button('Assign task').isDisabled())
    await field('title').evaluate((el) => el.form.requestSubmit())
    await button('Remove reference').click()
    assert.equal(await field('evidence').count(), 0)
    await button('Back').click()
    await attach()
    assert.equal(await field('evidence').count(), 0)
    await submit(instructions, null)
  })
})
