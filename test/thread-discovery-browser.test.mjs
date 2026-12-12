import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const now = Date.UTC(2026, 6, 14, 15)
const release = { id: 'release-id', name: 'Release notes', preview: 'Review the changelog', updatedAt: now }
const audit = { id: 'audit-id', name: 'Layout audit', preview: 'Check narrow screens' }
const listing = [release, audit]
const workThread = { id: 'acct:work:cmVsZWFzZS1pZA', name: 'Work notes', preview: 'Check the handoff' }
const primary = { id: 'default', name: 'Default', provider: 'codex', online: true, signedIn: true }
const work = { ...primary, id: 'work', name: 'Studio and customer projects' }

function preview(thread) {
  return {
    id: thread.id,
    observedAt: now,
    turns: [
      {
        id: thread.id + '-turn',
        at: now - 60000,
        status: 'completed',
        prompt: 'Review for ' + thread.id,
        reply: 'Private result for ' + thread.id + ' [external](https://example.invalid/)',
        files: ['src/' + 'nested'.repeat(30) + '/summary.ts'],
        truncated: false,
      },
    ],
    truncated: false,
  }
}

async function fixture(t) {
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
        window.requests = []
        window.opened = []
        window.show = ([projects, foreground, panel, accounts]) => {
          const [p] = projects
          document.querySelector('.shade').className = 'shade panel-' + panel.kind
          const act = (type, data = {}) => new Promise((resolve, reject) =>
            window.requests.push({call: {type, data, project: p.id}, resolve, reject}))
          flushSync(() => root.render(<Details p={p} foreground={foreground} panel={panel}
            snapshot={{projects, accounts, online:true, signedIn:true}} act={act}
            open={panel => window.opened.push(panel)} close={() => {}}/>))
        }
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  return async function tab(t, mobile = false, accounts) {
    const projects = ['east', 'west'].map((id) => ({
      id,
      name: 'Garden',
      cwd: '/fixture/' + id + '/Garden',
      workers: [],
      issues: [],
      messages: [],
      tasks: [],
    }))
    const page = await browser.newPage({
      offline: true,
      hasTouch: mobile,
      isMobile: mobile,
      viewport: mobile ? { width: 320, height: 568 } : { width: 1100, height: 780 },
    })
    page.setDefaultTimeout(4500)
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    const origin = 'https://relay.invalid/'
    await page.route('**/*', (route) => {
      if (route.request().url() !== origin) {
        errors.push(route.request().url())
        return route.abort()
      }
      return route.fulfill({
        contentType: 'text/html',
        body:
          '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">' +
          '<body style="margin:0"><div class="shade panel-discover"><div class="modal"></div></div>',
      })
    })
    await page.goto(origin)
    await page.addStyleTag({ content: output('.css') })
    await page.addScriptTag({ content: output('.js') })
    const publish = (foreground = true, panel = { kind: 'discover' }) =>
      page.evaluate((args) => window.show(args), [projects, foreground, panel, accounts])
    const button = (name) => page.getByRole('button', { name, exact: true })
    const result = (item) => page.getByRole('button', { name: item.name })
    const setup = button('Set up import')
    const refresh = button('Refresh threads')
    const opened = () => page.evaluate(() => window.opened.splice(0))
    let next = 0
    // Hold each call independently so the test can deliver stale responses
    // after a snapshot change, without racing timers or a live Codex process.
    async function pending(thread, accountId) {
      const index = next++
      await page.waitForFunction((i) => !!window.requests[i], index)
      assert.deepEqual(await page.evaluate((i) => window.requests[i].call, index), {
        project: projects[0].id,
        type: thread ? 'previewThread' : 'listThreads',
        data: { ...(thread && { threadId: thread.id }), ...(accountId && { accountId }) },
      })
      return (value) =>
        page.evaluate(
          async ([index, value, error]) => {
            const call = window.requests[index]
            if (error) call.reject(new Error(error))
            else call.resolve(value)
            await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
          },
          [index, value, value instanceof Error ? value.message : null],
        )
    }
    const respond = async (thread, value = thread ? preview(thread) : listing, accountId) => {
      const finish = await pending(thread, accountId)
      await finish(value)
    }
    const calls = () => page.evaluate(() => window.requests.map((r) => r.call))
    const idle = async () => {
      assert.deepEqual((await calls()).slice(next), [], 'Unexpected reader or write')
      assert.deepEqual(await opened(), [], 'Unexpected navigation')
    }
    const blocked = async () => {
      if (await setup.isVisible()) assert.ok(await setup.isDisabled())
      await idle()
    }
    t.after(async () => {
      try {
        await idle()
        assert.deepEqual(errors, [])
      } finally {
        await page.close()
      }
    })
    await publish()
    await page.getByRole('heading', { name: 'Find Codex threads' }).waitFor()
    return { page, projects, publish, pending, respond, idle, blocked, opened, result, setup, refresh }
  }
}

