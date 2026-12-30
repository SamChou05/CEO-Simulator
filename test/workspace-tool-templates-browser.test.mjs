import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { testComponentApi } from '../server/component-api.mjs'

const sourceSpace = 'custom-11111111-1111-4111-8111-111111111111'
const otherSpace = 'custom-22222222-2222-4222-8222-222222222222'
const storage = (space) => 'relay:interface:v1:' + space
const stateKey = JSON.stringify([sourceSpace, 'existing'])
const saved = {
  name: 'Saved design',
  summary: 'Existing workspace tools.',
  rules: [{ target: 'title', css: 'color:#123456' }],
  panels: [
    { location: 'workspace', css: '', items: [{ kind: 'heading', label: 'Existing panel', css: '' }] },
  ],
  components: [
    {
      id: 'existing',
      name: 'Existing counter',
      location: 'workspace',
      source:
        "function render({state}) {return {state,view:{type:'text',text:'Existing count '+(state.count ?? 0)}}}",
    },
  ],
}
const original = {
  current: saved,
  data: { [stateKey]: JSON.stringify({ count: 17, note: 'private-component-note' }) },
  savedAt: 1234,
  history: [{ current: { ...saved, name: 'Private previous design' }, data: {} }],
}
const api = {
  id: 'increment',
  description: 'Increment this tool’s counter.',
  resources: ['store'],
  files: [],
  inputs: [],
  source: 'function handle({store}) {const count=(store.count??0)+1; return {data:{count},store:{count}}}',
  tests: [{ input: '{}', expect: '{"count":1}' }],
}
const imported = {
  name: 'Portable counter',
  summary: 'Count checks in a workspace.',
  rules: [{ target: 'header', css: 'color:#116655' }],
  panels: [{ location: 'workspace', css: '', items: [{ kind: 'text', label: 'Imported panel', css: '' }] }],
  components: [
    {
      id: 'portable',
      name: 'Portable counter',
      location: 'workspace',
      permissions: ['api'],
      apis: [api],
      checks: [{ id: 'increment', value: 'true', expect: 'New count 1', operation: 'api' }],
      source: `function render({state,event}) {
        const request = event?.id === 'increment' && !event.result ? {kind:'api',id:'increment',input:{}} : null
        if (event?.result) state.message = event.result.ok ? 'New count '+event.result.data.count : 'Access declined'
        return {state,request,view:{type:'column',children:[
          {type:'button',id:'increment',text:'Increment counter'},
          {type:'text',text:state.message ?? 'Ready to count'}
        ]}}
      }`,
    },
  ],
}
const template = { format: 'relay-workspace-template', version: 1, workspace: 'custom', design: imported }
const jsonFile = (content) => ({
  name: 'workspace.json',
  mimeType: 'application/json',
  buffer: Buffer.isBuffer(content)
    ? content
    : Buffer.from(typeof content === 'string' ? content : JSON.stringify(content)),
})

