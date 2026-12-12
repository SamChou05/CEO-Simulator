import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const relay = 'http://127.0.0.1:49305/'
const key = 'relay:preview:checks:Garden'
const check = {
  id: 'first-check',
  worker: 'b',
  actual: 'Clipped',
  expected: 'Visible',
  annotation: {
    id: 1,
    label: 'Save',
    note: 'Button outside the dialog',
    url: 'http://127.0.0.1:49306/dialog',
    viewport: { name: 'Mobile', width: 390, height: 844 },
    rect: { x: 290, y: 30, width: 100, height: 50 },
  },
  before: { id: 'private-photo-id', addedAt: 1000 },
}

async function harness() {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const { outputFiles } = await build({
    absWorkingDir: root,
    write: false,
    bundle: true,
    outdir: 'memory',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    stdin: {
      resolveDir: root,
      loader: 'tsx',
      contents: `
      import { useState } from 'react'
      import { createRoot } from 'react-dom/client'
      import Preview from './src/preview/Preview'
      import { Details } from './src/Details'

      const parent = { kind: 'preview' }
      const workers = ['a', 'b'].map(id => ({
        id, name:'Ari', role:'Engineer', branch:'main', chat:[], skin:0
      }))
      const p = { id:'Garden', name:'Garden', cwd:'/synthetic', paused:true,
        workers, notes:[], issues:[], messages:[], events:[],
        tasks:['other','assigned'].map(id => ({
          id, title:'Inspect dialog', worker:'b', status:'queued', at:1000, deps:[], context:'', expected:''
        }))
      }
      window.sent = []
      async function act(type, data) {
        window.sent.push({type, data})
        if (window.hold) await new Promise(resolve => window.finish = resolve)
        return 'assigned'
      }
      function Stack() {
        const [panel, open] = useState()
        const close = () => open(undefined)
        const props = {p, snapshot:{online:false, projects:[p]}, act, open, close}
        return <>
          <div hidden={!!panel}><Preview {...props} panel={parent}/></div>
          {panel && <>
            <button onClick={close}>Back</button>
            <Details {...props} parentPanel={parent} panel={panel}/>
          </>}
        </>
      }
      createRoot(document.querySelector('main')).render(<Stack/>)
      `,
    },
  })
  return (
    '<!doctype html><main></main><script>' +
    outputFiles.find((f) => f.path.endsWith('.js')).text +
    '</script>'
  )
}

