import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

function project(name) {
  return {
    id: name.toLowerCase(),
    name,
    branch: 'main',
    workers: [
      { id: 'lead', name: 'Morgan', role: 'Developer', skin: 1, chat: [] },
      { id: 'qa', name: 'River', role: 'QA', skin: 2, chat: [] },
    ],
    missions: [
      {
        id: 'latest',
        at: Date.UTC(2025, 11, 29, 9),
        goal: 'Canary rollout',
        steps: [
          { id: 'a', task: 'plan' },
          { id: 'b', task: 'verify' },
        ],
      },
      {
        id: 'first',
        at: Date.UTC(2025, 11, 22, 9),
        goal: 'Canary rollout',
        steps: [{ id: 'a', task: 'old' }],
      },
    ],
    tasks: [
      { id: 'old', title: 'Prepare build', worker: 'lead', status: 'completed' },
      { id: 'plan', title: 'Write checklist', worker: 'lead', status: 'completed' },
      { id: 'verify', title: 'Inspect telemetry', worker: 'qa', status: 'working' },
    ],
    issues: [],
    messages: [],
    notes: [],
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
        import { resolveScheduleSource } from './src/missions/scheduleSource'
        Date.now = () => Date.UTC(2026, 0, 6)
        const root = createRoot(document.querySelector('.app'))
        const prefs = { ...defaults, keys: { missions: '' } }
        window.calls = []
        const jump = (p, panel) => window.calls.push([p.id, panel])
        const run = command => window.calls.push([command])
        window.show = projects => flushSync(() => root.render(
          <QuickOpen projects={projects} active={projects[0]} prefs={prefs}
            jump={jump} run={run} close={() => run('close')} />
        ))
        window.seedSchedule = async () => {
          const id = crypto.randomUUID()
          const step = {id:'a', worker:'lead', title:'Plan', context:'', expected:'', files:'', deps:[], codeDeps:[], review:true}
          const text = JSON.stringify([{id, name:'Private draft', goal:'UnlaunchedSaturn', steps:[step]}])
          localStorage.setItem('relay:missions:templates:atlas', text)
          const source = await resolveScheduleSource('atlas', text, id)
          if (source.status !== 'ready') throw Error(source.status)
          return source.ref
        }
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
  const origin = 'https://relay.invalid/'
  await page.route(origin, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><div class="app"></div>' }),
  )
  await page.goto(origin)
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  return page
}

test(
  'quick search routes mission runs by project and preserves open decisions',
  { timeout: 20_000 },
  async (t) => {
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
    const filter = (name) => page.getByRole('button', { name, exact: true }).click()
    const expectCall = async (...args) =>
      assert.deepEqual(await page.evaluate(() => window.calls.splice(0)), [args])

    const atlas = project('Atlas')
    const harbor = { ...project('Harbor'), demo: true }
    const ref = await page.evaluate(() => window.seedSchedule())
    const rule = { frequency: 'weekly', start: '2026-01-05', time: '09:00', timeZone: 'UTC' }
    atlas.missionSchedules = [
      {
        ...ref,
        id: 'weekly',
        revision: 1,
        state: 'active',
        rule,
        next: { date: rule.start, instant: Date.UTC(2026, 0, 5, 9), repeated: false },
      },
    ]
    atlas.missions[0].schedule = { id: 'weekly', revision: 1, first: '2025-12-29', through: '2025-12-29' }
    await render(atlas, harbor)
    await filter('Missions')
    assert.equal(await options.count(), 5)
    assert.doesNotMatch(await page.getByRole('listbox').innerText(), /UnlaunchedSaturn|Private draft/)
    // Identical run IDs and names in both projects. A keyboard choice survives a project reorder.
    await input.fill('canary')
    await options.nth(4).waitFor({ state: 'detached' })
    await input.press('ArrowUp')
    await selected.filter({ hasText: 'Harbor' }).waitFor()
    await render(harbor, atlas)
    await input.press('Enter')
    await expectCall('harbor', { kind: 'missions', id: 'first' })
    await input.fill('atlas CANARY')
    await options.nth(2).waitFor({ state: 'detached' })
    assert.equal(await options.count(), 2)
    assert.match(await selected.innerText(), /Run 2 · Canary rollout/)
    assert.match(await selected.innerText(), /1\/2 completed/i)
    await input.press('ArrowDown')
    await selected.filter({ hasText: 'Run 1 · Canary rollout' }).waitFor()
    assert.equal(await input.getAttribute('aria-activedescendant'), await selected.getAttribute('id'))
    await input.press('Enter')
    await expectCall('atlas', { kind: 'missions', id: 'first' })

    await page.evaluate(() => document.fonts.ready)
    await input.fill('harbor telemetry river')
    await selected.filter({ hasText: 'Harbor · Demo' }).waitFor()
    assert.equal(await options.count(), 1)
    assert.match(await selected.innerText(), /Inspect telemetry/)
    assert.match(await selected.innerText(), /River/)
    assert.match(await selected.innerText(), /Working/)
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 750 })
      const clipped = await page.getByRole('dialog').evaluate((dialog) => {
        const labels = dialog.querySelectorAll(
          'button[aria-pressed], [role="listbox"], [aria-selected="true"] [title]',
        )
        return Array.from(labels)
          .filter((el) => {
            const box = el.getBoundingClientRect()
            return (
              !box.width ||
              box.left < 0 ||
              box.right > innerWidth ||
              el.scrollWidth > el.clientWidth + 1 ||
              el.scrollHeight > el.clientHeight + 1
            )
          })
          .map((el) => el.textContent)
      })
      assert.deepEqual(clipped, [], 'Clipped filter or mission result at ' + width)
    }
    await selected.click()
    await expectCall('harbor', { kind: 'missions', id: 'latest' })
    await filter('Tasks')
    await selected.filter({ hasText: 'Inspect telemetry' }).waitFor()
    await input.press('Enter')
    await expectCall('harbor', { kind: 'task', id: 'verify' })
    await filter('Missions')
    // Due schedules expose calendar metadata only. A stale selection requires another explicit choice.
    const review = { kind: 'missions', tab: 'scheduled', id: 'weekly' }
    await input.fill('atlas scheduled UTC')
    await selected.filter({ hasText: 'Scheduled review' }).waitFor()
    await input.press('ArrowDown')
    await input.press('Enter')
    await expectCall('atlas', { ...review, scheduleRevision: 1 })
    atlas.missionSchedules[0].revision = 2
    await render(harbor, atlas)
    await page
      .getByRole('status')
      .filter({ hasText: /choose/i })
      .waitFor()
    assert.equal(await input.getAttribute('aria-activedescendant'), null)
    await input.press('Enter')
    assert.deepEqual(await page.evaluate(() => window.calls), [])
    await input.press('ArrowDown')
    await input.press('Enter')
    await expectCall('atlas', { ...review, scheduleRevision: 2 })

    // A disappearing selection in All cannot turn Enter into a schedule jump.
    atlas.tasks.push({ id: 'deadline', worker: 'lead', status: 'queued', title: 'Due' })
    await render(harbor, atlas)
    await filter('All')
    await input.fill('due')
    await selected.filter({ hasText: 'Tasks' }).waitFor()
    await input.press('ArrowDown')
    await input.press('ArrowUp')
    await selected.filter({ hasText: 'Tasks' }).waitFor()
    atlas.tasks.pop()
    await render(harbor, atlas)
    await page
      .getByRole('status')
      .filter({ hasText: /choose/i })
      .waitFor()
    atlas.missionSchedules[0].revision = 3
    await render(harbor, atlas)
    await input.press('Enter')
    assert.deepEqual(await page.evaluate(() => window.calls), [])

    await filter('Missions')
    await input.fill('UnlaunchedSaturn')
    await page.getByRole('status').waitFor()
    await filter('All')
    assert.equal(await options.count(), 0)

    await filter('Commands')
    await input.fill('missions')
    await selected.filter({ hasText: 'Missions' }).waitFor()
    assert.equal(await selected.locator('kbd').count(), 0)
    await input.press('Enter')
    await expectCall('missions')

    // A full page of 74 tasks and one open decision gains higher-ranking runs. Keep the decision.
    atlas.missions = Array.from({ length: 80 }, (_, at) => ({
      id: 'run-' + at,
      at,
      goal: 'Postflight audit ' + at,
      steps: [{ id: 'a', task: 'check-' + at }],
    }))
    atlas.tasks = atlas.missions.map(({ at }) => ({
      id: 'check-' + at,
      title: at < 74 ? 'Prepare postflight build' : 'Prepare build',
      worker: 'lead',
      status: 'completed',
    }))
    const question = {
      id: 'policy',
      worker: 'lead',
      kind: 'question',
      title: 'Confirm postflight criteria?',
      at: 123,
    }
    harbor.issues.push(question)
    await render(atlas, harbor)
    await filter('All')
    await input.fill('postflight')
    await options.filter({ hasText: 'Postflight audit' }).first().waitFor()
    assert.equal(await options.count(), 75)
    await options.filter({ hasText: question.title }).click()
    await expectCall('harbor', { kind: 'issue', id: question.id })
    await filter('Missions')
    assert.equal(await options.count(), 75)
    await page.getByRole('status').filter({ hasText: '75 matches' }).waitFor()
    // A pending stage in a different project should precede a page of finished runs.
    harbor.missions[0].goal = 'Postflight audit review'
    harbor.tasks[1].status = 'queued'
    harbor.tasks[2].status = 'blocked'
    await render(atlas, harbor)
    await options.first().filter({ hasText: 'Needs you' }).waitFor()
    assert.match(await selected.innerText(), /Postflight audit 0/)
    await input.fill('postflight needs attention')
    await options.nth(1).waitFor({ state: 'detached' })
    assert.match(await selected.innerText(), /0\/2 completed/)
    await input.fill('harbor completed postflight')
    await page.getByRole('status').filter({ hasText: 'No matching missions' }).waitFor()
    assert.deepEqual(errors, [])
  },
)