async function bundle() {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const options = {
    absWorkingDir: root,
    format: 'esm',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  }
  const [app, worker] = await Promise.all([
    build({
      ...options,
      jsx: 'automatic',
      stdin: {
        loader: 'tsx',
        resolveDir: root,
        contents: `
          import { useLayoutEffect, useRef, useState } from 'react'
          import { createRoot } from 'react-dom/client'
          import { DesignContext, DesignSlot, DesignReview, DesignStyle,
            useWorkspaceDesign } from './src/design/WorkspaceDesign'
          import ToolTemplates from './src/design/templates/ToolTemplates'

          function Dialog({close}) {
            const ref = useRef(null)
            useLayoutEffect(() => {
              const dialog = ref.current
              dialog.showModal()
              return () => dialog.close()
            }, [])
            return <dialog ref={ref} aria-label="Workspace tools" onCancel={e => {
              e.preventDefault()
              close()
            }}>
              <button type="button" onClick={close}>Close tools</button>
              <ToolTemplates close={close}/>
            </dialog>
          }

          function App({space}) {
            const state = useWorkspaceDesign(space)
            const [open, show] = useState(false)
            const propose = (...args) => {
              window.proposals++
              return state.propose(...args)
            }
            return <DesignContext.Provider value={{...state, space, propose, refreshSnapshot: async () => true}}>
              <div className="desk-home" data-design-space={space}>
                <div className="desk-stage">
                  <header className="desk-top">Workspace header</header>
                  <div className="desk-heading"><h1>Test workspace</h1></div>
                  <section className="desk-body">
                    <DesignStyle/>
                    <button type="button" onClick={() => show(true)}>Workspace tools</button>
                    <DesignSlot location="workspace"/>
                    <DesignReview/>
                    {state.undo && <button type="button" onClick={state.undo}>Undo design</button>}
                  </section>
                </div>
              </div>
              {open && <Dialog close={() => show(false)}/>}
            </DesignContext.Provider>
          }
          const root = createRoot(document.getElementById('root'))
          window.proposals = 0
          window.showWorkspace = (space) => root.render(<App key={space} space={space}/>)
        `,
      },
    }),
    build({ ...options, entryPoints: ['src/design/runtime/worker.ts'] }),
  ])
  return {
    '/app.js': app.outputFiles.find((file) => file.path.endsWith('.js')).text,
    '/app.css': app.outputFiles.find((file) => file.path.endsWith('.css')).text,
    '/worker.ts': worker.outputFiles[0].text,
  }
}

