import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const project = {
  id: 'calendar',
  name: 'Calendar',
  cwd: '/fixture',
  branch: 'main',
  workers: [{ id: 'ari', name: 'Ari', role: 'Engineer', skin: 0, chat: [] }],
  tasks: [],
  messages: [],
  issues: [],
  events: [],
  notes: [],
}
const item = { repo: 'Cedar/Calendar', kind: 'issue', number: 7 }
const fork = { ...item, repo: 'Fork/Calendar' }
const templateKey = 'relay:missions:templates:calendar'
const manualKey = 'relay:missions:draft:calendar'
const key = (ref = item) =>
  'relay:missions:github:' + JSON.stringify([project.id, ref.repo.toLowerCase(), ref.kind, ref.number])
const stage = {
  id: 'fix',
  worker: 'ari',
  title: 'Fix date handling',
  context: 'Use UTC',
  files: 'date.ts',
  expected: 'Working dates',
  review: false,
  deps: [],
  codeDeps: [],
}
const template = {
  id: 'calendar-tests',
  name: 'Calendar tests',
  goal: 'Verify dates',
  steps: [stage, { ...stage, id: 'check', title: 'Check output', deps: ['fix'], review: true }],
}
const manual = { missionId: 'manual', goal: 'Independent project draft', steps: [stage] }
const linked = {
  ...manual,
  missionId: 'linked',
  goal: 'Existing GitHub draft',
  source: { github: item, stepId: stage.id },
}

// Exercise the actual Missions entry point. Capture any navigation or launch
// attempt locally, and mount a fresh editor when the user reopens the item.
async function harness() {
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
        import Missions from './src/missions/Missions'
        const root = createRoot(document.querySelector('.modal'))
        window.calls = []
        const act = async (type, data) => window.calls.push({type, data})
        const open = panel => window.calls.push({panel})
        const close = () => root.render(null)
        window.mount = ([p,github]) => flushSync(() => root.render(
          <Missions p={p} panel={{kind:'missions',tab:'plan',github}} act={act} open={open} close={close}/>
        ))
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  return `<!doctype html><style>${output('.css')}</style><div class="app"><div class="shade panel-missions">
    <div class="modal" role="dialog"></div></div></div><script>${output('.js')}</script>`
}