test('Discover Codex threads before importing', { timeout: 40000 }, async (t) => {
  const tab = await fixture(t)
  if (!tab) return

  await t.test('search is local and only explicit setup forwards the reviewed ID and checkout', async (t) => {
    const { page, projects, publish, respond, blocked, idle, opened, result, setup } = await tab(t, true)
    assert.equal(await page.getByLabel('Codex account').count(), 0)
    await respond()
    await result(release).waitFor()
    const search = page.getByLabel('Search threads')
    await search.fill('No such thread')
    await page.getByText('No matching threads').waitFor()
    await search.fill('NARROW SCREENS')
    await result(release).waitFor({ state: 'hidden' })
    await result(audit).waitFor()
    await blocked()
    await result(audit).press('Enter')
    await respond(audit)
    const turn = preview(audit).turns[0]
    const history = page.getByRole('region', { name: 'Recent turns' })
    await history.getByText(turn.reply, { exact: true }).waitFor()
    assert.ok(await history.getByText(turn.files[0], { exact: true }).isVisible())
    assert.equal(await history.getByRole('link').count(), 0)
    assert.ok(await setup.isEnabled())
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    const overflow = await page
      .locator('.modal, .td-scroll, .thread-preview')
      .evaluateAll((rows) =>
        rows.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className),
      )
    assert.deepEqual(overflow, [])
    // At 320px the preview replaces the results. Going back must leave the
    // filtered row reachable without triggering a second read on its own.
    await page.getByRole('button', { name: 'Back to threads' }).tap()
    await page.waitForFunction(
      (name) => document.querySelector('button:focus')?.textContent.includes(name),
      audit.name,
    )
    assert.equal(await search.inputValue(), 'NARROW SCREENS')
    assert.equal(await history.count(), 0)
    await blocked()
    await page.keyboard.press('Enter')
    await respond(audit)
    await history.waitFor()
    await publish(false)
    await setup.evaluateAll((buttons) => buttons.forEach((el) => el.click()))
    await idle()
    await publish()
    await setup.tap()
    const panels = await opened()
    assert.deepEqual(panels, [{ kind: 'worker', importThread: { id: audit.id, cwd: projects[0].cwd } }])

    // The worker form must recheck availability, even for the reviewed ID.
    await publish(true, panels[0])
    await respond(undefined, [{ ...release, name: audit.name }, audit])
    assert.equal(await page.getByLabel('Codex thread', { exact: true }).inputValue(), audit.id)
  })

  await t.test(
    'switching accounts retires the old preview and forwards the reviewed account on mobile',
    async (t) => {
      const { page, projects, publish, pending, respond, blocked, opened, result, setup } = await tab(
        t,
        true,
        [primary, work],
      )
      const picker = page.getByRole('combobox', { name: 'Codex account' })
      assert.equal(await picker.inputValue(), 'default')
      await respond()
      await page.getByLabel('Search threads').fill('changelog')
      await result(release).tap()
      const oldPreview = await pending(release)
      await picker.selectOption(work.id)
      await respond(undefined, [workThread], work.id)
      assert.equal(await page.getByLabel('Search threads').inputValue(), '')
      assert.equal(await result(release).count(), 0)
      await blocked()
      await result(workThread).tap()
      await respond(workThread, preview(workThread), work.id)
      await oldPreview(preview(release))
      assert.equal(await page.getByText(preview(release).turns[0].reply).count(), 0)
      assert.ok(await page.getByText(preview(workThread).turns[0].reply).isVisible())
      const overflow = await page
        .locator('.modal, .td-location, .td-account, .td-scroll')
        .evaluateAll((rows) =>
          rows.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className),
        )
      assert.deepEqual(overflow, [])
      await setup.tap()
      const panels = await opened()
      assert.deepEqual(panels, [
        {
          kind: 'worker',
          importThread: { id: workThread.id, cwd: projects[0].cwd, accountId: work.id },
        },
      ])
      await publish(true, panels[0])
      await respond(undefined, [workThread], work.id)
      assert.equal(await picker.inputValue(), work.id)
      assert.equal(await page.getByLabel('Codex thread', { exact: true }).inputValue(), workThread.id)
    },
  )

  await t.test(
    'a disconnected or removed selection never falls through to a different account',
    async (t) => {
      const accounts = [primary, { ...work }]
      const { page, pending, respond, publish, blocked, result } = await tab(t, false, accounts)
      const picker = page.getByRole('combobox', { name: 'Codex account' })
      const oldList = await pending()
      await picker.press('s')
      await respond(undefined, [workThread], work.id)
      await oldList([release])
      assert.ok(await result(workThread).isVisible())
      assert.equal(await result(release).count(), 0)
      accounts[1].online = false
      await publish()
      await page.getByText('Codex account offline').waitFor()
      assert.equal(await result(workThread).count(), 0)
      await blocked()
      accounts[1].online = true
      accounts[1].signedIn = false
      await publish()
      await page.getByText('Codex account signed out').waitFor()
      await blocked()
      accounts[1].signedIn = true
      await publish()
      await respond(undefined, [workThread], work.id)
      await result(workThread).click()
      const late = await pending(workThread, work.id)
      accounts.pop()
      await publish()
      await late(preview(workThread))
      await page.getByText('Codex account unavailable').waitFor()
      assert.equal(await picker.inputValue(), '')
      assert.equal(await page.getByRole('region', { name: 'Recent turns' }).count(), 0)
      await blocked()
      await picker.selectOption('default')
      await respond()
      assert.equal(await picker.count(), 0)
      assert.ok(await result(release).isVisible())
    },
  )

  await t.test('an archived owner in another project invalidates an in-flight preview', async (t) => {
    const { page, projects, publish, pending, respond, result, blocked, setup } = await tab(t)
    await respond()
    await result(release).click()
    const complete = await pending(release)
    await blocked()
    projects[1].workers.push({ id: 'owner', name: 'Fern', codex: release.id, archived: true })
    await publish()
    await complete(preview(release))
    await result(release).waitFor({ state: 'hidden' })
    assert.equal(await page.getByText(preview(release).turns[0].reply).count(), 0)
    await blocked()
    await result(audit).click()
    await respond(audit)
    assert.ok(await setup.isEnabled())
    projects[0].workers.push({ id: 'second', name: 'Nova', codex: audit.id })
    await publish()
    await result(audit).waitFor({ state: 'hidden' })
    assert.equal(await page.getByText(preview(audit).turns[0].reply).count(), 0)
    await blocked()
  })

  await t.test(
    'a late listing from a different same-name project cannot replace current results',
    async (t) => {
      const { projects, publish, pending, respond, result, blocked } = await tab(t)
      const first = await pending()
      projects.reverse()
      await publish()
      await respond(undefined, [audit])
      await result(audit).waitFor()
      await first([release])
      assert.ok(await result(audit).isVisible())
      assert.equal(await result(release).count(), 0)
      await blocked()
    },
  )

  await t.test('changing selection and refreshing retire stale preview responses', async (t) => {
    const { page, pending, respond, result, refresh, blocked, setup } = await tab(t)
    await respond()
    await result(release).click()
    const late = await pending(release)
    await result(audit).click()
    await respond(audit)
    await late(preview(release))
    assert.ok(await page.getByText(preview(audit).turns[0].reply).isVisible())
    assert.equal(await page.getByText(preview(release).turns[0].reply).count(), 0)
    assert.ok(await setup.isEnabled())

    await page.getByRole('button', { name: 'Refresh preview' }).click()
    const old = await pending(audit)
    await blocked()
    await refresh.click()
    await respond()
    await old(preview(audit))
    assert.equal(await page.getByRole('region', { name: 'Recent turns' }).count(), 0)
    await blocked()
  })

  await t.test('an outstanding preview cannot cross a checkout change in the same project', async (t) => {
    const { page, projects, publish, pending, respond, result, blocked } = await tab(t)
    await respond()
    await result(release).click()
    const complete = await pending(release)
    projects[0].cwd = '/fixture/moved/Garden'
    await publish()
    await respond(undefined, [audit])
    await complete(preview(release))
    assert.ok(await result(audit).isVisible())
    assert.equal(await page.getByRole('region', { name: 'Recent turns' }).count(), 0)
    await blocked()
  })

  await t.test('failed reads allow a fresh attempt without opening an import', async (t) => {
    const { page, respond, refresh, result, blocked, setup } = await tab(t)
    await respond(undefined, new Error('Synthetic listing error'))
    await page.getByText('Could not load threads').waitFor()
    await blocked()
    await refresh.click()
    await respond()
    await result(release).click()
    await respond(release, new Error('Could not preview this Codex thread.'))
    await page.getByText('Preview unavailable').waitFor()
    await blocked()
    const retry = page.getByRole('button', { name: 'Retry preview' })
    await retry.click()
    await respond(release, preview(audit))
    await page.getByText('Preview unavailable').waitFor()
    assert.equal(await page.getByText(preview(audit).turns[0].reply).count(), 0)
    await blocked()
    await retry.click()
    await respond(release)
    await page.getByText(preview(release).turns[0].reply).waitFor()
    assert.ok(await setup.isEnabled())
  })
})
