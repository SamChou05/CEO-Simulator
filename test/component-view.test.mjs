import assert from 'node:assert/strict'
import test from 'node:test'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { validView } from '../src/design/component-view-spec.mjs'

const label = 'Filter'
const input = { type: 'input', id: 'search', label, value: '' }
const button = { type: 'button', id: 'add', text: 'Add' }
const link = { type: 'link', command: 'tasks', text: 'Open tasks' }
const select = { type: 'select', id: 'show', label: 'Show', value: 'All', options: ['All', 'Active'] }
const chart = { type: 'chart', label: 'History', values: [-Number.MAX_VALUE, 0, Number.MAX_VALUE] }
const progress = { type: 'progress', label: 'Coverage', value: 32.5 }
const column = (...children) => ({ type: 'column', children })

test('authored views allow only typed, bounded, inert trees with recognized commands', () => {
  const view = column(input, button, link, select, chart, progress)
  assert.equal(validView(view), true)
  let deep = button
  for (let i = 0; i < 10; i++) deep = column(deep)
  for (const node of [
    { type: 'iframe', src: 'https://example.invalid' },
    { type: 'constructor' },
    { type: ['button'], text: 'malformed', id: 'x' },
    { ...button, onClick: 'alert(1)' },
    { ...button, dangerouslySetInnerHTML: { __html: 'foo' } },
    { ...button, __proto__: { onClick: 'evil' } },
    { ...button, disabled: 'false' },
    { ...button, id: '' },
    { ...button, text: '' },
    { ...button, css: 'background: url(https://example.invalid)' },
    { ...button, css: 'background-image:image-set("remote" 1x)' },
    { ...button, css: 'position: fixed' },
    { ...input, value: 'line1\nline2' },
    { ...input, value: 'A'.repeat(4097) },
    { ...input, label: '\u202e' },
    { ...link, command: 'task' },
    { ...select, value: 'Missing' },
    { ...select, options: ['All', 'All'] },
    { ...chart, values: [0, Infinity] },
    { ...chart, values: Array(121).fill(1) },
    { ...chart, variant: 'image' },
    { ...progress, value: 101 },
    column(button, button),
    column(...Array(240).fill({ type: 'text', text: 'x' })),
    column(),
    deep,
    null,
  ])
    assert.equal(validView(node), false, JSON.stringify(node).slice(0, 100))
})

test('offline component view keeps fast edits, contains form events and safely renders charts and text', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (error.message.includes("Executable doesn't exist")) return t.skip('Install Playwright Chromium')
    throw error
  }
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 568 } })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: process.cwd(),
      contents: `
      import {createRoot} from 'react-dom/client'
      import {flushSync} from 'react-dom'
      import './src/style.css'
      import './src/themes.css'
      import {ComponentView} from './src/design/ComponentView'
      const root=createRoot(document.querySelector('#root'))
      window.events=[]
      document.querySelector('form').onsubmit=e=>{e.preventDefault();window.events.push('submitted')}
      window.draw=([view,pending])=>flushSync(()=>root.render(
        <ComponentView view={view} pending={pending} onEvent={e=>window.events.push(e)} onNavigate={c=>window.events.push(c)}/>
      ))
    `,
    },
    outdir: 'memory',
    jsx: 'automatic',
    bundle: true,
    write: false,
  })
  await page.setContent('<form><div id="root"></div><button type="submit">Start task</button></form>')
  const content = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  await page.addStyleTag({ content: content('.css') })
  await page.addScriptTag({ content: content('.js') })
  const output = (value = '') =>
    column(
      { type: 'heading', text: 'Filters' },
      { type: 'row', children: [{ ...input, value }, select, button, link] },
      { type: 'checkbox', id: 'pin', label: 'Pinned', value: false },
      { ...button, id: 'later', text: 'Later', disabled: true },
      { type: 'text', text: '<img src=x onerror=alert(1)>', css: 'font-size:15px;color:#194f31' },
      { type: 'text', text: 'X'.repeat(500) },
      progress,
      chart,
      { ...chart, variant: 'bar', label: 'Trend' },
    )
  const draw = (view, pending = false) => page.evaluate((data) => window.draw(data), [view, pending])
  await draw(output(), true)
  const field = page.getByRole('textbox', { name: label })
  await field.pressSequentially('abc')
  await draw(output('a'), true)
  assert.equal(await field.inputValue(), 'abc')
  for (const field of await page.locator('#root input, #root select').all()) {
    assert.equal(await field.evaluate((el) => el.form === null), true)
    await field.press('Enter')
  }
  await field.focus()
  await draw(output('ABC'))
  assert.equal(await field.inputValue(), 'ABC')
  assert.ok(await field.evaluate((el) => document.activeElement === el))
  await page.getByRole('button', { name: 'Add' }).press('Space')
  await page.getByRole('checkbox', { name: 'Pinned' }).check()
  await page.getByRole('combobox', { name: 'Show' }).selectOption('Active')
  await page.getByRole('button', { name: 'Open tasks' }).click()
  assert.deepEqual(await page.evaluate(() => window.events), [
    { id: 'search', value: 'a' },
    { id: 'search', value: 'ab' },
    { id: 'search', value: 'abc' },
    { id: 'add', value: true },
    { id: 'pin', value: true },
    { id: 'show', value: 'Active' },
    'tasks',
  ])
  assert.ok(await page.getByRole('button', { name: 'Later' }).isDisabled())
  assert.equal(await page.locator('img').count(), 0)
  assert.equal(
    await page.getByText('<img src=x onerror=alert(1)>').evaluate((el) => getComputedStyle(el).color),
    'rgb(25, 79, 49)',
  )
  assert.equal(await page.getByRole('progressbar', { name: 'Coverage' }).getAttribute('value'), '32.5')
  assert.doesNotMatch(
    await page.getByRole('img', { name: 'History' }).locator('polyline').getAttribute('points'),
    /NaN|Infinity/,
  )
  assert.equal(await page.getByRole('img', { name: 'Trend' }).locator('rect').count(), 3)
  assert.ok(await page.locator('.component-view').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await draw(column(link, { ...button, css: 'position:fixed' }))
  await page.getByRole('alert').waitFor()
  assert.equal(await page.locator('#root button').count(), 0)
  assert.deepEqual(errors, [])
})