test('saved Preview checks hand off to the real task form without exposing local evidence', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium to run preview handoff tests')
  }
  t.after(() => browser.close())
  const html = await harness()
  const errors = []
  const context = await browser.newContext()
  context.setDefaultTimeout(5000)
  context.on('page', (page) => page.on('pageerror', (error) => errors.push(error.message)))
  await context.route('**/*', (route) => {
    const url = route.request().url()
    if (url === relay) return route.fulfill({ contentType: 'text/html', body: html })
    if (url.startsWith(relay) && route.request().resourceType() === 'image')
      return route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg"/>',
      })
    errors.push('Unexpected request ' + url)
    return route.abort()
  })
  const page = await context.newPage()
  const peer = await context.newPage()
  await peer.goto(relay)
  const update = (rows) =>
    peer.evaluate(([key, rows]) => localStorage.setItem(key, JSON.stringify(rows)), [key, rows])
  const read = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), key)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const draft = button('Draft feedback for Save')
  const goal = page.locator('textarea[name=title]')
  const text = page.locator('textarea[name=context]')
  const reference = page.locator('textarea[name=evidence]')
  const owner = page.locator('.rd-form .rd-field select').first()
  async function reopen() {
    await page.goto(relay)
    await button('Checks').click()
    await draft.first().waitFor()
  }
  await update([check, { ...check, id: 'second-check' }])
  await reopen()
  await draft.first().click()
  const labels = ['Ari · Engineer · a · main', 'Ari · Engineer · b · main']
  await owner.waitFor()
  assert.deepEqual(await owner.locator('option').allTextContents(), labels)
  assert.equal(await owner.locator('option:checked').textContent(), labels[1])
  await goal.fill('For the first Ari only')
  await owner.selectOption({ label: labels[0] })
  await text.fill('Private edit')
  await button('Back').click()
  await draft.last().click()
  assert.equal(await owner.inputValue(), 'b')
  assert.equal(await goal.inputValue(), '')
  assert.ok((await reference.inputValue()).includes(check.annotation.note))
  await button('Back').click()
  await draft.first().click()
  assert.equal(await text.inputValue(), 'Private edit')
  assert.equal(await owner.locator('option:checked').textContent(), labels[0])
  await button('Back').click()
  await draft.last().click()
  await goal.fill('Inspect dialog')
  await button('Assign task').click()
  await draft.first().waitFor()
  const sent = await page.evaluate(() => window.sent)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].type, 'task')
  assert.equal(sent[0].data.worker, 'b')
  assert.equal(sent[0].data.context, '')
  assert.equal(sent[0].data.evidence.kind, 'preview')
  assert.doesNotMatch(JSON.stringify(sent), /private-photo-id|second-check|previewCheck|Private edit/)
  assert.deepEqual(
    (await read()).map((c) => c.taskId),
    [undefined, 'assigned'],
  )
  await reopen()
  await page.getByText('Steps and results').last().click()
  assert.equal(await button('Open linked task · Inspect dialog').getAttribute('title'), 'Task assigned')
  await button('Open linked task · Inspect dialog').click()
  await page.getByText('Inspect dialog', { exact: true }).first().waitFor()
  await button('Back').click()

  // A new link can have the same owner, URL, text and pictures. Never carry
  // a private draft or its edited recipient over to the replacement task.
  await update([{ ...check, taskId: 'assigned', editVersion: 1 }])
  await reopen()
  await draft.click()
  await owner.selectOption('a')
  await text.fill('Only for the first task')
  await button('Back').click()
  await draft.click()
  assert.equal(await text.inputValue(), 'Only for the first task')
  await button('Back').click()
  await update([{ ...check, taskId: 'other', earlierTaskIds: ['assigned'], editVersion: 2 }])
  await page.getByText('Steps and results').click()
  await button('Open earlier task · Inspect dialog').waitFor()
  await draft.click()
  assert.equal(await owner.inputValue(), 'b')
  assert.equal(await text.inputValue(), '')
  await button('Back').click()

  // Another tab can invalidate a pending delete, a draft, or an in-flight task receipt.
  await update([check])
  await reopen()
  await button('Delete check Save').click()
  await button('Delete').waitFor()
  const result = { status: 'fail', at: 2000, actual: 'Clipped again' }
  await update([{ ...check, result }])
  await page.getByText('Failed', { exact: true }).waitFor()
  assert.equal(await button('Delete').count(), 0)
  await draft.click()
  await goal.fill('Review the old failure')
  const pass = { ...check, result: { status: 'pass', at: 3000, actual: 'Now visible' } }
  await update([pass])
  await button('Assign task').click()
  await page.getByText(/This preview check changed/).waitFor()
  assert.equal(await goal.inputValue(), 'Review the old failure')
  assert.deepEqual(await page.evaluate(() => window.sent), [])
  await button('Back').click()
  await draft.click()
  assert.match(await reference.inputValue(), /PASS/)
  await goal.fill('Review the pass')
  await page.evaluate(() => (window.hold = true))
  await button('Assign task').click()
  await page.waitForFunction(() => typeof window.finish === 'function')
  await update([check])
  await page.evaluate(() => window.finish())
  await draft.waitFor()
  assert.equal((await read())[0].taskId, undefined)

  await button('Edit check Save').click()
  await page.getByLabel('Steps to reproduce').fill('Open the dialog')
  assert.equal(await page.getByLabel('Include original note in feedback').isChecked(), true)
  await button('Save check').click()
  await draft.click()
  assert.ok((await reference.inputValue()).includes(check.annotation.note))
  assert.equal((await read())[0].before, undefined)
  assert.deepEqual(errors, [])
})
