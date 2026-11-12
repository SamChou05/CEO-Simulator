import assert from 'node:assert/strict'
import test from 'node:test'
import { start } from './helpers/team-project.mjs'

const design = {
  name: 'Garden dashboard',
  summary: 'Check the queue and see how many tasks are complete.',
  rules: [{ target: 'composer', css: 'border:2px solid #225555' }],
  panels: [
    {
      location: 'workspace',
      css: 'background:#123;color:white',
      items: [
        { kind: 'project', label: '', css: '' },
        { kind: 'queued', label: 'Waiting', css: 'color:#fba' },
        { kind: 'progress', label: 'Finished', css: 'flex-grow:1' },
        { kind: 'tasks', label: 'View queue', css: '' },
      ],
    },
    { location: 'abovePrompt', css: '', items: [{ kind: 'text', label: '<b>Keep shipping</b>', css: '' }] },
  ],
}
async function setup(t) {
  const app = await start(t)
  if (!app) return
  const { page, assignment, button, errors, actions } = app
  t.after(() => {
    assert.deepEqual(errors, [])
    assert.deepEqual(actions, [])
  })
  await page.setViewportSize({ width: 320, height: 568 })
  await assignment.waitFor()
  await page.keyboard.press('ControlOrMeta+,')
  await button('Workspace').click()
  const input = page.getByRole('textbox', { name: 'Describe your workspace' })
  await input.fill('Add a project dashboard and show my remaining work')
  const generate = button('Generate with Codex')
  return { ...app, input, generate }
}
test('mobile preview binds project updates and shortcut clicks, with no executable markup', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, relay, p, button, generate } = app
  await page.route('**/api/workspace-design', (route) => route.fulfill({ json: { design } }))
  await generate.click()
  await button('View workspace').click()
  await button('Keep design').click()
  const slot = page.locator('.design-slot[data-location=workspace]')
  await slot.getByText('Garden', { exact: true }).waitFor()
  await page.getByText('<b>Keep shipping</b>', { exact: true }).waitFor()
  assert.equal(await slot.locator('[data-component=queued] b').innerText(), '0')
  const state = relay.snapshot()
  state.projects.find((x) => x.id === p.id).tasks = ['completed', 'queued', 'cancelled'].map((status, i) => ({
    id: 'item' + i,
    title: 'Job ' + i,
    status,
    at: 1,
    deps: [],
    runs: [],
  }))
  await page.evaluate((s) => window.publish(s), state)
  await slot.getByRole('progressbar', { name: 'Finished' }).waitFor()
  assert.equal(await slot.locator('[data-component=progress] b').innerText(), '50%')
  assert.equal(await slot.locator('[data-component=queued] b').innerText(), '1')
  assert.ok(
    await slot.evaluate(
      (el) => el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth,
    ),
  )
  await button('View queue').click()
  await page.getByRole('heading', { name: 'Tasks', exact: true }).first().waitFor()
})
test('cancel, malformed replies, and multi-tab conflicts do not overwrite designs', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, generate, button, input } = app
  const started = Promise.withResolvers(),
    release = Promise.withResolvers()
  let count = 0
  await page.route('**/api/workspace-design', async (route) => {
    if (++count === 1) {
      started.resolve()
      await release.promise
    }
    return route.fulfill({
      json: { design: count === 2 ? { ...design, rules: [{ target: 'body', css: 'color:red' }] } : design },
    })
  })
  await generate.click()
  await started.promise
  await button('Cancel', page.locator('.workspace-prompt')).click()
  release.resolve()
  assert.ok((await input.inputValue()).startsWith('Add a project'))
  await generate.click()
  await page.getByText('Invalid interface design.').waitFor()
  await generate.click()
  await button('Keep design').waitFor()
  await page.evaluate((design) => {
    localStorage.setItem(
      'relay:interface:v1',
      JSON.stringify({ current: { ...design, name: 'From another tab' } }),
    )
    window.dispatchEvent(new StorageEvent('storage', { key: 'relay:interface:v1' }))
  }, design)
  await page.getByText('Saved design changed in another tab.').waitFor()
  assert.ok(await button('Keep design').isDisabled())
  await button('Discard').click()
  await page.getByText('From another tab').waitFor()
})

test('the first assignment routes /ui to settings before queuing or generating anything', async (t) => {
  const app = await start(t)
  if (!app) return
  const { page, assignment, button, errors, actions } = app
  const requests = []
  page.on('request', (req) => {
    if (req.url().includes('/api/workspace-design')) requests.push(req.url())
  })
  for (const key of ['Enter', 'ControlOrMeta+Enter', 'click']) {
    await assignment.fill('/ui Give my office a sunset gradient')
    if (key === 'click') await button('Customize Relay', app.form).click()
    else await assignment.press(key)
    assert.equal(
      await page.getByRole('textbox', { name: 'Describe your workspace' }).inputValue(),
      'Give my office a sunset gradient',
    )
    await button('Close settings').click()
    assert.equal(await assignment.inputValue(), '')
  }
  assert.deepEqual(requests, [])
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})
