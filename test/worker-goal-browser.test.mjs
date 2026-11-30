import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { setWorkerGoal } from '../server/worker-goals.mjs'

test('thread goals are explicit, versioned and independent of the active turn', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for the worker goal test')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import { createRoot } from 'react-dom/client'
        import './src/style.css'
        import { Details } from './src/Details'
        import './src/workspace.css'
        import './src/themes.css'
        const root = createRoot(document.querySelector('.modal'))
        const act = async (type, data) => window.render(await window.applyGoal(type, data))
        window.render = p => root.render(
          <Details p={p} act={act} panel={{kind:'thread', id:p.workers[0].id}} foreground />
        )
        window.addEventListener('keydown', e => {
          if (e.key === 'Escape' && !e.defaultPrevented) root.unmount()
        })
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const project = makeProject('Recipes', '/fixture', 'main')
  const worker = { id: 'a', name: 'Ari', skin: 1, role: 'Engineer', chat: [] }
  project.workers.push(worker)
  const actions = []
  await page.exposeFunction('applyGoal', (type, data) => {
    actions.push({ type, ...data })
    if (type !== 'workerGoal') throw new Error(type)
    setWorkerGoal(worker, data)
    return project
  })
  await page.setContent(
    '<!doctype html><div class="shade drawer panel-thread"><div class="modal"></div></div>',
  )
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const publish = () => page.evaluate((p) => window.render(p), project)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const click = (name) => button(name).click()
  const focused = (loc) => loc.evaluate((el) => el === document.activeElement)
  const field = page.getByRole('textbox', { name: 'Agent goal' })
  const earlier = page.getByText('Current turn uses an earlier goal')
  const elsewhere = (text) =>
    setWorkerGoal(worker, { worker: worker.id, text, expectedRevision: worker.goal.revision })
  const fits = async () => {
    const modal = page.locator('.modal')
    assert.equal(await modal.evaluate((el) => el.scrollHeight <= el.clientHeight + 1), true)
    const goal = page.locator('.rd-worker-goal')
    assert.equal(await goal.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true)
  }
  const first = 'Keep the public API stable.'
  await publish()
  await button('Set goal').press('Enter')
  assert.equal(await focused(field), true)
  await fits()
  assert.equal(await field.getAttribute('maxlength'), '2000')
  assert.equal(await button('Save goal').isDisabled(), true)
  await field.fill(first)
  await field.press('Escape')
  assert.equal(await focused(button('Set goal')), true)
  assert.deepEqual(actions, [])
  await click('Set goal')
  assert.equal(await field.inputValue(), '')
  await field.fill('  ' + first + ' ')
  await click('Save goal')
  await button('Edit goal').waitFor()
  assert.deepEqual(actions, [{ type: 'workerGoal', worker: 'a', text: first, expectedRevision: 0 }])
  assert.equal(await focused(button('Edit goal')), true)

  // A stale write rejected before the browser receives a newer snapshot
  // must leave the draft intact. Accepting the new baseline is not a save.
  worker.run = { turn: 'turn1', settings: {}, goal: worker.goal }
  await publish()
  await click('Edit goal')
  assert.equal(await field.inputValue(), first)
  const draft = 'Preserve all existing routes.'
  await field.fill(draft)
  elsewhere('Prioritize security.')
  await click('Save goal')
  await page.locator('.rd-goal-editor textarea:not([readonly])').waitFor()
  assert.equal(actions[1].expectedRevision, 1)
  assert.equal(await field.inputValue(), draft)
  assert.equal(worker.goal.revision, 2)
  await publish()
  await page.getByText(/Now saved · Prioritize security/).waitFor()
  assert.equal(await button('Save goal').count(), 0)
  await click('Keep my draft')
  assert.equal(await field.inputValue(), draft)
  assert.equal(actions.length, 2)
  await click('Save goal')
  await button('Edit goal').waitFor()
  assert.equal(actions[2].expectedRevision, 2)
  assert.equal(worker.goal.text, draft)
  await earlier.click()
  await page.getByText(first, { exact: true }).waitFor()
  assert.equal(worker.run.goal.text, first)

  // A clear must not apply to a newer revision, even when it replaces the
  // saved goal during the confirmation step. Check the narrow layout too.
  await page.setViewportSize({ width: 320, height: 568 })
  await click('Edit goal')
  await click('Clear goal')
  assert.equal(await focused(button('Keep editing')), true)
  await page.keyboard.press('Escape')
  assert.equal(await focused(field), true)
  await click('Clear goal')
  elsewhere('x'.repeat(2000))
  await publish()
  await button('Keep my draft').waitFor()
  assert.equal(await button('Confirm clear').count(), 0)
  assert.equal(await field.inputValue(), draft)
  assert.equal(await focused(button('Cancel')), true)
  await fits()
  await click('Cancel')
  assert.equal(actions.length, 3)
  await click('Edit goal')
  assert.equal(await field.inputValue(), worker.goal.text)
  await click('Clear goal')
  await fits()
  await click('Confirm clear')
  await button('Set goal').waitFor()
  assert.equal(worker.goal.text, '')
  assert.equal(actions[3].expectedRevision, 4)
  await earlier.waitFor()
  await click('Set goal')
  await field.fill('New direction')
  await click('Save goal')
  await button('Edit goal').waitFor()
  assert.equal(actions[4].expectedRevision, 5)
  assert.deepEqual(
    actions.map((a) => a.type),
    Array(5).fill('workerGoal'),
  )

  worker.run = { checking: true }
  await publish()
  await earlier.waitFor({ state: 'hidden' })
  worker.run = { settings: {} }
  await publish()
  await page.getByText('Current turn started without a goal.').waitFor()
  delete worker.run
  worker.archived = true
  await publish()
  await page.getByText('Saved goal').click()
  await page.locator('.rd-worker-goal').getByText('New direction').waitFor()
  assert.equal(await button('Edit goal').count(), 0)
  elsewhere('')
  await publish()
  await page.locator('.rd-worker-goal').waitFor({ state: 'hidden' })
  assert.deepEqual(errors, [])
})
