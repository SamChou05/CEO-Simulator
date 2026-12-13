import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { chromium } from 'playwright'
import { Coordinator } from '../server/coordinator.mjs'
import { makeProject, Store } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

test('a first lead can set up delegation without losing the assignment or starting work', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for lead onboarding tests')
  }
  t.after(() => browser.close())
  const output = await workspaceBundle({ production: true })
  for (const fromChat of [true, false]) {
    const db = new Store(':memory:')
    t.after(() => db.close())
    const project = makeProject('Garden', '/fixture/garden', 'main')
    project.workers.push({ id: 'lead', name: 'Ari', role: 'Engineer', skin: 0, chat: [], lead: true })
    db.save(project)
    const relay = new Coordinator(db, new EventEmitter())
    const viewport = fromChat ? { width: 320, height: 568 } : { width: 1280, height: 800 }
    const page = await browser.newPage({ offline: true, viewport })
    page.setDefaultTimeout(5000)
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.route('**/*', async (route) => {
      const request = route.request()
      const path = new URL(request.url()).pathname
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
      if (path === '/relay.svg') return route.fulfill({ status: 204 })
      if (path === '/api/state') return route.fulfill({ json: relay.snapshot() })
      const action = path === '/api/action' && request.postDataJSON()
      if (['limits', 'worker'].includes(action.type))
        return route.fulfill({ json: { result: await relay.action(action) } })
      errors.push(action || path)
      await route.abort()
    })
    await page.goto('https://relay.invalid/')
    await page.evaluate((snapshot) => {
      window.EventSource = class {
        set onmessage(fn) {
          fn({ data: JSON.stringify(snapshot) })
        }
        close() {}
      }
    }, relay.snapshot())
    await page.addStyleTag({ content: output('.css') })
    await page.addScriptTag({ content: output('.js') })
    await page.locator('header h1').waitFor()
    await page.keyboard.press('ControlOrMeta+k')
    await page.getByRole('combobox', { name: 'Search workspace' }).fill('Ari')
    await page.getByRole('option', { name: /Ari/ }).first().click()

    const dialog = page.getByRole('dialog')
    const button = (name) => dialog.getByRole('button', { name, exact: true })
    const chat = dialog.getByLabel('Message Ari')
    const ask = dialog.getByLabel('Ask Ari to plan and delegate this work')
    const field = fromChat ? chat : dialog.getByRole('textbox', { name: 'Goal', exact: true })
    const draft = 'Check the harvest rules'
    await chat.fill(draft)
    if (!fromChat) {
      await button('New task').click()
      await field.fill(draft)
      assert.ok(await ask.isDisabled())
      assert.ok(await button('Assign task').isEnabled())
    }
    await button('Add teammate').click()
    await dialog.getByLabel('Agent name').fill('Bo')
    await dialog.getByLabel('Role or purpose').fill('Tests')
    await dialog.getByLabel('Receive assignments from lead').uncheck()
    await button('Create agent').click()
    await button('Add teammate').waitFor()
    assert.equal(await field.inputValue(), draft)
    if (!fromChat) assert.ok(await ask.isDisabled())
    await button('Agent limits').click()
    await dialog.getByLabel('Team size limit').fill('3')
    await button('Save settings').click()
    await field.waitFor()
    assert.equal(await field.inputValue(), draft)
    assert.equal(await button('Add teammate').count(), 0)
    if (!fromChat) {
      assert.ok(await button('Assign task').isDisabled())
      await button('Use current settings').click()
      assert.ok(await button('Assign task').isEnabled())
    }
    if (fromChat) {
      await dialog.getByText(/0 eligible teammates · 1 new agent slot/).waitFor()
      await button('New task').click()
    }
    assert.equal(await dialog.getByLabel('Assign to').inputValue(), 'lead')
    assert.ok(await ask.isEnabled())
    assert.equal(await ask.isChecked(), false)
    // Switching to existing agents must continue to respect Bo's opt-out,
    // regardless of new agent slots. Add an eligible peer in place.
    await dialog.locator('summary').filter({ hasText: 'Automatic delegation' }).click()
    const rules = dialog.getByLabel('Delegation rules')
    await rules.selectOption('existing')
    assert.ok(await ask.isDisabled())
    assert.equal(await button('Agent limits').count(), 0)
    await button('Add teammate').click()
    await dialog.getByLabel('Agent name').fill('Kai')
    await dialog.getByLabel('Role or purpose').fill('Review')
    await button('Create agent').click()
    await ask.waitFor()
    assert.equal(await rules.inputValue(), 'existing')
    assert.equal(await dialog.getByLabel('Assign to').inputValue(), 'lead')
    assert.ok(await ask.isEnabled())
    assert.equal(await ask.isChecked(), false)
    assert.ok(await button('Assign task').isDisabled())
    // Check before clicking, since Playwright scrolls controls into view.
    const notice = button('Use current settings')
    assert.ok(
      await notice.evaluate((el) => {
        const warning = el.closest('.rd-callout').getBoundingClientRect()
        const body = el.closest('.rd-body').getBoundingClientRect()
        return warning.top >= body.top - 1 && warning.bottom <= body.bottom + 1
      }),
    )
    assert.ok(await dialog.evaluate((el) => el === document.activeElement))
    const context = dialog.locator('textarea[name=context]')
    await context.fill('Draft')
    const scroll = () => context.evaluate((el) => el.closest('.rd-body').scrollTop)
    const position = await scroll()
    await page.keyboard.type(' context')
    await page.keyboard.press('ControlOrMeta+k')
    await page.getByRole('combobox', { name: 'Search workspace' }).waitFor()
    await page.keyboard.press('Escape')
    await context.waitFor()
    assert.ok(await context.evaluate((el) => el === document.activeElement))
    assert.equal(await scroll(), position)
    await button('Use current settings').click()
    assert.ok(await button('Assign task').isEnabled())
    assert.equal(await rules.inputValue(), 'existing')
    assert.equal(relay.projects[0].workerLimit, 3)
    assert.equal(relay.projects[0].tasks.length, 0)
    assert.deepEqual(errors, [])
    await page.close()
  }
})
