import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

test('Codex thread imports', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for browser tests')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import { createRoot } from 'react-dom/client'
        import { flushSync } from 'react-dom'
        import './src/style.css'
        import { Details } from './src/Details'
        import './src/workspace.css'
        import './src/themes.css'
        const root = createRoot(document.querySelector('.modal'))
        window.imports = []
        window.reads = 0
        window.threads = [{id:'one',name:'Release'}, {id:'two',name:'Release'}, {id:'three',name:'New work'}]
        window.read = () => window.threads
        window.show = (projects, foreground = true, importThread, connection) => {
          const p = projects[0]
          async function act(type, data) {
            if (type === 'listThreads') {
              window.reads++
              return window.read()
            }
            window.imports.push({type, project:p.id, ...data})
            return 'created'
          }
          flushSync(() => root.render(<Details p={p} foreground={foreground} panel={{kind:'worker', importThread}}
            snapshot={{projects, online:true, signedIn:true, ...connection}} act={act}
            open={panel => window.opened=panel} close={()=>{}}/>))
        }
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const context = await browser.newContext({
    offline: true,
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
  })
  const origin = 'https://relay.invalid/'
  const errors = []
  await context.route('**/*', (route) => {
    if (route.request().url() !== origin) {
      errors.push(route.request().url())
      return route.abort()
    }
    return route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div class="shade panel-worker"><div class="modal"></div></div>',
    })
  })
  const gardens = () =>
    ['orchard', 'nursery'].map((id) => ({
      id,
      name: 'Garden',
      cwd: '/fixture/' + id + '/Garden',
      workers: [],
      issues: [],
      messages: [],
      tasks: [],
    }))
  async function tab(projects, requested, prepare) {
    const page = await context.newPage()
    page.setDefaultTimeout(4000)
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(origin)
    const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
    await page.addStyleTag({ content: output('.css') })
    await page.addScriptTag({ content: output('.js') })
    if (prepare) await page.evaluate(prepare)
    const publish = (foreground = true, connection) =>
      page.evaluate((args) => window.show(...args), [projects, foreground, requested, connection])
    await publish()
    const picker = page.getByLabel('Codex thread')
    const role = page.getByLabel('Role or purpose')
    const submit = page.getByRole('button', { name: 'Import thread', exact: true })
    if (!requested) {
      await page.getByRole('button', { name: 'Import from Codex' }).tap()
      await picker.selectOption('one')
      await role.fill('Review release notes')
      assert.ok(await submit.isEnabled())
    }
    return { page, publish, role, picker, submit }
  }

  async function blocked({ page, role, submit }) {
    assert.ok(await submit.isDisabled())
    await role.press('Enter')
    await submit.tap({ force: true })
    // Bypass native required-field validation to exercise the submit handler.
    await page.locator('form').evaluate((form) => {
      form.noValidate = true
      form.requestSubmit()
      form.noValidate = false
    })
    assert.deepEqual(await page.evaluate(() => window.imports), [])
  }

  await t.test('a second tab cannot import a newly owned thread from an old list', async () => {
    const projects = gardens()
    const [a, b] = await Promise.all([tab(projects), tab(projects)])
    await a.role.press('Enter')
    const [created] = await a.page.evaluate(() => window.imports)
    assert.equal(created.importId, 'one')
    projects[0].workers.push({
      id: 'created',
      codex: created.importId,
      name: created.name,
      role: created.role,
      skin: 0,
    })
    await b.publish()
    await blocked(b)
    assert.ok((await b.page.locator('.rd-body').innerText()).includes(projects[0].cwd))
    assert.equal(await b.picker.locator('option[value="one"]').count(), 0)

    await b.picker.selectOption('two')
    assert.equal(await b.role.inputValue(), 'Review release notes')
    await b.submit.tap()
    const imports = await b.page.evaluate(() => window.imports)
    assert.deepEqual(
      imports.map(({ type, project, importId, role }) => [type, project, importId, role]),
      [['worker', 'orchard', 'two', 'Review release notes']],
    )

    // The other Garden has its own checkout. Archiving an owner does not free its thread.
    projects[0].workers[0].archived = true
    projects[0].workers.push({ id: 'second', codex: imports[0].importId, name: imports[0].name, skin: 1 })
    await b.page.evaluate((projects) => window.show(projects), [projects[1], projects[0]])
    await b.page.getByRole('button', { name: 'Import from Codex' }).tap()
    await b.picker.waitFor()
    const body = await b.page.locator('.rd-body').innerText()
    assert.ok(body.includes(projects[1].cwd) && !body.includes(projects[0].cwd))
    assert.equal(await b.picker.inputValue(), '')
    assert.equal(await b.picker.locator('option[value="one"]').count(), 0)
    assert.equal(await b.picker.locator('option[value="two"]').count(), 0)
    assert.equal(await b.picker.locator('option[value="three"]').count(), 1)
  })

  await t.test('refresh blocks stale keyboard and touch submission and preserves manual edits', async () => {
    const projects = gardens()
    projects[0].cwd = '/fixture/' + 'orchard'.repeat(14) + '/Garden'
    const form = await tab(projects)
    const { page, picker, role, submit, publish } = form
    const refresh = () => page.getByTitle('Refresh threads').tap()
    const name = page.getByLabel('Agent name')
    await name.fill('My reviewer')
    await page.locator('.rd-agent-options summary').tap()
    await page.getByLabel('Custom instructions').fill('Keep my instructions')
    await page.getByText('Thread ID · one', { exact: true }).waitFor()
    const labels = await picker.locator('option').allTextContents()
    assert.notEqual(labels[1], labels[2])
    assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))

    await picker.evaluate((select) => {
      // Even a valid state ID cannot substitute for an absent form value.
      select.disabled = true
      select.form.requestSubmit()
      select.disabled = false
    })
    assert.deepEqual(await page.evaluate(() => window.imports), [])
    await publish(false)
    await blocked(form)
    await publish()
    await page.evaluate(() => {
      window.read = () => new Promise((resolve) => (window.finish = resolve))
    })
    await refresh()
    await page.getByText('Reading Codex threads…').waitFor()
    await blocked(form)
    await page.evaluate(() => window.finish(window.threads))
    await picker.waitFor()
    assert.equal(await picker.inputValue(), 'one')
    assert.ok(await submit.isEnabled())

    for (const [response, message] of [
      ['empty', /No other Codex threads/],
      ['missing', /Selection cleared/],
      ['failed', /Could not load threads/],
    ]) {
      await page.evaluate((response) => {
        window.read = () => {
          if (response === 'failed') throw Error('Synthetic offline error')
          return response === 'empty' ? [] : window.threads.slice(1)
        }
      }, response)
      await refresh()
      await page.getByText(message).waitFor()
      await blocked(form)
      await page.evaluate(() => {
        window.read = () => window.threads
      })
      await refresh()
      await picker.waitFor()
      assert.equal(await picker.inputValue(), '')
      await blocked(form)
      await picker.selectOption('one')
    }
    await picker.selectOption('two')
    assert.equal(await name.inputValue(), 'My reviewer')
    assert.equal(await role.inputValue(), 'Review release notes')
    await submit.tap()
    const calls = await page.evaluate(() => window.imports)
    assert.deepEqual(
      calls.map((c) => [c.type, c.importId, c.name, c.instructions]),
      [['worker', 'two', 'My reviewer', 'Keep my instructions']],
    )
  })

  await t.test('a late listing from the previous checkout stays out of the form', async () => {
    const projects = gardens()
    const form = await tab(projects)
    const { page, picker, publish } = form
    await page.evaluate(() => {
      window.read = () => new Promise((resolve) => (window.finish = resolve))
    })
    await page.getByTitle('Refresh threads').tap()
    await page.getByText('Reading Codex threads…').waitFor()
    projects[0].cwd = '/fixture/another/Garden'
    await publish()
    await page.evaluate(() => window.finish(window.threads))
    await page.getByText(/Checkout changed/).waitFor()
    assert.equal(await picker.count(), 0)
    await blocked(form)
  })
  await t.test('discovery checks the precise thread once and waits for explicit import', async () => {
    const projects = gardens()
    const request = { id: 'two', cwd: projects[0].cwd }
    const { page, publish, role, picker, submit } = await tab(projects, request)
    assert.equal(await picker.inputValue(), 'two')
    await page.getByText('Thread ID · two', { exact: true }).waitFor()
    const name = page.getByLabel('Agent name')
    assert.equal(await name.inputValue(), 'Release')
    await role.fill('Verify calendar releases')
    await publish()
    assert.equal(await page.evaluate(() => window.reads), 1)
    assert.deepEqual(await page.evaluate(() => window.imports), [])
    await submit.tap()
    const calls = await page.evaluate(() => window.imports)
    assert.deepEqual(
      calls.map((c) => [c.type, c.importId, c.name, c.role]),
      [['worker', 'two', 'Release', 'Verify calendar releases']],
    )
    assert.deepEqual(await page.evaluate(() => window.opened), { kind: 'thread', id: 'created' })
  })

  await t.test('a stale or ambiguous discovery choice never falls back to another thread', async () => {
    for (const reason of ['owned', 'missing', 'ambiguous', 'checkout']) {
      const projects = gardens()
      const request = { id: 'two', cwd: projects[0].cwd }
      if (reason === 'owned') projects[1].workers.push({ id: 'claimed', codex: 'two', archived: true })
      if (reason === 'missing') request.id = 'gone'
      if (reason === 'checkout') request.cwd = projects[1].cwd
      const form = await tab(
        projects,
        request,
        reason === 'ambiguous'
          ? () => {
              window.threads.push({ id: 'two', name: 'Duplicate' })
            }
          : undefined,
      )
      const { page, picker, role } = form
      if (reason === 'checkout') {
        await page.getByText(/Checkout changed/).waitFor()
        assert.equal(await page.evaluate(() => window.reads), 0)
      } else {
        assert.equal(await picker.inputValue(), '')
        assert.equal(await picker.locator('option[value="two"]').count(), reason === 'missing' ? 1 : 0)
      }
      assert.equal(await page.getByLabel('Agent name').inputValue(), '')
      await role.fill('Local reviewer')
      await blocked(form)
      await page.close()
    }
  })

  const slowRead = () => {
    window.read = () => new Promise((resolve) => (window.finish = resolve))
  }

  await t.test('switching discoveries retires pending results and starts a separate draft', async () => {
    const projects = gardens()
    const request = { id: 'one', cwd: projects[0].cwd }
    const { page, picker, publish, role } = await tab(projects, request, slowRead)
    await role.fill('For the original choice only')
    await page.evaluate(() => {
      window.read = () => [window.threads[2]]
    })
    request.id = 'three'
    await publish()
    assert.equal(await picker.inputValue(), 'three')
    await page.evaluate(() => window.finish(window.threads.slice(0, 2)))
    assert.equal(await picker.inputValue(), 'three')
    assert.equal(await role.inputValue(), '')
    assert.equal(await page.getByLabel('Agent name').inputValue(), 'New work')
    assert.deepEqual(await page.evaluate(() => window.imports), [])
  })

  await t.test('a late read preserves edits without leaking them to another discovery choice', async () => {
    const projects = gardens()
    const request = { id: 'two', cwd: projects[0].cwd }
    const form = await tab(projects, request, slowRead)
    const { page, picker, publish, role } = form
    const name = page.getByLabel('Agent name')
    await page.getByText('Reading Codex threads…').waitFor()
    await name.fill('Keep this name')
    await role.fill('Keep this role')
    await blocked(form)
    await page.evaluate(() => window.finish(window.threads))
    assert.equal(await picker.inputValue(), 'two')
    assert.equal(await name.inputValue(), 'Keep this name')
    await picker.selectOption('one')
    await publish()
    assert.equal(await picker.inputValue(), 'one')
    await page.evaluate(() => {
      window.read = () => [{ id: 'three', name: '', preview: 'Private prompt' }]
    })
    request.id = 'three'
    await publish()
    assert.equal(await picker.inputValue(), 'three')
    assert.equal(await name.inputValue(), '')
    assert.equal(await role.inputValue(), '')
    assert.equal(await page.evaluate(() => window.reads), 2)
    await blocked(form)
  })

  await t.test('a reconnect invalidates an in-flight discovery read and keeps the draft', async () => {
    const projects = gardens()
    const form = await tab(projects, { id: 'one', cwd: projects[0].cwd }, slowRead)
    const { page, picker, publish, role } = form
    await role.fill('Check the release')
    await publish(true, { online: false })
    await blocked(form)
    await publish()
    await page.evaluate(() => window.finish(window.threads))
    await page.getByText(/Refresh the thread list and choose/).waitFor()
    assert.equal(await picker.count(), 0)
    await blocked(form)
    await page.evaluate(() => {
      window.read = () => window.threads
    })
    await page.getByTitle('Refresh threads').tap()
    assert.equal(await picker.inputValue(), '')
    assert.equal(await role.inputValue(), 'Check the release')
    await picker.selectOption('two')
    await publish(true, { signedIn: false })
    await blocked(form)
  })
  assert.deepEqual(errors, [])
})
