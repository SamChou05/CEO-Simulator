import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const question = {
  id: 'policy',
  worker: 'lead',
  kind: 'question',
  title: 'Which expiry should we use for passwordless sign-in links?',
  at: 100,
}
const resolved = { ...question, closed: 'Use 15 minutes' }
const expired = {
  ...question,
  id: 'access',
  kind: 'permission',
  title: 'Allow expiry check?',
  closed: 'Expired',
}

function project(name, issues) {
  return {
    id: name.toLowerCase(),
    name,
    branch: 'main',
    workers: [{ id: 'lead', name: 'Morgan', role: 'Developer', skin: 1, chat: [] }],
    issues,
    tasks: [],
    notes: [],
    messages: [],
  }
}

async function mount(browser) {
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import { createRoot } from 'react-dom/client'
        import { flushSync } from 'react-dom'
        import '@fontsource-variable/inter/index.css'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import { defaults } from './src/preferences'
        import { QuickOpen } from './src/QuickOpen'
        const root = createRoot(document.querySelector('.app'))
        window.calls = []
        const jump = (p, panel) => window.calls.push([p.id, panel])
        const run = command => window.calls.push([command])
        window.show = projects => flushSync(() => root.render(
          <QuickOpen projects={projects} active={projects[0]} prefs={defaults}
            jump={jump} run={run} close={() => run('close')} />
        ))
      `,
    },
    loader: { '.woff2': 'dataurl' },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(3000)
  await page.setContent('<!doctype html><div class="app"></div>')
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  return page
}

test('quick search routes matching requests by project and state', { timeout: 20_000 }, async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for quick search')
  }
  t.after(() => browser.close())
  const page = await mount(browser)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const render = (...projects) => page.evaluate((data) => window.show(data), projects)
  const input = page.getByRole('combobox', { name: 'Search workspace' })
  const options = page.getByRole('option')
  const selected = page.getByRole('option', { selected: true })
  const expectCall = async (...args) =>
    assert.deepEqual(await page.evaluate(() => window.calls.splice(0)), [args])
  const enter = async (name, ...args) => {
    await selected.filter({ hasText: name }).waitFor()
    assert.equal(await input.getAttribute('aria-activedescendant'), await selected.getAttribute('id'))
    await input.press('Enter')
    await expectCall(...args)
  }

  const atlas = project('Atlas', [resolved, expired])
  const harbor = project('Harbor', [question])
  const issue = { kind: 'issue', id: question.id }
  await render(atlas, harbor)
  await input.fill('expiry')
  await options.filter({ hasText: question.title }).first().waitFor()
  assert.equal(await options.count(), 3, (await options.allInnerTexts()).join(' | '))
  assert.match(await options.first().innerText(), /Harbor/)
  await enter('Harbor', 'harbor', issue)

  await page.evaluate(() => document.fonts.ready)
  for (const width of [1280, 390, 320]) {
    await page.evaluate(
      (theme) => (document.documentElement.dataset.theme = theme),
      width === 390 ? 'dark' : 'light',
    )
    await page.setViewportSize({ width, height: 720 })
    for (const [name, status] of [
      ['Harbor', 'Open'],
      ['Which expiry', 'Resolved'],
      ['Allow expiry', 'Expired'],
    ]) {
      const row = page.getByRole('option', { name: new RegExp(status) }).filter({ hasText: name })
      const label = row.getByText(status, { exact: true })
      await label.waitFor()
      const fits = await label.evaluate((el) => {
        const rect = el.getBoundingClientRect()
        const list = el.closest('[role="listbox"]')
        const box = list.getBoundingClientRect()
        return (
          rect.left >= box.left &&
          rect.right <= box.right &&
          rect.top >= box.top &&
          rect.bottom <= box.bottom &&
          box.left >= 0 &&
          box.right <= innerWidth &&
          el.scrollWidth <= el.clientWidth + 1 &&
          list.scrollWidth <= list.clientWidth + 1
        )
      })
      assert.ok(fits, status + ' is clipped at ' + width)
    }
  }
  await options.first().click()
  await expectCall('harbor', issue)
  await options.filter({ hasText: expired.title }).click()
  await expectCall('atlas', { kind: 'issue', id: expired.id })
  await input.fill('15 minutes')
  await enter('Atlas', 'atlas', issue)

  // The default follows the best match. An explicit arrow selection follows the
  // actual request, even if its rank changes while the input is still focused.
  await input.fill(question.title)
  await selected.filter({ hasText: 'Harbor' }).waitFor()
  await render(project('Atlas', [question]), project('Harbor', [resolved]))
  await enter('Atlas', 'atlas', issue)
  await input.press('ArrowDown')
  await selected.filter({ hasText: 'Harbor' }).waitFor()
  await input.press('ArrowUp')
  await selected.filter({ hasText: 'Atlas' }).waitFor()
  await render(atlas, harbor)
  assert.match(await options.first().innerText(), /Harbor/)
  await enter('Atlas', 'atlas', issue)
  await input.press('ArrowUp')
  await enter('Harbor', 'harbor', issue)

  const history = Array.from({ length: 80 }, (_, i) => ({ ...resolved, id: 'past-' + i }))
  await input.fill('no-such-request')
  await page.getByRole('status').waitFor()
  await render(
    project('Atlas', history),
    project('Harbor', [{ ...question, title: 'Confirm ' + question.title }]),
  )
  await input.fill(question.title)
  await selected.filter({ hasText: 'Harbor' }).waitFor()
  assert.equal(await options.count(), 75)
  await enter('Harbor', 'harbor', issue)

  atlas.tasks.push({ id: 'plan', worker: 'lead', title: 'Expiry', status: 'queued' })
  harbor.notes.push({ id: 'finding', text: 'Clockskew27 observed on refresh' })
  await render(atlas, harbor)
  await input.fill('expiry')
  await enter('queued', 'atlas', { kind: 'task', id: 'plan' })
  assert.match(await options.nth(1).innerText(), /Harbor/)
  await input.fill('Clockskew27')
  await enter('Clockskew27', 'harbor', { kind: 'brief', id: 'finding' })
  await page.getByRole('button', { name: 'Commands' }).click()
  await page.getByRole('status').waitFor()
  await input.fill('New task')
  await enter('New task', 'task')
  await page.getByRole('button', { name: 'Close quick search' }).click()
  await expectCall('close')
  assert.deepEqual(errors, [])
})

test('Quick search connects Overview tags to checkouts across normalized aliases and reorder', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for quick search')
  }
  t.after(() => browser.close())
  const page = await mount(browser)
  await page.setViewportSize({ width: 320, height: 700 })
  const input = page.getByRole('combobox', { name: 'Search workspace' })
  const options = page.getByRole('option')
  const selected = page.getByRole('option', { selected: true })
  const render = (...projects) => page.evaluate((data) => window.show(data), projects)
  // QuickOpen receives the display roster after local aliases are applied.
  const repo = (id, name, cwd) => ({
    ...project(name, [question]),
    id,
    cwd,
    messages: [
      {
        id: 'notice',
        kind: 'message',
        text: 'Expiry policy',
        from: null,
        to: 'lead',
        at: 10,
        state: 'received',
      },
    ],
  })
  const prod = repo('a27c31be-dbae-40e5-aed4-bb28a48478ee', 'Back  end', '/repos/production/API')
  const staging = repo('75fb63ae-0afb-4d5f-ae0e-bb28a48478ed', 'Back end', '/repos/staging/API')
  const demo = { ...project('Back end', [question]), id: 'demo', demo: true, cwd: '/private/demo' }
  await render(staging, prod, demo)
  await page.getByRole('button', { name: 'Projects', exact: true }).click()
  await input.fill('a27c31be')
  await selected.filter({ hasText: prod.cwd }).waitFor()
  assert.equal(await options.count(), 1)
  assert.equal(await selected.locator('strong').innerText(), 'Back end · a27c31be')
  await page.evaluate(() => document.fonts.ready)
  assert.ok(
    await selected.locator('strong').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    'Tag clipped',
  )
  const long = 'Department'.repeat(6)
  await render({ ...prod, name: long }, { ...staging, name: long })
  assert.equal(await selected.locator('strong').innerText(), long + ' · a27c31be')
  assert.ok(
    await selected.locator('strong').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    'Long alias clipped tag',
  )
  await render(staging, prod, demo)
  await input.fill('staging')
  await selected.filter({ hasText: staging.cwd }).waitFor()
  assert.equal(await options.count(), 1)
  assert.equal(await selected.locator('strong').innerText(), 'Back end · 75fb63ae')
  await input.fill('')
  await options.filter({ hasText: 'Example project' }).waitFor()
  assert.doesNotMatch(
    await options.filter({ hasText: 'Example project' }).innerText(),
    /a27c31be|75fb63ae|private/,
  )
  await input.press('ArrowDown')
  await selected.filter({ hasText: prod.cwd }).waitFor()
  await render(prod, staging, demo)
  await input.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.calls.splice(0)), [[prod.id, undefined]])

  await page.getByRole('button', { name: 'All', exact: true }).click()
  await input.fill('expiry')
  await options.filter({ hasText: question.title }).first().waitFor()
  for (const tag of ['a27c31be', '75fb63ae']) {
    const rows = options.filter({ hasText: tag })
    assert.equal(await rows.count(), 2)
    assert.match(await rows.filter({ hasText: 'Inbox' }).innerText(), /Back end ·/)
    assert.match(await rows.filter({ hasText: 'Messages' }).innerText(), /Back end ·/)
  }
  assert.equal(await options.filter({ hasText: 'Demo' }).count(), 1)
  assert.doesNotMatch((await options.allInnerTexts()).join(' '), /\/repos|\/private/)
  // Existing full ID searches for exact duplicate names still open the same local issue.
  prod.workers[0].goal = { text: 'Audit certificates' }
  await render({ ...prod, name: staging.name }, staging)
  await input.fill(prod.id + ' certificates')
  await selected.filter({ hasText: 'Audit certificates' }).waitFor()
  assert.equal(await options.count(), 1)
  await input.fill(prod.id + ' passwordless')
  await selected.filter({ hasText: question.title }).waitFor()
  await options.filter({ hasText: '75fb63ae' }).waitFor({ state: 'detached' })
  assert.equal(await options.count(), 1)
  await input.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.calls), [[prod.id, { kind: 'issue', id: question.id }]])
})
