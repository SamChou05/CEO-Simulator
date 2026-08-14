import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

test('task templates respect review choices and assignment controls', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for the task template test')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
        import { createRoot } from 'react-dom/client'
        import { Details } from './src/Details'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        const root = createRoot(document.querySelector('.modal'))
        const p = {
          id: 'garden', name: 'Garden', cwd: '/fixture', branch: 'main',
          workers: [{ id: 'a', name: 'Ari', role: 'Lead', lead: true, skin: 0, chat: [] }],
          tasks: [{ id: 'spec', worker: 'a', title: 'Draft spec', status: 'completed', at: 1, deps: [] }],
          messages: [], issues: [], events: [], notes: []
        }
        window.calls = []
        const act = async (type, data) => window.calls.push({ type, data })
        window.show = defaultReview => root.render(
          <Details p={{...p, defaultReview}} panel={{kind:'task', worker:'a'}} act={act} close={() => root.render(null)} />
        )
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  for (const [width, height, defaultReview] of [
    [390, 844, false],
    [1366, 860, false],
    [1366, 768, true],
  ]) {
    await t.test(`${width}px, review defaults to ${defaultReview}`, async (t) => {
      const page = await browser.newPage({ offline: true, viewport: { width, height } })
      t.after(() => page.close())
      page.setDefaultTimeout(5000)
      const errors = []
      page.on('pageerror', (error) => errors.push(error.message))
      await page.route('https://relay.invalid/', (route) =>
        route.fulfill({
          contentType: 'text/html',
          body: '<div class="app"><div class="shade panel-task"><div class="modal"></div></div></div>',
        }),
      )
      await page.goto('https://relay.invalid/')
      await page.addStyleTag({ content: output('.css') })
      await page.addScriptTag({ content: output('.js') })
      const show = () => page.evaluate((value) => window.show(value), defaultReview)
      const button = (name) => page.getByRole('button', { name, exact: true })
      const review = page.locator('[name=review]')
      const goal = page.locator('[name=title]')
      const template = page.getByLabel('Task template')
      const use = button('Use template')
      const replace = button('Replace fields')

      await show()
      assert.equal(await review.isChecked(), defaultReview)
      await review.setChecked(!defaultReview)
      await template.selectOption({ label: 'Review changes' })
      await use.click()
      assert.match(await goal.inputValue(), /^Review /)
      assert.equal(await review.isChecked(), !defaultReview)
      await page.getByText(/Automatic delegation ·/).click()
      await page.getByLabel('Delegation rules').selectOption('off')
      await page.locator('[name=requireCheck]').check()
      await page.getByText('Start after…', { exact: true }).click()
      await page.locator('[name=deps]').check()
      await template.selectOption({ label: 'Plan a feature' })
      await use.click()
      await replace.click()
      await button('Assign task').click()
      await goal.waitFor({ state: 'detached' })
      const [{ type, data }] = await page.evaluate(() => window.calls)
      assert.equal(type, 'task')
      assert.equal(data.review, !defaultReview)
      assert.equal(data.requireCheck, true)
      assert.deepEqual(data.delegation, { mode: 'off' })
      assert.deepEqual(data.deps, ['spec'])

      await show()
      await goal.fill('Check the schedule')
      await button('Save as template').click()
      await page.getByLabel('Template name').fill('Schedule')
      await button('Save template').click()
      await goal.clear()
      await review.setChecked(!defaultReview)
      await use.click()
      assert.equal(await goal.inputValue(), '')
      assert.equal(await review.isChecked(), !defaultReview)
      await page.getByText(defaultReview ? /turns result review on/ : /turns result review off/).waitFor()
      await page.locator('.rd-templates').getByRole('button', { name: 'Cancel' }).click()
      assert.equal(await goal.inputValue(), '')
      assert.equal(await review.isChecked(), !defaultReview)
      await use.click()
      await replace.click()
      assert.equal(await goal.inputValue(), 'Check the schedule')
      assert.equal(await review.isChecked(), defaultReview)
      await goal.clear()
      await use.click()
      assert.equal(await goal.inputValue(), 'Check the schedule')
      assert.equal(await page.evaluate(() => window.calls.length), 1)
      assert.deepEqual(errors, [])
    })
  }
})
