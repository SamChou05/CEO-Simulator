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
        let workers = [sage], completionRules = [], closed = false
        window.publish = (project) => {
          workers = project.workers
          completionRules = project.completionRules
          window.render()
        }
        function close() { closed = true; root.render(null) }
        window.render = () => {
          closed = false
          root.render(<Teams p={{id:'p', name:'Garden', workers, completionRules}} panel={{kind:'teams'}} close={close} act={act} />)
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
    'capture a filtered roster with edits, stale sources and only internal rules',
    async ({ page, button, click, submitted }) => {
      const workers = ['Ari', 'Bob', 'Cam', 'Dee', 'Eve', 'Former'].map((name, i) => ({
        name,
        id: 'worker-private-' + i,
        role: i === 1 || i === 3 ? 'Review code' : 'Build',
        skin: i,
        accountId: 'private-account',
        cwd: '/private-path',
        archived: i === 5,
        chat: [{ text: 'private-chat' }],
      }))
      const rule = (from, to, note, extra = {}) => ({
        from: workers[from].id,
        to: workers[to].id,
        note,
        fromAccount: 'private-account',
        toAccount: 'private-account',
        includeResult: false,
        defer: true,
        ...extra,
      })
      const completionRules = [
        rule(1, 3, 'Required checks', { titleContains: 'Sign-in' }),
        rule(3, 1, 'Private paused', { paused: true }),
        rule(2, 3, 'Private crossing'),
        rule(5, 3, 'Private archived'),
        rule(3, 1, 'Private mismatch', { fromAccount: 'other' }),
      ]
      const publish = () => page.evaluate((p) => window.publish(p), { workers, completionRules })
      const include = (name) => page.getByRole('checkbox', { name: 'Include ' + name })
      const title = page.getByLabel('Team template name')
      const role = page.getByLabel('Role or purpose')
      const apply = button('Apply selection')
      await publish()
      await click('Capture team')
      await title.fill('Review pair')
      await click('Choose agents')
      assert.equal(await include('Former').count(), 0)
      await click('None')
      assert.ok(await apply.isDisabled())
      const filter = page.getByRole('searchbox', { name: 'Filter agents' })
      await filter.fill('review')
      await click('All matches')
      await filter.clear()
      assert.ok(await include('Bob').isChecked())
      assert.ok(await include('Dee').isChecked())
      assert.ok(!(await include('Cam').isChecked()))
      await page.getByText('2 of 5 selected · 1 rule').waitFor()
      await apply.click()
      assert.equal(await title.inputValue(), 'Review pair')
      await page.getByText('Notify Dee').waitFor()
      await role.fill('Manual review')
      workers[1].chat.push({ text: 'More activity' })
      await publish()
      assert.ok(await button('Save team').isEnabled())
      await click('Choose agents')
      await include('Bob').uncheck()
      assert.ok(await apply.isDisabled())
      await click('Cancel')
      assert.equal(await role.inputValue(), 'Manual review')
      await click('Choose agents')
      const bob = workers[1]
      bob.accountId = 'changed'
      await publish()
      await button('Refresh choices').waitFor()
      assert.ok(await apply.isDisabled())
      await click('Refresh choices')
      await page.getByText('2 of 5 selected · 0 rules').waitFor()
      completionRules[0].fromAccount = 'changed'
      completionRules[0].note = 'Revised checks'
      workers.reverse()
      await publish()
      await click('Refresh choices')
      await page.getByText('2 of 5 selected · 1 rule').waitFor()
      await page.setViewportSize({ width: 320, height: 640 })
      assert.ok(await page.locator('.rt-capture').evaluate((el) => el.scrollWidth <= el.clientWidth))
      await apply.click()
      await page.getByLabel('Agent to edit').selectOption('1')
      assert.equal(await page.getByLabel('Agent name').inputValue(), 'Bob')
      assert.equal(await role.inputValue(), 'Manual review')
      assert.equal(await page.getByLabel('Note to recipient').inputValue(), 'Revised checks')
      // Simulate another tab writing at the same time. A check performed
      // only at click time would persist the old rule after the lock opens.
      await page.evaluate(async () => {
        const gate = Promise.withResolvers()
        window.unlock = gate.resolve
        await new Promise((ready) =>
          navigator.locks.request('relay:teams:v1', () => {
            ready()
            return gate.promise
          }),
        )
      })
      await click('Save team')
      completionRules[0].includeResult = true
      await publish()
      await page.getByText(/Choose agents again/).waitFor()
      await page.evaluate(() => window.unlock())
      await page.getByText(/capture changed while saving/).waitFor()
      assert.equal(await page.evaluate(() => localStorage.getItem('relay:teams:v1')), null)
      await click('Dismiss save error')
      assert.ok(await button('Save team').isDisabled())
      await click('Choose agents')
      await apply.click()
      await click('Save team')
      await page.getByText('Team template saved.').waitFor()
      const raw = await page.evaluate(() => localStorage.getItem('relay:teams:v1'))
      assert.doesNotMatch(raw, /private|changed|Private|More activity/)
      const [saved] = JSON.parse(raw)
      assert.equal(saved.name, 'Review pair')
      assert.deepEqual(
        saved.members.map((m) => [m.name, m.role]),
        [
          ['Dee', 'Review code'],
          ['Bob', 'Manual review'],
        ],
      )
      assert.deepEqual(saved.rules, [
        {
          from: 1,
          to: 0,
          note: 'Revised checks',
          includeResult: true,
          defer: true,
          titleContains: 'Sign-in',
        },
      ])
      assert.deepEqual(await submitted(), [])
    },
  )
  await scenario(
    'capture excludes ambiguous identities and explicitly reviews lost rule edits',
    async ({ page, button, click }) => {
      const workers = ['Ari', 'Dee', 'Cam', 'Extra', 'Hidden'].map((name, skin) => ({
        id: 'agent-' + (skin === 4 ? 3 : skin),
        name,
        role: 'Engineer',
        skin,
        archived: skin === 4,
      }))
      const completionRules = [
        {
          from: 'agent-0',
          to: 'agent-1',
          fromAccount: 'default',
          toAccount: 'default',
          note: 'Initial',
          includeResult: false,
          defer: true,
        },
      ]
      await page.evaluate((p) => window.publish(p), { workers, completionRules })
      await click('Capture team')
      await page.getByLabel('Note to recipient').fill('Manual note')
      await click('Add agent')
      await page.getByLabel('Agent name').fill('Local')
      await page.getByLabel('Role or purpose').fill('Plan')
      await click('Choose agents')
      assert.equal(await page.getByRole('checkbox', { name: 'Include Extra' }).count(), 0)
      await page.getByRole('checkbox', { name: 'Include Dee' }).uncheck()
      assert.ok(await button('Apply selection').isDisabled())
      await page.getByRole('checkbox', { name: /Replace my edited rules/ }).check()
      await click('Apply selection')
      await click('Save team')
      await page.getByText('Team template saved.').waitFor()
      const [saved] = await page.evaluate(() => JSON.parse(localStorage.getItem('relay:teams:v1')))
      assert.deepEqual(
        saved.members.map((m) => m.name),
        ['Ari', 'Cam', 'Local'],
      )
      assert.equal(saved.rules?.length ?? 0, 0)
    },
  )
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
