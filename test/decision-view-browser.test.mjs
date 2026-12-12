import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

// Rerender just the incoming project, as Relay does when a new snapshot arrives.
async function fixture() {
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
        import './src/details.css'
        import { DecisionChooser, DecisionRequirements, DecisionHistory } from './src/decision-gates'
        const root = createRoot(document.querySelector('main'))
        window.changes = []
        window.events = []
        const open = panel => window.events.push(panel)
        const confirm = (ref, revision) => window.events.push([ref, revision])
        let selected
        window.render = (options) => {
          const {note, busy, allow = true, status = 'queued', running, extra = [], refs = [{id:'expiry', revision:1}]} = options
          selected ??= options.saved || []
          const task = { id:'work', title:'Implement expiry', status, decisionRefs:refs, assignmentVersion:'current' }
          const p = {
            notes: [note, ...extra, {id:'finding',text:'A finding'}, {id:'gone',text:'Retired',decision:true,withdrawn:true}].filter(Boolean),
            tasks: [
              task,
              { ...task, id:'cancelled', title:'Cancelled task', status:'cancelled' },
              { ...task, id:'updated', title:'Already updated', decisionRefs:[{id:'expiry', revision:2}] },
              { ...task, id:'old', title:'Old attempt', decisionRefs:[], attempts:[{decisionRefs:task.decisionRefs}] },
            ],
            workers:running ? [{run:{task:task.id}}] : []
          }
          function change(refs) {
            selected = refs
            window.changes.push(refs)
            window.render(options)
          }
          flushSync(() => root.render(<>
            <form><DecisionChooser p={p} selected={selected} onChange={change}/></form>
            <div id="requirements"><DecisionRequirements p={p} task={task} open={open} busy={!!busy} onConfirm={allow ? confirm : undefined}/></div>
            <div id="history">{note && <DecisionHistory p={p} note={note} open={open}/>}</div>
          </>))
        }
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const code = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  return `<!doctype html><style>${code('.css')}</style><section class="rd"><main class="rd-body"></main></section>
    <script>${code('.js')}</script>`
}

