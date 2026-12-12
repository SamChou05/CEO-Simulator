import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { reviewMissionSource } from '../server/github/mission-source.mjs'

const github = { repo: 'Relay/Forms', kind: 'pr', number: 7 }
const source = { github, stepId: 'design' }
const draft = {
  missionId: 'initial',
  goal: 'Improve the form',
  source,
  steps: ['design', 'verify'].map((id, i) => ({
    id,
    worker: i ? 'Bo' : 'Ada',
    title: i ? 'Verify the form' : 'Design the form',
    context: '',
    files: '',
    expected: '',
    review: false,
    deps: [],
    codeDeps: [],
  })),
}
const project = {
  id: 'forms',
  name: 'Forms',
  cwd: '/fixture',
  tasks: [],
  issues: [],
  messages: [],
  missions: [],
  workers: ['Ada', 'Bo'].map((name, skin) => ({ id: name, name, skin, role: 'Engineer', chat: [] })),
}
const linked = {
  ...project,
  tasks: [
    {
      id: 'one',
      title: 'Existing task',
      worker: 'Bo',
      status: 'working',
      github: { ...github, repo: 'relay/forms' },
    },
    {
      id: 'two',
      title: 'Other repository',
      worker: 'Ada',
      status: 'queued',
      github: { ...github, repo: 'Other/Forms' },
    },
  ],
  missions: [
    {
      id: 'active',
      goal: 'Existing run',
      source,
      steps: [
        { id: 'design', task: 'one' },
        { id: 'check', task: 'gone' },
      ],
    },
    { id: 'stale', goal: 'Older run', source, steps: [{ id: 'design', task: 'lost' }] },
  ],
}

async function bundle() {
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
        import { useModalFocus } from './src/ModalFocus'
        import { githubDraftKey } from './src/missions/GitHubDraft'
        import Missions from './src/missions/Missions'
        const root = createRoot(document.querySelector('#root'))
        window.sent = []
        function Shell({p,panel}) {
          const focus = useModalFocus('panel',panel)
          return <div className="app" {...focus}>
            <div className="shade panel-missions">
              <div className="modal" role="dialog" data-active-layer="panel" tabIndex={-1}>
                <Missions p={p} panel={panel} snapshot={{ online: true, signedIn: true }}
                  open={target=>window.opened=target} close={()=>root.unmount()}
                  act={async(type,data)=>{window.sent.push({type,data});throw Error('Test retry')}} />
              </div>
            </div>
          </div>
        }
        window.show = ([p,github,seed]) => {
          const key = github ? githubDraftKey(p.id,github) : 'relay:missions:draft:'+p.id
          if (seed) localStorage.setItem(key, JSON.stringify(seed))
          const panel = { kind:'missions', tab:'plan', github }
          flushSync(()=>root.render(<Shell p={p} panel={panel}/>))
        }
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const code = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  return (
    '<!doctype html><style>' +
    code('.css') +
    '</style><div id="root"></div><script>' +
    code('.js') +
    '</script>'
  )
}

async function tabTo(page, control) {
  for (let n = 0; n < 55; n++) {
    if (await control.evaluate((el) => el === document.activeElement)) {
      const visible = await control.evaluate((el) => {
        const box = el.getBoundingClientRect()
        const footer = document.querySelector('.ms-footer').getBoundingClientRect()
        return (
          box.bottom <= footer.top &&
          el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
        )
      })
      assert.ok(visible, 'Focus hidden behind the preview or another control')
      return
    }
    await page.keyboard.press('Tab')
  }
  assert.fail('Tab did not reach ' + control)
}