test('GitHub item drafts in the mission planner', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium to test GitHub drafts')
  }
  t.after(() => browser.close())
  const body = await harness()
  const origin = 'https://relay.invalid/'
  async function setup(t, raw) {
    const context = await browser.newContext({ offline: true })
    context.setDefaultTimeout(4500)
    const errors = []
    context.on('weberror', (e) => errors.push(e.error().message))
    await context.route(origin, (route) => route.fulfill({ contentType: 'text/html', body }))
    const page = await context.newPage()
    t.after(async () => {
      try {
        assert.deepEqual(errors, [])
        assert.deepEqual(await page.evaluate(() => window.calls), [])
        assert.deepEqual(await stored(manualKey), manual)
      } finally {
        await context.close()
      }
    })
    await page.goto(origin)
    await page.evaluate((entries) => Object.assign(localStorage, entries), {
      [templateKey]: JSON.stringify([template]),
      [manualKey]: JSON.stringify(manual),
      ...(raw !== undefined && { [key()]: raw }),
    })
    const stored = (slot = key()) => page.evaluate((slot) => JSON.parse(localStorage.getItem(slot)), slot)
    const mount = (ref = item) => page.evaluate((data) => window.mount(data), [project, ref])
    const button = (name) => page.getByRole('button', { name, exact: true })
    const click = (name) => button(name).click()
    const close = async () => {
      await click('Close')
      await page.locator('.missions').waitFor({ state: 'detached' })
    }
    const choose = async () => {
      await page.getByLabel('Workflow template', { exact: true }).selectOption(template.id)
      await page.getByRole('radio', { name: /Stage 2/ }).check()
    }
    const prepare = async () => {
      await choose()
      await click('Prepare draft')
      await receiver.waitFor()
    }
    const receiver = page.getByLabel('Receiving stage')
    const goal = page.locator('[name=goal]')
    await mount()
    return { page, button, click, close, stored, mount, choose, prepare, goal, receiver }
  }

  // Wait for a visible change in the first tab after each peer write so
  // separate revisions cannot be coalesced into one storage event.
  async function peerWriter(page) {
    const peer = await page.context().newPage()
    await peer.goto(origin)
    return (value, slot = key()) =>
      peer.evaluate(
        ([slot, value]) =>
          value === null ? localStorage.removeItem(slot) : localStorage.setItem(slot, JSON.stringify(value)),
        [slot, value],
      )
  }

  await t.test('opening creates nothing and edits resume only for the same full repository', async (t) => {
    const { page, button, close, stored, mount, prepare, goal, receiver } = await setup(t)
    assert.ok(await button('Prepare draft').isDisabled())
    assert.equal(await stored(), null)
    await prepare()
    const first = await stored()
    assert.deepEqual(first.source, { github: item, stepId: first.steps[1].id })
    assert.notEqual(first.source.stepId, template.steps[1].id)
    await goal.fill('Edited calendar goal')
    const edited = await stored()
    assert.notEqual(edited.missionId, first.missionId)
    await close()

    await mount(fork)
    assert.equal(await button('Resume draft').count(), 0)
    await prepare()
    const other = await stored(key(fork))
    assert.deepEqual(other.source, { github: fork, stepId: other.steps[1].id })
    assert.deepEqual(await stored(), edited)
    await close()

    await mount({ ...item, repo: 'cedar/calendar' })
    assert.equal(await receiver.count(), 0)
    await button('Resume draft').click()
    assert.equal(await goal.inputValue(), 'Edited calendar goal')
    assert.equal(await receiver.inputValue(), first.source.stepId)
    assert.deepEqual(await stored(), edited)
    await close()
    await mount(null)
    assert.equal(await goal.inputValue(), manual.goal)
    assert.equal(await page.getByLabel('GitHub source').count(), 0)
    assert.deepEqual(await stored(key(fork)), other)
    assert.deepEqual(await stored(templateKey), [template])
  })

  await t.test('template and JSON replacements drop the recipient and never export the source', async (t) => {
    const { page, button, click, close, stored, mount, prepare, receiver } = await setup(t)
    await prepare()
    const first = await stored()
    await click('Templates (1)')
    await click('Save as template')
    await page.getByLabel('Template name').fill('Reusable version')
    await click('Save template')
    const [copy] = await stored(templateKey)
    assert.deepEqual(copy, { id: copy.id, name: 'Reusable version', goal: first.goal, steps: first.steps })
    const write = await peerWriter(page)
    await click('Load')
    const revised = { ...copy, steps: [stage, { ...template.steps[1], title: 'Run revised tests' }] }
    await write([revised, template], templateKey)
    await page.getByText(/plan or template changed/).waitFor()
    assert.equal(await button('Load template').count(), 0)
    assert.deepEqual(await stored(), first)
    await click('Cancel')
    await click('Load')
    await click('Load template')
    const replaced = await stored()
    assert.equal(replaced.steps[1].title, 'Run revised tests')
    assert.notEqual(replaced.steps[1].id, first.steps[1].id)
    const launch = button('Launch mission')
    assert.equal(await receiver.inputValue(), '')
    assert.ok(await launch.isDisabled())
    await close()
    await mount()
    await click('Resume draft')
    assert.equal(await receiver.inputValue(), '')
    assert.ok(await launch.isDisabled())
    await receiver.selectOption(replaced.steps[0].id)
    assert.ok(await launch.isEnabled())

    await click('JSON')
    const json = await page.getByLabel('Workflow JSON', { exact: true }).inputValue()
    assert.doesNotMatch(json, /github|Cedar|stepId|source|missionId/i)
    assert.equal(JSON.parse(json).goal, template.goal)
    await click('Preview import')
    for (const index of [1, 2]) await page.getByLabel('Owner for stage ' + index).selectOption('ari')
    await click('Apply to draft')
    const imported = await stored()
    assert.notEqual(imported.steps[0].id, replaced.steps[0].id)
    assert.equal(await receiver.inputValue(), '')
    assert.ok(await launch.isDisabled())
    await receiver.selectOption(imported.steps[1].id)
    assert.ok(await launch.isEnabled())
    assert.deepEqual((await stored()).source, { github: item, stepId: imported.steps[1].id })
    await click('Templates (2)')
    await click('Clear draft')
    await click('Confirm clear')
    await button('Prepare draft').waitFor()
    assert.equal(await stored(), null)
    assert.deepEqual(await stored(templateKey), [revised, template])
  })

  await t.test('malformed drafts remain available for copying until explicitly discarded', async (t) => {
    const raw = '{"broken":"<button>Launch mission</button>"'
    const { page, button, click, close, stored, mount } = await setup(t, raw)
    const saved = page.getByLabel('Saved draft')
    assert.equal(await saved.inputValue(), raw)
    assert.ok(!(await saved.isEditable()))
    for (const label of ['Launch mission', 'Prepare draft', 'Resume draft'])
      assert.equal(await button(label).count(), 0)
    await click('Discard draft')
    await click('Keep draft')
    await close()
    await mount()
    assert.equal(await saved.inputValue(), raw)
    await click('Discard draft')
    await click('Confirm discard')
    await button('Prepare draft').waitFor()
    assert.equal(await stored(), null)
    assert.deepEqual(await stored(templateKey), [template])
  })

  for (const action of ['Prepare draft', 'Confirm discard']) {
    await t.test(action + ' cannot replace a revision before its storage event arrives', async (t) => {
      const discard = action === 'Confirm discard'
      const { page, button, click, stored, choose } = await setup(
        t,
        discard ? JSON.stringify(linked) : undefined,
      )
      const latest = { ...linked, missionId: 'new', goal: 'Edited elsewhere' }
      if (discard) await click('Discard draft')
      else await choose()
      await button(action).evaluate(
        (node, [slot, value]) => {
          localStorage.setItem(slot, JSON.stringify(value))
          node.click()
        },
        [key(), latest],
      )
      await page
        .getByRole('alert')
        .filter({ hasText: /changed in another tab/ })
        .waitFor()
      assert.deepEqual(await stored(), latest)
      assert.equal(await button('Confirm discard').count(), 0)
      await page.getByText(latest.goal).waitFor()
    })
  }

  await t.test('discard confirmation never revives when a peer restores the old text', async (t) => {
    const { page, button, click, stored } = await setup(t, JSON.stringify(linked))
    const write = await peerWriter(page)
    const replacement = { ...linked, missionId: 'replacement', goal: 'Updated goal' }
    await click('Discard draft')
    await write(replacement)
    await page.getByText(replacement.goal).waitFor()
    assert.equal(await button('Confirm discard').count(), 0)
    await write(linked)
    await page.getByText(linked.goal).waitFor()
    assert.equal(await button('Confirm discard').count(), 0)
    assert.ok(await button('Resume draft').isEnabled())
    assert.deepEqual(await stored(), linked)
  })

  await t.test('a remote discard and replacement preserve unfinished JSON edits', async (t) => {
    const { page, button, click, stored } = await setup(t, JSON.stringify(linked))
    const write = await peerWriter(page)
    await click('Resume draft')
    await click('JSON')
    const json = page.getByLabel('Workflow JSON', { exact: true })
    const edit = '{"goal":"Unfinished local edit"'
    await json.fill(edit)
    await write(null)
    await page
      .getByRole('alert')
      .filter({ hasText: /draft was cleared in another tab/ })
      .waitFor()
    assert.equal(await json.inputValue(), edit)
    assert.equal(await stored(), null)
    const damaged = { missionId: 'partial' }
    await write(damaged)
    await page
      .getByRole('alert')
      .filter({ hasText: /draft is unreadable/ })
      .waitFor()
    assert.equal(await json.inputValue(), edit)
    assert.equal(await button('Preview replacement').count(), 0)
    assert.deepEqual(await stored(), damaged)
    const replacement = { ...linked, missionId: 'new-plan', goal: 'New external draft' }
    await write(replacement)
    await page.getByText(replacement.goal).waitFor()
    assert.equal(await json.inputValue(), edit)
    await click('Back to plan')
    await click('Discard edits')
    assert.equal(await button('Launch mission').count(), 0)
    await click('Review updated plan')
    assert.ok(await button('Launch mission').isEnabled())
    assert.deepEqual(await stored(), replacement)
  })
})