test('workspace tool templates', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for workspace template tests')
  }
  t.after(() => browser.close())
  const assets = await bundle()
  const origin = 'https://relay.invalid'

  async function setup(t, beforeCheck = async () => {}) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, acceptDownloads: true })
    const attempts = []
    const unexpected = []
    const errors = []
    context.on('weberror', (error) => errors.push(error.error().message))
    t.after(async () => {
      await context.close()
      assert.deepEqual(errors, [])
      assert.deepEqual(unexpected, [])
    })
    await context.route('**/*', async (route) => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin === origin && request.method() === 'GET') {
        if (url.pathname === '/') {
          return route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
              <link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script>`,
          })
        }
        if (Object.hasOwn(assets, url.pathname)) {
          return route.fulfill({
            contentType: url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript',
            body: assets[url.pathname],
          })
        }
      }
      if (request.url() === origin + '/api/component-api/test' && request.method() === 'POST') {
        const body = request.postDataJSON()
        attempts.push(body)
        await beforeCheck()
        try {
          return await route.fulfill({ json: { result: await testComponentApi(body) } })
        } catch (error) {
          return route.fulfill({ status: 422, json: { error: error.message } })
        }
      }
      unexpected.push(request.method() + ' ' + request.url())
      await route.abort()
    })

    const page = await context.newPage()
    page.setDefaultTimeout(8000)
    await page.addInitScript(
      ({ key, current }) => {
        localStorage.setItem(key, JSON.stringify(current))
        localStorage.setItem('relay:desk-data', 'private-workspace-record')
        localStorage.setItem('relay:settings', 'private-account-setting')
      },
      { key: storage(sourceSpace), current: original },
    )
    await page.goto(origin)
    await page.evaluate((space) => window.showWorkspace(space), sourceSpace)
    const open = () => page.getByRole('button', { name: 'Workspace tools' }).click()
    const dialog = page.getByRole('dialog', { name: 'Workspace tools' })
    const choose = (content) => dialog.locator('input[type=file]').setInputFiles(jsonFile(content))
    const preview = dialog.getByRole('button', { name: 'Preview template' })
    const stored = (space = sourceSpace) =>
      page.evaluate((key) => JSON.parse(localStorage.getItem(key)), storage(space))
    const proposals = () => page.evaluate(() => window.proposals)
    await open()
    return { page, dialog, open, choose, preview, stored, attempts, proposals }
  }

  await t.test(
    'reviews, previews and installs additively, then downloads definitions for another custom workspace',
    async (t) => {
      const { page, dialog, open, choose, preview, stored, attempts, proposals } = await setup(t)
      const [picker] = await Promise.all([
        page.waitForEvent('filechooser'),
        dialog.getByRole('button', { name: 'Choose template file' }).click(),
      ])
      await picker.setFiles(jsonFile(template))
      await dialog.getByText('Read and write this API’s workspace data', { exact: false }).waitFor()
      await dialog.getByText('Requires approval each time').waitFor()
      await dialog.getByText('Inspect template definitions').click()
      assert.ok((await dialog.locator('pre').innerText()).includes(api.source))
      assert.equal(await proposals(), 0)
      assert.deepEqual(attempts, [])
      assert.deepEqual(await stored(), original)
      await preview.click()
      await dialog.waitFor({ state: 'hidden' })
      const keep = page.getByRole('button', { name: 'Keep design' })
      await keep.waitFor()
      await page.getByText('Existing count 17').waitFor()
      await page.getByText('Imported panel').waitFor()
      assert.equal(
        await page.locator('.desk-top').evaluate((el) => getComputedStyle(el).color),
        'rgb(17, 102, 85)',
      )
      assert.deepEqual(await stored(), original)
      assert.deepEqual(attempts, [{ api }, { api, input: {}, store: {} }])
      await page.getByRole('button', { name: 'Increment counter' }).click()
      await page.getByText('Keep this design to request access.').waitFor()
      assert.equal(await page.getByRole('dialog').count(), 0)

      await open()
      assert.ok(await dialog.getByRole('button', { name: 'Download current design' }).isDisabled())
      assert.ok(await dialog.getByRole('button', { name: 'Choose template file' }).isDisabled())
      await dialog.getByRole('button', { name: 'Close tools' }).click()
      await page.getByRole('button', { name: 'Discard', exact: true }).click()
      await page.getByText('Imported panel').waitFor({ state: 'hidden' })
      assert.deepEqual(await stored(), original)

      await open()
      await choose(template)
      await preview.click()
      await dialog.waitFor({ state: 'hidden' })
      await keep.click()
      await page.getByRole('button', { name: 'Increment counter' }).click()
      const permission = page.getByRole('dialog', { name: 'Allow component action?' })
      await permission.getByRole('button', { name: 'Deny' }).click()
      await page.getByText('Access declined').waitFor()
      const expected = {
        ...saved,
        rules: [...saved.rules, ...imported.rules],
        panels: [...saved.panels, ...imported.panels],
        components: [...saved.components, ...imported.components],
      }
      const installed = await stored()
      assert.deepEqual(installed.current, expected)
      assert.deepEqual(installed.data, original.data)
      assert.deepEqual(installed.history[0], {
        current: saved,
        data: original.data,
        savedAt: original.savedAt,
      })

      await open()
      await choose(template)
      await dialog
        .getByRole('alert')
        .getByText('This workspace already includes these definitions.')
        .waitFor()
      assert.ok(await preview.isDisabled())
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        dialog.getByRole('button', { name: 'Download current design' }).click(),
      ])
      assert.equal(download.suggestedFilename(), 'relay-workspace-template.json')
      const text = await readFile(await download.path(), 'utf8')
      assert.deepEqual(JSON.parse(text), { ...template, design: expected })
      assert.doesNotMatch(text, /private-|Private previous design|11111111/)

      await dialog.getByRole('button', { name: 'Close tools' }).click()
      await page.getByRole('button', { name: 'Undo design' }).click()
      await page.getByText('Imported panel').waitFor({ state: 'hidden' })
      assert.deepEqual(await stored(), original)

      await page.evaluate((space) => window.showWorkspace(space), otherSpace)
      await open()
      const dataTransfer = await page.evaluateHandle((text) => {
        const transfer = new DataTransfer()
        transfer.items.add(new File([text], 'workspace.json', { type: 'application/json' }))
        return transfer
      }, text)
      await dialog.locator('.tool-template-drop').dispatchEvent('drop', { dataTransfer })
      await dataTransfer.dispose()
      await preview.click()
      await dialog.waitFor({ state: 'hidden' })
      await page.getByText('Existing count 0').waitFor()
      assert.equal(await stored(otherSpace), null)
      await keep.click()
      assert.deepEqual((await stored(otherSpace)).current, expected)
      assert.deepEqual((await stored(otherSpace)).data, {})
    },
  )

  await t.test(
    'rejects malformed, foreign, conflicting or oversized files before proposing any preview',
    async (t) => {
      const { dialog, choose, preview, stored, attempts, proposals } = await setup(t)
      const alert = dialog.getByRole('alert')
      const invalid = [
        ['{', /valid JSON/],
        [Buffer.from([0xc3, 0x28]), /UTF-8/],
        [' '.repeat(256 * 1024 + 1), /exceeds the 256 KiB/],
        [JSON.stringify(template).replace('"version":1', '"version":2,"version":1'), /Duplicate JSON fields/],
        [{ ...template, version: 2 }, /supported format/],
        [{ ...template, workspace: 'coding' }, /template is for Coding/],
        [{ ...template, data: {} }, /supported format/],
        [
          { ...template, design: { ...imported, source: 'export default ...' } },
          /invalid design definitions/,
        ],
        [
          { ...template, design: { ...imported, rules: [{ target: 'body', css: 'color:red' }] } },
          /invalid design definitions/,
        ],
        [
          {
            ...template,
            design: {
              ...imported,
              components: [{ ...imported.components[0], apis: [{ ...api, store: {} }] }],
            },
          },
          /invalid design definitions/,
        ],
        [
          {
            ...template,
            design: { ...imported, components: [{ ...imported.components[0], id: 'existing' }] },
          },
          /already used/,
        ],
        [
          { ...template, design: { ...imported, rules: [{ target: 'title', css: 'color:red' }] } },
          /different styles/,
        ],
      ]
      for (const [content, message] of invalid) {
        await choose(content)
        await alert.getByText(message).waitFor()
        assert.ok(!(await preview.count()) || (await preview.isDisabled()))
      }
      await choose(template)
      await preview.waitFor()
      const transfer = await dialog.evaluateHandle(() => {
        const files = new DataTransfer()
        files.items.add(new File(['{}'], 'first.json', { type: 'application/json' }))
        files.items.add(new File(['{}'], 'second.json', { type: 'application/json' }))
        return files
      })
      await dialog.locator('.tool-template-drop').dispatchEvent('drop', { dataTransfer: transfer })
      await transfer.dispose()
      await alert.getByText('Choose one template file at a time.').waitFor()
      assert.equal(await preview.count(), 0)
      assert.equal(await proposals(), 0)
      assert.deepEqual(attempts, [])
      assert.deepEqual(await stored(), original)
    },
  )

  await t.test('leaves the saved design intact when an API check fails', async (t) => {
    const { page, dialog, choose, preview, stored } = await setup(t)
    const component = {
      ...imported.components[0],
      apis: [{ ...api, tests: [{ input: '{}', expect: '{"count":2}' }] }],
    }
    await choose({ ...template, design: { ...imported, components: [component] } })
    await preview.click()
    await dialog
      .getByRole('alert')
      .getByText(/Handler test 1 returned different data/)
      .waitFor()
    assert.equal(await page.getByRole('button', { name: 'Keep design' }).count(), 0)
    assert.deepEqual(await stored(), original)
  })

  await t.test('closing the dialog aborts a check and permits a fresh attempt', async (t) => {
    const started = Promise.withResolvers()
    const release = Promise.withResolvers()
    t.after(() => release.resolve())
    const { page, dialog, open, choose, preview, stored, attempts } = await setup(t, async () => {
      started.resolve()
      await release.promise
    })
    await choose(template)
    await preview.click()
    await started.promise
    await dialog.getByRole('status').getByText('Checking template behavior and layout…').waitFor()
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    release.resolve()

    await open()
    assert.equal(await preview.count(), 0)
    await choose(template)
    await preview.click()
    await dialog.waitFor({ state: 'hidden' })
    await page.getByRole('button', { name: 'Keep design' }).waitFor()
    assert.deepEqual(attempts, [{ api }, { api }, { api, input: {}, store: {} }])
    assert.deepEqual(await stored(), original)
  })
})
