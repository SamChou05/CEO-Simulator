import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

test('the mission filter explains new assignments without changing their target or membership', async (t) => {
  const p = makeProject('Library', '/library', 'main')
  p.workers = ['outside', 'inside'].map((id, skin) => ({
    id,
    name: 'Kai',
    role: 'Engineer',
    chat: [],
    skin,
    lead: id === 'inside',
  }))
  p.tasks = [
    { id: 'draft', worker: 'inside', title: 'Prepare release', status: 'completed', at: 1, deps: [] },
  ]
  p.missions = [{ id: 'release', goal: 'Ship release', at: 2, steps: [{ id: 'plan', task: 'draft' }] }]
  // Matching goals should use the run number from the mission picker.
  p.missions.push({ id: 'earlier', goal: 'Ship release', at: 1, steps: [] })
  const snapshot = { projects: [p], online: true, signedIn: true, models: [] }

  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 680 } })
  page.setDefaultTimeout(5000)
  const output = await workspaceBundle({ production: true, fonts: true })
  const calls = [],
    errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (r) => {
    const req = r.request(),
      path = new URL(req.url()).pathname
    if (path === '/')
      return r.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    if (path === '/api/action') {
      calls.push(req.postDataJSON())
      return r.fulfill({ json: { result: 'new' } })
    }
    if (path === '/api/state') return r.fulfill({ json: snapshot })
    return r.fulfill({ status: 204 })
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate((initial) => {
    localStorage.setItem('relay:project', initial.projects[0].id)
    localStorage.setItem('relay:view', 'map')
    localStorage.setItem('relay:prefs', JSON.stringify({ start: 'last' }))
    window.EventSource = class {
      set onmessage(fn) {
        window.publish = (snapshot) => fn({ data: JSON.stringify(snapshot) })
        window.publish(initial)
      }
      close() {}
    }
  }, snapshot)
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })

  const filter = page.getByLabel('Mission filter', { exact: true })
  const dialog = page.getByRole('dialog')
  const assign = dialog.getByRole('combobox', { name: 'Assign to', exact: true })
  const hint = dialog.getByRole('status').filter({ hasText: 'separate from the filtered mission' })
  const newTask = page.getByTitle('New task', { exact: true }).first()
  await filter.selectOption('release')
  for (const target of ['outside', 'inside']) {
    await newTask.press('Enter')
    const title = 'Independent assignment for ' + target
    await dialog.locator('[name=title]').fill(title)
    assert.equal(await assign.inputValue(), 'outside')
    assert.equal(await assign.getAttribute('aria-describedby'), await hint.getAttribute('id'))
    assert.match(await hint.innerText(), /Run 2 · Ship release.*outside this filter/)
    await assign.selectOption('inside')
    assert.match(await hint.innerText(), /Ship release/)
    assert.doesNotMatch(await hint.innerText(), /outside this filter/)
    const plan = dialog.getByRole('checkbox', { name: 'Draft a mission for my review' })
    await plan.check()
    assert.equal(await hint.count(), 0)
    await plan.uncheck()
    await assign.selectOption(target)
    assert.equal((await hint.innerText()).includes('outside this filter'), target === 'outside')
    if (target === 'inside') {
      p.missions[0].goal = 'Long goal ' + 'x'.repeat(500)
      await page.evaluate((s) => window.publish(s), snapshot)
      await hint.filter({ hasText: 'Long goal' }).waitFor()
      assert.ok((await hint.innerText()).length < 150)
      assert.ok(await hint.evaluate((el) => el.scrollWidth <= el.clientWidth))
    }
    await dialog.getByRole('button', { name: 'Assign task' }).press('Enter')
    await dialog.waitFor({ state: 'hidden' })
    const submitted = calls.at(-1)
    assert.equal(submitted.type, 'task')
    assert.equal(submitted.project, p.id)
    assert.equal(submitted.title, title)
    assert.equal(submitted.worker, target)
    assert.equal('mission' in submitted, false)
    assert.equal('activeMission' in submitted, false)
    assert.equal('parent' in submitted, false)
    assert.equal(await filter.inputValue(), 'release')
  }
  await page.getByRole('button', { name: 'Clear mission filter' }).click()
  await newTask.press('Enter')
  assert.equal(await assign.inputValue(), 'outside')
  assert.equal(await assign.getAttribute('aria-describedby'), null)
  assert.equal(await hint.count(), 0)
  assert.equal(calls.length, 2)
  assert.deepEqual(errors, [])
})