test('GitHub references in the mission planner', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for mission source review')
  }
  t.after(() => browser.close())
  const body = await bundle()

  async function setup(t, p, item, seed, viewport = { width: 1240, height: 820 }) {
    const page = await browser.newPage({ viewport })
    page.setDefaultTimeout(3500)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    t.after(async () => {
      await page.close()
      assert.deepEqual(errors, [])
    })
    const origin = 'https://relay.invalid/'
    await page.route('**/*', (route) => {
      if (route.request().url() === origin) return route.fulfill({ contentType: 'text/html', body })
      errors.push(route.request().url())
      return route.abort()
    })
    await page.goto(origin)
    const show = (snapshot, plan) => page.evaluate((data) => window.show(data), [snapshot, item, plan])
    await show(p, seed)
    const button = (name) => page.getByRole('button', { name, exact: true })
    if (item) await button('Resume draft').click()
    const strip = page.getByRole('region', { name: 'GitHub source' })
    const stage = strip.getByRole('combobox', { name: 'Receiving stage' })
    const check = strip.getByRole('checkbox', { name: /separate mission/i })
    const launch = button('Launch mission')
    await launch.waitFor()
    return { page, button, strip, stage, check, launch, show }
  }

  await t.test('ordinary plans have no GitHub controls or launch fields', async (t) => {
    const { page, strip, launch } = await setup(t, project, undefined, draft)
    assert.equal(await strip.count(), 0)
    await launch.click()
    const [request] = await page.evaluate(() => window.sent)
    assert.equal(request.type, 'launchMission')
    assert.ok(!('source' in request.data || 'expectedGitHub' in request.data))
  })

  await t.test(
    'wrong item and removed stage require reselection, including with no linked work',
    async (t) => {
      const item = { ...github, kind: 'issue' }
      const entry = { ...item, url: 'https://other.invalid', body: 'Unselected issue text' }
      const { page, strip, stage, launch, check, button } = await setup(t, project, entry, draft)
      assert.equal(
        await strip.getByRole('link').getAttribute('href'),
        'https://github.com/Relay/Forms/issues/7',
      )
      assert.equal(await stage.inputValue(), '')
      assert.equal(await stage.getAttribute('aria-invalid'), 'true')
      assert.match(await strip.innerText(), /Choose a stage for this link/)
      assert.doesNotMatch(await strip.innerText(), /Unselected issue text/)
      assert.ok(await launch.isDisabled())
      await stage.selectOption('design')
      assert.ok(await launch.isEnabled())
      await button('Remove stage').click()
      await button('Confirm removal').click()
      assert.equal(await stage.inputValue(), '')
      assert.ok(await launch.isDisabled())
      await stage.selectOption('verify')
      assert.equal(await check.count(), 0)
      await launch.click()
      const [request] = await page.evaluate(() => window.sent)
      const selected = { github: item, stepId: 'verify' }
      assert.deepEqual(request.data.source, selected)
      assert.equal(request.data.expectedGitHub, reviewMissionSource(project, selected).scope)
      assert.doesNotMatch(JSON.stringify(request.data), /other\.invalid|Unselected issue text/)
    },
  )

  await t.test(
    'confirmation belongs to the exact linked assignments, stage and draft revision',
    async (t) => {
      const { page, strip, stage, check, launch, show } = await setup(t, linked, github, draft)
      assert.equal(
        await strip.getByRole('link').getAttribute('href'),
        'https://github.com/Relay/Forms/pull/7',
      )
      assert.match(await strip.innerText(), /1 unfinished task · 1 active mission · 1 stale mission/)
      assert.match(await strip.innerText(), /1 unfinished · 1 unavailable/)
      assert.doesNotMatch(await strip.innerText(), /Other repository/)
      for (const [name, kind, id] of [
        [/Existing task/, 'task', 'one'],
        [/Existing run/, 'missions', 'active'],
        [/Older run/, 'missions', 'stale'],
      ]) {
        await strip.getByRole('button', { name }).click()
        assert.deepEqual(await page.evaluate(() => window.opened), { kind, id })
      }
      assert.ok(await launch.isDisabled())
      await check.check()
      const refreshed = structuredClone(linked)
      refreshed.tasks[0].status = 'waiting'
      refreshed.missions.reverse()
      await show(refreshed)
      assert.ok(await check.isChecked())
      refreshed.tasks[0].worker = 'Ada'
      await show(refreshed)
      assert.ok(await launch.isDisabled())
      await show(linked)
      assert.ok(!(await check.isChecked()))
      await check.check()
      await page.getByLabel('Mission goal', { exact: true }).fill('Improve the form layout')
      assert.ok(!(await check.isChecked()))
      await check.check()
      await stage.selectOption('verify')
      assert.ok(await launch.isDisabled())
      await check.check()
      await launch.click()
      await launch.click()
      const [request, retry] = await page.evaluate(() => window.sent)
      assert.deepEqual(retry, request)
      const selected = { github, stepId: 'verify' }
      assert.deepEqual(request.data.source, selected)
      assert.equal(request.data.expectedGitHub, reviewMissionSource(linked, selected).scope)
      assert.deepEqual(request.data.steps, draft.steps)
      assert.doesNotMatch(
        await page.evaluate(() => JSON.stringify(localStorage)),
        /expectedGitHub|Existing run/,
      )
      await show({ ...project, missions: [linked.missions[1]] })
      assert.ok(await launch.isDisabled())
      assert.ok(!(await check.isChecked()))
      await show(project)
      assert.equal(await check.count(), 0)
      assert.ok(await launch.isEnabled())
    },
  )

  for (const [width, height] of [
    [320, 568],
    [820, 580],
  ]) {
    await t.test('keyboard focus stays above the expanded preview at width ' + width, async (t) => {
      const plan = structuredClone(draft)
      plan.steps[1].title = 'Verify the form ' + 'long-label'.repeat(20)
      const { page, stage, check, launch, button } = await setup(t, linked, github, plan, { width, height })
      if (width === 320)
        await page.evaluate(() => {
          document.documentElement.dataset.theme = 'dark'
          document.documentElement.dataset.density = 'compact'
          document.documentElement.style.setProperty('--accent', '#ae9cff')
        })
      await button('Launch preview').click()
      await tabTo(page, stage)
      // Native select typeahead chooses the second numbered option.
      await page.keyboard.press('2')
      assert.equal(await stage.inputValue(), 'verify')
      await tabTo(page, check)
      await page.keyboard.press('Space')
      assert.ok(await launch.isEnabled())
      assert.ok(
        await page
          .locator('.missions, .ms-plan, .ms-gh-source')
          .evaluateAll((els) => els.every((el) => el.scrollWidth <= el.clientWidth)),
      )
    })
  }
})
