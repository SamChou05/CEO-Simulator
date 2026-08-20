import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const title = 'Keep the old routes?'
const direction = 'Keep routes for one month.'
const reason = 'Links in release emails remain active.'

function project(id) {
  const workers = ['Nova', 'Pip', 'Fern'].map((name, i) => ({
    id: 'w' + i,
    name,
    role: 'Engineer',
    skin: i,
    chat: [],
  }))
  const tasks = workers.map((w, i) => ({
    id: 't' + i,
    title: 'Check ' + w.name + ' links',
    context: 'Check OLD links.',
    expected: 'Link audit',
    files: 'src/routes',
    worker: w.id,
    status: 'blocked',
    assignmentVersion: 'v1',
    deps: [],
    at: 1 + i,
  }))
  const issues = tasks.map((task, i) => ({
    id: 'q' + i,
    task: task.id,
    worker: task.worker,
    kind: 'question',
    title,
    reason,
    recommendation: direction,
    at: task.at,
  }))
  return { id, name: id, workers, tasks, issues, messages: [], events: [], notes: [] }
}

async function harness() {
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import {createRoot} from 'react-dom/client'
        import {flushSync} from 'react-dom'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import Attention from './src/attention/Attention'
        const root = createRoot(document.querySelector('.modal'))
        const close=()=>root.render(null)
        window.calls=[]
        const actFor=id=>(type,payload)=>new Promise(resolve=>{
          window.calls.push([id,type,payload])
          window.finish=resolve
        })
        window.show=p=>flushSync(()=>root.render(
          <Attention p={p} panel={{kind:'attention'}} snapshot={{projects:[p],online:true}}
            actFor={actFor} act={actFor(p.id)} close={close} jump={close} />
        ))
      `,
    },
    bundle: true,
    jsx: 'automatic',
    write: false,
    outdir: 'memory',
    loader: { '.woff2': 'dataurl' },
  })
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  return (
    '<!doctype html><style>' +
    output('.css') +
    '</style><div class="app"><div class="shade panel-attention"><div class="modal" role="dialog"></div></div></div><script>' +
    output('.js') +
    '</script>'
  )
}

test('shared answers compare the exact selection and keep only unsent drafts in this tab', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium to run group review checks')
  }
  t.after(() => browser.close())
  const html = await harness()
  for (const width of [1160, 360]) {
    await t.test('review at ' + width, async (child) => {
      const phone = width < 680
      const page = await browser.newPage({ offline: true, viewport: { width, height: 760 } })
      child.after(() => page.close())
      const errors = []
      page.on('pageerror', (error) => errors.push(error.message))
      page.setDefaultTimeout(3500)
      const origin = 'https://relay.invalid/'
      await page.route('**/*', (route) =>
        route.request().url() === origin
          ? route.fulfill({ contentType: 'text/html', body: html })
          : route.abort(),
      )
      await page.goto(origin)
      if (phone) await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
      const show = (p) => page.evaluate((data) => window.show(data), p)
      const calls = () => page.evaluate(() => window.calls)
      const button = (name) => page.getByRole('button', { name, exact: true })
      const check = (name) => page.getByRole('checkbox', { name: 'Include ' + name, exact: true })
      const box = page.getByRole('textbox', { name: 'Shared answer' })
      const recipients = page.locator('.ac-recipients')
      const open = async (p) => {
        await show(p)
        if (phone && !(await button('Answer together').isVisible()))
          await page.locator('.ac-preview').first().click()
        await button('Answer together').click()
      }
      const fits = () =>
        page
          .locator('.ac-batch, .ac-batch-body, .ac-recipients, .ac-compose, .ac-batch-actions')
          .evaluateAll((nodes) =>
            nodes.every(
              (n) => n.scrollWidth <= n.clientWidth + 1 && n.getBoundingClientRect().right <= innerWidth + 1,
            ),
          )
      const p = project('Garden')
      await open(p)
      assert.equal(await recipients.locator('.ac-fact').filter({ hasText: reason }).count(), 1)
      assert.equal(await recipients.locator('.ac-fact').filter({ hasText: direction }).count(), 1)
      assert.equal(await recipients.locator('.ac-differences').count(), 0)
      await button('Use shared recommendation').press('Space')
      assert.equal(await box.inputValue(), direction)
      assert.ok(await box.evaluate((el) => document.activeElement === el))
      await button('Discard draft').click()
      await open(p)
      assert.equal(await box.inputValue(), '')
      await button('Close').click()

      p.issues[1].recommendation = 'Retire now.\nRedirect only on mobile.'
      delete p.issues[2].recommendation
      p.issues[1].reason = 'Migration ends today.'
      p.tasks[1].context = 'Check old links.'
      p.tasks[1].expected = 'Redirect map'
      p.tasks[1].files = 'src/' + 'long-directory-'.repeat(20)
      await open(p)
      const diff = recipients.locator('.ac-differences')
      assert.match(await diff.innerText(), /Recommendation.*Reason.*Task context.*Expected outcome.*Files/s)
      assert.match(await diff.innerText(), /2 choices · 1 missing/)
      assert.match(await recipients.innerText(), /Not provided/)
      assert.ok(await fits())
      await button('Use recommendation from Pip').click()
      assert.equal(await box.inputValue(), p.issues[1].recommendation)
      await check('Fern').uncheck()
      const draft = '  Keep both routes.\nReview next month.  '
      await box.fill(draft)
      await button('Review answer').click()
      const summary = await recipients.innerText()
      for (const i of [0, 1]) {
        const task = p.tasks[i]
        for (const text of [
          task.title,
          task.context,
          task.expected,
          task.files,
          p.issues[i].reason,
          p.issues[i].recommendation,
        ])
          assert.ok(summary.includes(text), text)
      }
      assert.doesNotMatch(summary, /Fern|Not provided|missing/)
      assert.match(await page.locator('.ac-compose').innerText(), /To Nova, Pip/)
      assert.equal(await page.locator('.ac-answer-copy').textContent(), draft.trim())
      assert.ok(await fits())
      assert.deepEqual(await calls(), [])
      await button('Close').click()

      // Identical IDs in another repository must never pick up this text or selection.
      const other = { ...structuredClone(p), id: 'Web', name: 'Web' }
      await open(other)
      assert.equal(await box.inputValue(), '')
      assert.ok(await check('Fern').isChecked())
      await box.fill('Different direction')
      await button('Cancel').click()
      await button('Close').click()
      p.issues.reverse()
      await open(p)
      assert.equal(await box.inputValue(), draft)
      assert.equal(await check('Fern').isChecked(), false)
      assert.equal(await button('Send to 2 questions').count(), 0)
      assert.doesNotMatch(
        await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])),
        /Keep both routes|Different direction/,
      )
      await button('Review answer').click()
      p.tasks[2].assignmentVersion = 'v2'
      await show(p)
      assert.ok(await button('Send to 2 questions').isDisabled())
      assert.deepEqual(await calls(), [])
      await button('Close').click()
      await open(p)
      assert.equal(await box.inputValue(), '')
      await button('Close').click()

      await open(other)
      assert.equal(await box.inputValue(), 'Different direction')
      await check('Fern').uncheck()
      await button('Review answer').click()
      await button('Send to 2 questions').click()
      await button('Close').click()
      await open(other)
      assert.ok(await button('Sending…').isDisabled())
      assert.deepEqual(await calls(), [
        ['Web', 'resolveGroup', { ids: ['q0', 'q1'], title, answer: 'Different direction' }],
      ])
      await page.evaluate(() =>
        window.finish({ resolved: ['q0'], remaining: ['q1'], error: 'Delivery stopped.' }),
      )
      await page.getByRole('status').filter({ hasText: '1 of 2 questions answered' }).waitFor()
      await button('Done').click()
      await open(other)
      assert.equal(await box.inputValue(), '')
      assert.equal((await calls()).length, 1)
      await button('Close').click()

      // A duplicate display name must still identify a precise assignment.
      const twins = project('Twins')
      twins.workers[1].name = 'Nova'
      twins.issues[2].recommendation = 'Retire immediately.'
      await open(twins)
      assert.ok(await check('Nova · w1').isChecked())
      assert.equal(await page.getByRole('button', { name: /^Use recommendation from/ }).count(), 2)
      await check('Nova · w0').uncheck()
      assert.ok(await button('Use recommendation from Nova · w1').isVisible())
      await check('Nova · w0').check()
      await check('Fern').uncheck()
      await box.fill('Shared direction')
      await button('Review answer').click()
      assert.equal(await diff.count(), 0)
      assert.doesNotMatch(await recipients.innerText(), /Retire immediately/)
      assert.match(await page.locator('.ac-compose').innerText(), /Nova · w0, Nova · w1/)
      await button('Close').click()
      await page.reload()
      await open(twins)
      assert.equal(await box.inputValue(), '')
      assert.ok(await check('Fern').isChecked())
      if (!phone) {
        await box.fill('x'.repeat(16_385))
        await page.getByText('Large draft. Keep this panel open.').waitFor()
        await button('Close').click()
        await open(twins)
        assert.equal(await box.inputValue(), '')
      }
      assert.deepEqual(errors, [])
    })
  }
})