test('decision views in the task editor and brief', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for decision browser checks')
  }
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 340, height: 700 } })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const body = await fixture()
  await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body }))
  t.beforeEach(() => page.goto('http://127.0.0.1:49312/'))
  const render = (note, state = {}) => page.evaluate((data) => window.render(data), { note, ...state })
  const v1 = { id: 'expiry', decision: true, text: 'Expire after one hour.', at: 1000 }
  const v2 = {
    ...v1,
    revision: 2,
    text: 'Expire after five minutes.',
    updatedAt: 2000,
    history: [{ ...v1, revision: 1 }],
  }
  const ref = { id: v1.id, revision: 1 }
  const chooser = page.locator('form')
  const requirements = page.locator('#requirements')
  const history = page.locator('#history')
  const pin = chooser.getByRole('checkbox')
  const use = requirements.getByRole('button', { name: 'Use v2' })
  const changes = () => page.evaluate(() => window.changes)

  await t.test('new pins survive live changes and withdrawn pins can be removed', async () => {
    await render()
    assert.equal(await chooser.innerText(), '')
    await render(v1)
    await chooser.locator('summary').filter({ hasText: 'Require decisions' }).press('Enter')
    await pin.check()
    await render(v2)
    assert.deepEqual(await changes(), [[ref]])
    assert.ok(await pin.isChecked())
    assert.match(await chooser.innerText(), /v1/i)
    assert.match(await chooser.innerText(), /v2/i)
    await pin.uncheck()
    assert.deepEqual(await changes(), [[ref], []])
    await pin.check()
    await render({ ...v2, withdrawn: true })
    assert.match(await requirements.innerText(), /edit the task to remove.*withdrawn/i)
    assert.deepEqual((await changes()).at(-1), [{ id: v1.id, revision: 2 }])
    await pin.press('Space')
    assert.deepEqual((await changes()).at(-1), [])
  })

  await t.test('compare versions, confirm explicitly and link to the source and affected work', async () => {
    await render(v2)
    const comparison = await requirements.innerText()
    assert.ok(comparison.includes(v1.text) && comparison.includes(v2.text))
    assert.ok(!comparison.includes('A finding') && !comparison.includes('Retired'))
    await requirements.getByRole('button', { name: /Open decision/i }).click()
    await use.click()
    await history.locator('summary').first().press('Space')
    assert.ok((await history.innerText()).includes(v1.text))
    assert.equal(await history.getByRole('button').count(), 1)
    await history.getByRole('button', { name: /Implement expiry/ }).click()
    assert.deepEqual(await page.evaluate(() => window.events), [
      { kind: 'brief', id: v1.id },
      [ref, 2],
      { kind: 'task', id: 'work' },
    ])
    await render(v2, { busy: true })
    assert.ok(await use.isDisabled())
  })

  await t.test('a revision arriving mid-click needs a fresh confirmation', async () => {
    await render(v2)
    await use.hover()
    await page.mouse.down()
    await render({ ...v2, revision: 3, text: 'Expire after ten minutes.' })
    await page.mouse.up()
    assert.deepEqual(await page.evaluate(() => window.events), [])
    await requirements.getByRole('button', { name: 'Use v3' }).click()
    assert.deepEqual(await page.evaluate(() => window.events), [[ref, 3]])
  })

  await t.test('active and historical work explain the change without offering an upgrade', async () => {
    for (const state of [{ status: 'working' }, { status: 'blocked' }, { running: true }]) {
      await render(v2, state)
      assert.equal(await use.count(), 0)
      assert.match(await requirements.innerText(), /result.*review/i)
    }
    for (const status of ['completed', 'cancelled']) {
      await render(v2, { status })
      assert.equal(await use.count(), 0)
      assert.match(await requirements.innerText(), /histor/i)
      const affected = history.locator('button').filter({ hasText: 'Implement expiry' })
      assert.equal(await affected.count(), status === 'completed' ? 1 : 0)
    }
  })

  await t.test('missing or invalid sources never substitute current text or authorize a change', async () => {
    for (const [note, state] of [
      [v2, { allow: false }],
      [v2, { extra: [v1] }],
      [v2, { refs: [{ ...ref, revision: 3 }] }],
      [{ ...v2, withdrawn: true }],
      [{ ...v2, decision: false }],
      [{ ...v2, revision: 2.5 }],
      [v1],
      [undefined],
    ]) {
      await render(note, state)
      assert.equal(await requirements.getByRole('button', { name: /Use v/ }).count(), 0)
    }
    await render(v2, { refs: [] })
    assert.equal(await requirements.innerText(), '')
    await render({ ...v2, history: [] })
    assert.match(await requirements.innerText(), /text unavailable/i)
    assert.equal(await requirements.getByText(v2.text, { exact: true }).count(), 1)
  })

  await t.test('editing and restoring a saved v1 pin never accepts v2', async () => {
    const extra = [{ ...v1, id: 'cache', text: 'Cache locally.' }]
    await render(v2, { saved: [ref], extra })
    const saved = chooser.getByRole('checkbox', { name: /one hour/ })
    assert.ok(await saved.isChecked())
    await chooser.getByRole('checkbox', { name: /cache locally/i }).check()
    const other = { id: 'cache', revision: 1 }
    assert.deepEqual((await changes()).at(-1), [ref, other])
    await saved.uncheck()
    await saved.check()
    assert.deepEqual((await changes()).at(-1), [other, ref])
    await render(undefined, { extra })
    await chooser.getByRole('checkbox', { name: /missing/i }).press('Space')
    assert.equal(await chooser.getByRole('checkbox').count(), 1)
    assert.deepEqual((await changes()).at(-1), [other])
  })

  await t.test('long decision text fits narrow screens in both themes', async () => {
    await page.setViewportSize({ width: 320, height: 700 })
    await render({ ...v2, text: 'x'.repeat(200) }, { saved: [ref] })
    await history.locator('summary').press('Space')
    for (const theme of ['light', 'dark']) {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value
      }, theme)
      const overflow = await page
        .locator('main, form, .rd-choices, #requirements, #history')
        .evaluateAll((elements) => elements.some((el) => el.scrollWidth > el.clientWidth))
      assert.equal(overflow, false)
    }
  })
  assert.deepEqual(errors, [])
})
