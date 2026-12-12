import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

function harbor() {
  return {
    id: 'H',
    name: 'Harbor',
    workers: [
      { id: 'b', name: 'Bolt', role: 'Dev', run: { task: 'form', key: 'r1', turn: 't1' } },
      { id: 'a', name: 'Ari', role: 'Lead' },
      { id: 'q', name: 'Quinn', role: 'QA' },
    ],
    tasks: [
      { id: 'form', title: 'Build the sign-in form', worker: 'b', status: 'working' },
      { id: 'logs', title: 'Re-index archive logs', worker: 'b', status: 'queued' },
    ],
    issues: [],
    messages: [],
  }
}

test('on-behalf questions keep their reviewed source', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for the question source tests')
  }
  t.after(() => browser.close())

  // Keep the same panel mounted for each snapshot. Reject the simulated POST
  // so a late server refusal and a retry can be inspected without a provider.
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import { createRoot } from 'react-dom/client'
        import { flushSync } from 'react-dom'
        import './src/style.css'
        import './src/themes.css'
        import { Details } from './src/Details'
        const root = createRoot(document.querySelector('main'))
        window.sent = []
        const act = async (type, data) => {
          window.sent.push(JSON.parse(JSON.stringify({ type, ...data })))
          throw Error('Source changed')
        }
        window.show = p => flushSync(() => root.render(
          <Details p={p} panel={{kind:'message',worker:'b',source:'a'}} act={act} />
        ))
      `,
    },
    jsx: 'automatic',
    loader: { '.woff2': 'empty' },
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  async function mount(t, phone = false) {
    const p = harbor()
    const page = await browser.newPage({
      offline: true,
      hasTouch: phone,
      viewport: phone ? { width: 320, height: 568 } : { width: 1366, height: 768 },
    })
    page.setDefaultTimeout(4000)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    t.after(async () => {
      await page.close()
      assert.deepEqual(errors, [])
    })
    await page.setContent('<div class="shade"><main class="modal"></main></div>')
    if (phone) await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
    await page.addStyleTag({ content: output('.css') })
    await page.addScriptTag({ content: output('.js') })
    const push = () => page.evaluate((p) => window.show(p), p)
    const sent = () => page.evaluate(() => window.sent)
    const button = (name) => page.getByRole('button', { name, exact: true })
    const text = page.locator('textarea[name=text]')
    const files = page.getByLabel('Relevant files')
    const blocked = async () => {
      const count = (await sent()).length
      assert.ok(await button('Send question').isDisabled())
      await files.press('Enter')
      await page.locator('form').evaluate((form) => form.requestSubmit())
      assert.equal((await sent()).length, count)
    }
    await push()
    await text.fill('Offer a resend link?')
    await files.fill('signin.ts')
    return { p, page, push, sent, button, text, files, blocked }
  }

  await t.test('task and turn changes require separate review, even across tab switches', async (t) => {
    const { p, page, push, sent, button, text, files, blocked } = await mount(t)
    const bolt = p.workers[0]
    // The task changes before the first visit to the Question tab.
    p.tasks[0].status = 'completed'
    p.tasks[1].status = 'working'
    bolt.run = { task: 'logs', key: 'r2', turn: 't2' }
    await push()
    await button('Question').click()
    const status = page.getByRole('status')
    assert.match(await status.innerText(), /Build the sign-in form[\s\S]+Re-index archive logs/)
    await button('Message').click()
    await button('Question').click()
    await blocked()
    await button('Use current source').click()
    assert.deepEqual(await sent(), [])
    assert.equal(await text.inputValue(), 'Offer a resend link?')
    await text.fill('Keep the original timestamps?')
    await button('Send question').click()
    const [attempt] = await sent()
    assert.deepEqual(attempt.expectedSource, {
      project: 'H',
      worker: 'b',
      task: 'logs',
      run: 'r2',
      turn: 't2',
    })
    assert.equal(await text.inputValue(), attempt.text)
    assert.equal(await files.inputValue(), 'signin.ts')
    await button('Send question').click()
    assert.deepEqual(await sent(), [attempt, attempt])
    bolt.run.turn = 't3'
    await push()
    assert.match(await status.innerText(), /turn changed/)
    await blocked()
    await button('Use current source').click()
    await button('Send question').click()
    const retry = (await sent()).at(-1)
    assert.deepEqual(retry.expectedSource, { ...attempt.expectedSource, turn: 't3' })
    assert.notEqual(retry.key, attempt.key)
  })

  await t.test(
    'narrow screen preserves archived selections and requires an explicit replacement',
    async (t) => {
      const { p, page, push, sent, button, text, files, blocked } = await mount(t, true)
      const from = page.getByRole('combobox', { name: 'From', exact: true })
      const to = page.getByRole('combobox', { name: 'To', exact: true })
      await button('Question').click()
      p.workers[0].archived = true
      await push()
      assert.equal(await from.inputValue(), 'b')
      assert.match(await from.locator('option:checked').innerText(), /Bolt.*Archived/)
      await blocked()
      await from.selectOption('q')
      assert.match(await page.getByRole('status').innerText(), /Idle/)
      p.workers[1].archived = true
      await push()
      assert.equal(await to.inputValue(), 'a')
      await blocked()
      p.workers[1].archived = false
      await push()
      assert.equal(await text.inputValue(), 'Offer a resend link?')
      assert.equal(await files.inputValue(), 'signin.ts')
      await button('Send question').click()
      const [idle] = await sent()
      assert.deepEqual(idle.expectedSource, { project: 'H', worker: 'q', task: null, run: null, turn: null })
      p.workers[2].run = { key: 'r3', turn: 't3' }
      await push()
      await blocked()
      assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth))
      await from.selectOption('')
      await button('Send question').click()
      const personal = (await sent()).at(-1)
      assert.equal(personal.from, undefined)
      assert.equal(personal.expectedSource, undefined)
      assert.equal(personal.to, 'a')
    },
  )

  await t.test(
    'identical titles remain distinguishable and ordinary messages stay independent',
    async (t) => {
      const { p, push, page, button, sent, blocked } = await mount(t)
      const status = page.getByRole('status')
      p.tasks[1].title = p.tasks[0].title
      p.tasks[0].status = 'completed'
      p.tasks[1].status = 'working'
      p.workers[0].run = { task: 'logs', key: 'r2', turn: 't2' }
      await push()
      await button('Question').click()
      await blocked()
      assert.match(await status.innerText(), /form · form[\s\S]+form · logs/)
      await button('Message').click()
      await button('Send message').click()
      const [message] = await sent()
      assert.equal(message.from, 'b')
      assert.equal(message.expectedSource, undefined)
      delete p.workers[0].run
      p.tasks[1].status = 'waiting'
      await push()
      await button('Question').click()
      await blocked()
      assert.match(await status.innerText(), /No linked task/)
      assert.doesNotMatch(await status.innerText(), /Idle/)
    },
  )
})
