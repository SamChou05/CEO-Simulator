import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { demo } from '../server/demo.mjs'
import { makeProject } from '../server/store.mjs'

test('a dismissed repository picker cannot redirect a newer draft when its open succeeds', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for browser tests')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
    entryPoints: ['src/main.tsx'],
    loader: { '.woff2': 'empty' },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 1366, height: 900 } })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const projects = [demo()]
  let order = 10
  const opens = []
  const held = new Map()
  const failOnce = new Set(['/fixture/Harbor'])
  await page.route('**/*', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><body style="margin:0"><div id="root"></div>',
      })
    if (path === '/relay.svg') return route.fulfill({ status: 204 })
    if (path === '/api/cwd') return route.fulfill({ json: { cwd: '/fixture' } })
    if (path === '/api/state')
      return route.fulfill({
        headers: { 'X-Relay-Snapshot': 'first:' + (order += 10) },
        json: { projects, online: false },
      })
    if (path === '/api/action' && request.postDataJSON().type === 'open') {
      const { cwd } = request.postDataJSON()
      opens.push(cwd)
      await held.get(cwd)
      if (failOnce.delete(cwd))
        return route.fulfill({ status: 400, json: { error: 'Repository unavailable' } })
      const project = makeProject(cwd.split('/').at(-1), cwd, 'main')
      projects.push(project)
      return route.fulfill({ json: { result: project.id } })
    }
    errors.push(path)
    return route.abort()
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate((projects) => {
    window.EventSource = class {
      set onmessage(send) {
        window.publish = (projects, lastEventId) =>
          send({ data: JSON.stringify({ projects, online: false }), lastEventId })
        window.publish(projects, 'first:10')
      }
      close() {}
    }
  }, projects)
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })

  const header = page.locator('header h1')
  await header.waitFor()
  const dialog = (name) => page.getByRole('dialog', { name, exact: true })
  const picker = dialog('Open repository')
  const button = (name) => picker.getByRole('button', { name, exact: true })
  const field = picker.getByRole('textbox', { name: 'Repository path' })
  const focused = async (target) =>
    assert.ok(await target.evaluate((el) => el === document.activeElement), String(target))
  const enter = () => page.keyboard.press('Enter')
  const selected = () => page.evaluate(() => localStorage.getItem('relay:project'))

  // The demo Terminal opens a nested picker with a real Back button.
  await page.keyboard.press('ControlOrMeta+Backquote')
  const launch = dialog('Terminal').getByRole('button', { name: 'Open repository' })
  await launch.press('Enter')
  const initial = await selected()
  for (const [action, cwd] of [
    ['Back', '/fixture/Orchard'],
    ['Dismiss', '/fixture/Cedar'],
  ]) {
    const { promise, resolve } = Promise.withResolvers()
    held.set(cwd, promise)
    await field.fill(cwd)
    await Promise.all([page.waitForRequest('**/api/action'), enter()])
    await button('Opening…').waitFor()
    if (action === 'Back') {
      await page.keyboard.press('Shift+Tab')
      await page.keyboard.press('Shift+Tab')
    } else {
      assert.ok(await button('Opening…').isDisabled())
      assert.equal(await field.isEditable(), false)
      assert.ok(await picker.getByRole('button', { name: /Use current folder/ }).isDisabled())
      await enter()
      await page.keyboard.press('Tab')
    }
    await focused(button(action))
    await enter()
    if (action === 'Back') {
      await focused(launch)
      await enter()
    } else {
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
      await page.locator('.side-bottom').getByRole('button', { name: 'Open repository' }).press('Enter')
    }
    await focused(field)
    await field.fill('/fixture/Harbor')
    resolve()
    // Wait for React to render the late snapshot behind the modal.
    await page.locator('.project-name[title="' + cwd + '"]').waitFor({ state: 'attached' })
    assert.equal(await header.innerText(), 'Orbit')
    assert.equal(await selected(), initial)
    assert.equal(await field.inputValue(), '/fixture/Harbor')
    await focused(field)
  }

  // A rejected open preserves the same path for a keyboard retry.
  await enter()
  await page.getByRole('alert').filter({ hasText: 'Repository unavailable' }).waitFor()
  assert.equal(await field.inputValue(), '/fixture/Harbor')
  assert.ok(await field.isEditable())
  assert.ok(await button('Open repository').isEnabled())
  await focused(field)
  await enter()
  await header.getByText('Harbor', { exact: true }).waitFor()
  await picker.waitFor({ state: 'hidden' })
  assert.equal(await selected(), projects.at(-1).id)
  assert.deepEqual(opens, ['/fixture/Orchard', '/fixture/Cedar', '/fixture/Harbor', '/fixture/Harbor'])

  // A slow event stream can deliver an older frame after the HTTP snapshot
  // has selected the new repository. It must not undo that selection.
  const publish = (rows, cursor) =>
    page.evaluate(
      async ([rows, cursor]) => {
        window.publish(rows, cursor)
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      },
      [rows, cursor],
    )
  await publish(projects.slice(0, -1), 'first:' + (order - 1))
  assert.equal(await header.innerText(), 'Harbor')
  const restored = projects.map((p) => ({ ...p, name: p.name + ' online' }))
  await publish(restored, 'second:1')
  await header.getByText('Harbor online', { exact: true }).waitFor()
  await publish(projects, 'first:' + (order + 1))
  assert.equal(await header.innerText(), 'Harbor online')
  await publish(projects, 'second:2')
  await header.getByText('Harbor', { exact: true }).waitFor()
  assert.deepEqual(errors, [])
})
