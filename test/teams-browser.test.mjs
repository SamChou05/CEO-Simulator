import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

// Exercise the modal in a fresh origin without a server, provider or shared build.
async function fixture() {
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import { createRoot } from 'react-dom/client'
        import Teams from './src/teams/Teams'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        const root = createRoot(document.querySelector('.modal'))
        const sage = { id:'sage', name:'Sage', role:'Plan', lead:true, skin:1 }
        window.calls = []
        let workers = [sage], closed = false
        function close() { closed = true; root.render(null) }
        window.render = () => {
          closed = false
          root.render(<Teams p={{id:'p', name:'Garden', workers}} panel={{kind:'teams'}} close={close} act={act} />)
        }
        async function act(type, fields) {
          window.calls.push({ type, ...fields })
          const id = String(window.calls.length)
          if (fields.name === window.delay) await new Promise(resolve => window.release = resolve)
          if (fields.name === window.fail) throw Error('Checkout unavailable')
          if (fields.lead) workers = workers.map(w => ({...w, lead:false}))
          workers = [...workers,{...fields, id}]
          if (fields.name === window.replaceLead) {
            workers = [...workers.map(w => ({...w, lead:false})), {...sage, id:'new', name:'Nova'}]
          }
          if (!closed) window.render()
          if (fields.name === window.lose) throw Error('Connection lost')
          return id
        }
        window.render()
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const code = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  return `<!doctype html><style>${code('.css')}</style><div class="shade"><div class="modal"></div></div>
    <script>${code('.js')}</script>`
}

test('team creation retries and confirmations', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for team browser checks')
  }
  t.after(() => browser.close())
  const body = await fixture()
  async function scenario(name, verify) {
    await t.test(name, async (child) => {
      const page = await browser.newPage()
      child.after(() => page.close())
      page.setDefaultTimeout(5000)
      const errors = []
      page.on('pageerror', (error) => errors.push(error.message))
      await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body }))
      await page.goto('http://127.0.0.1:49311/')
      const button = (name) => page.getByRole('button', { name, exact: true })
      const click = (name) => button(name).click()
      const submitted = () => page.evaluate(() => window.calls.map((c) => c.name))
      await verify({ page, button, click, submitted })
      assert.deepEqual(errors, [])
    })
  }
  await scenario(
    'double-clicking overlapping buttons cannot start or repeat a request',
    async ({ page, button, click, submitted }) => {
      await page.evaluate(() => (window.fail = 'Scout'))
      await click('Independent reviewer')
      await button('Preview').dblclick()
      await click('Edit Scout')
      await button('Done editing').dblclick()
      assert.deepEqual(await submitted(), [])
      await button('Create agent').dblclick()
      await button('Retry remaining').waitFor()
      assert.deepEqual(await submitted(), ['Scout'])
    },
  )
  await scenario(
    'a delayed success survives closing, a partial retry skips the confirmed agent',
    async ({ page, click, button, submitted }) => {
      await page.evaluate(() => {
        window.delay = 'Echo'
        window.fail = 'Finn'
      })
      await page.getByTitle('Bug fix pair').click()
      await click('Preview')
      await click('Create 2 agents')
      await click('Close')
      await page.evaluate(() => window.render())
      await page.getByTitle('Bug fix pair').click()
      await click('Preview')
      assert.ok(await button('Creating…').isDisabled())
      await page.evaluate(() => window.release())
      await click('Create agent')
      await button('Retry remaining').waitFor()
      await page.evaluate(() => (window.fail = ''))
      await click('Retry remaining')
      await page.getByText('2 agents created in Garden.').waitFor()
      assert.deepEqual(await submitted(), ['Echo', 'Finn', 'Finn'])
    },
  )
  await scenario(
    'a matching lead after a lost response is shown without claiming or retrying it',
    async ({ page, click, button, submitted }) => {
      await page.evaluate(() => (window.lose = 'Luna'))
      await click('Delivery lead')
      await click('Preview')
      await page.getByRole('checkbox').check()
      await click('Create agent')
      await page.getByText('On roster', { exact: true }).waitFor()
      assert.equal(await button('Retry remaining').count(), 0)
      assert.equal(await page.getByRole('checkbox').count(), 0)
      assert.deepEqual(await submitted(), ['Luna'])
    },
  )
  await scenario(
    'a new lead in the preceding response requires fresh consent',
    async ({ page, click, button, submitted }) => {
      await page.evaluate(() => (window.replaceLead = 'Scout'))
      await click('Preview')
      await page.getByRole('checkbox').check()
      await click('Create 4 agents')
      await page.getByText(/project lead changed/).waitFor()
      assert.deepEqual(await submitted(), ['Rio', 'Echo', 'Scout'])
      assert.ok(await button('Create agent').isDisabled())
      await page.getByLabel('Replace Nova with Luna as team lead').check()
      await click('Create agent')
      await button('Done').waitFor()
      assert.equal(await page.evaluate(() => window.calls.at(-1).expectedLeadId), 'new')
    },
  )
})
