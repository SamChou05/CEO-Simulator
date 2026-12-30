import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const createdAt = Date.UTC(2026, 11, 16, 12, 0)
const entries = [
  {
    id: 'north',
    title: 'Ship report',
    inputs: ['PrivateInputToken'],
    output: 'North team. ' + '🧭 '.repeat(80) + 'OUTCOME [Q4]\n on timing. ' + 'Notes '.repeat(70),
    createdAt,
  },
  {
    id: 'south',
    title: 'Ship report',
    inputs: ['Another private input'],
    output: 'South team scheduled the release.',
    createdAt: createdAt - 1000,
  },
  {
    id: 'budget',
    title: 'Budget check',
    inputs: [],
    output: 'We finished the first accessibility review at Juniper.',
    createdAt: createdAt - 2000,
  },
]

const root = fileURLToPath(new URL('..', import.meta.url))
const { outputFiles } = await build({
  absWorkingDir: root,
  bundle: true,
  write: false,
  format: 'iife',
  outdir: 'memory',
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
  stdin: {
    loader: 'tsx',
    resolveDir: root,
    contents: `
      import { flushSync } from 'react-dom'
      import { createRoot } from 'react-dom/client'
      import './src/style.css'
      import './src/routines/workbench.css'
      import EntryHistory from './src/routines/workbench/EntryHistory'
      const root = createRoot(document.getElementById('fixture'))
      const entries = ${JSON.stringify(entries)}
      window.actions = []
      const action = (kind, entry) => window.actions.push([kind, entry.id])
      window.renderHistory = (props = {}) => flushSync(() => root.render(
        <EntryHistory
          entries={entries}
          active={true}
          disabled={false}
          currentId="north"
          open={(entry) => action('open', entry)}
          remove={(entry) => action('remove', entry)}
          actions={(entry) => <>
            <button onClick={() => action('start', entry)}>Start next</button>
            <button onClick={() => action('copy', entry)}>Save a copy</button>
          </>}
          {...props}
        />
      ))
      window.renderHistory()
    `,
  },
})

async function setup(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium for routine history checks')
    return
  }
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1100, height: 760 }, offline: true })
  page.setDefaultTimeout(5000)
  await page.setContent(`
    <button id="outside">Outside search</button>
    <dialog><button autofocus>Dialog action</button></dialog>
    <div class="desk-stage">
      <div class="desk-builder" hidden><textarea aria-label="Designer input"></textarea></div>
      <main class="routine-workbench" id="fixture"></main>
    </div>`)
  await page.addStyleTag({ content: outputFiles.find((file) => file.path.endsWith('.css')).text })
  await page.addScriptTag({ content: outputFiles.find((file) => file.path.endsWith('.js')).text })
  const history = page.getByRole('region', { name: 'History', exact: true })
  return { page, history, search: history.getByRole('searchbox', { name: 'Search history', exact: true }) }
}

test('history search matches literal title and output text while keeping inputs private', async (t) => {
  const fixture = await setup(t)
  if (!fixture) return
  const { page, history, search } = fixture
  const rows = history.getByRole('listitem')
  await search.waitFor()
  assert.equal(await rows.count(), 3)
  assert.equal((await history.locator(':scope > h2').textContent()).trim(), 'History')
  assert.equal(await rows.first().locator('time').getAttribute('datetime'), new Date(createdAt).toISOString())
  assert.equal(
    await rows.first().getByRole('button', { name: 'Open Ship report' }).getAttribute('aria-current'),
    'true',
  )
  assert.equal(await history.locator('.routine-history-snippet').count(), 0)

  await search.fill('outcome [q4]   on timing')
  await history.getByRole('status').getByText('1 match', { exact: true }).waitFor()
  assert.equal(await rows.count(), 1)
  const excerpt = rows.first().locator('.routine-history-snippet')
  assert.equal(await excerpt.locator('mark').textContent(), 'OUTCOME [Q4] on timing')
  const snippet = await excerpt.textContent()
  assert.match(snippet, /^….*OUTCOME \[Q4\] on timing.*…$/u)
  assert.equal(snippet.isWellFormed(), true)
  assert.ok(snippet.length <= 136)
  const open = rows.first().getByRole('button', { name: 'Open Ship report' })
  assert.equal(await open.getAttribute('aria-describedby'), await excerpt.getAttribute('id'))
  assert.deepEqual(
    await rows
      .first()
      .locator(':scope > button')
      .allTextContents()
      .then((labels) => labels.slice(1)),
    ['Start next', 'Save a copy', ''],
  )
  await open.click()
  await rows.first().getByRole('button', { name: 'Start next', exact: true }).click()
  await rows.first().getByRole('button', { name: 'Save a copy', exact: true }).click()
  await rows.first().getByRole('button', { name: 'Remove Ship report' }).click()
  assert.deepEqual(await page.evaluate(() => window.actions), [
    ['open', 'north'],
    ['start', 'north'],
    ['copy', 'north'],
    ['remove', 'north'],
  ])

  await search.fill(' SHIP  REPORT ')
  await history.getByRole('status').getByText('2 matches', { exact: true }).waitFor()
  assert.match(await rows.nth(0).locator('.routine-history-snippet').textContent(), /^North team\./)
  assert.match(await rows.nth(1).locator('.routine-history-snippet').textContent(), /^South team/)

  await search.fill('Juniper')
  assert.equal(await rows.first().locator('.routine-history-snippet').textContent(), entries[2].output)
  assert.equal(await search.getAttribute('maxlength'), '256')

  await search.fill('PrivateInputToken')
  await history.getByRole('status').getByText('No saved entries match your search.').waitFor()
  assert.equal(await rows.count(), 0)
  await history.getByRole('button', { name: 'Clear search', exact: true }).click()
  assert.equal(await search.inputValue(), '')
  assert.equal(await search.evaluate((el) => document.activeElement === el), true)
  assert.equal(await rows.count(), 3)

  await search.fill('budget')
  await page.evaluate(() =>
    window.renderHistory({ disabled: true, notice: { text: 'Save failed.', error: true } }),
  )
  assert.equal(await search.inputValue(), 'budget')
  assert.equal(await history.getByRole('button', { name: 'Open Budget check' }).isDisabled(), true)
  await history.getByRole('alert').getByText('Save failed.').waitFor()
  await page.evaluate(() => window.renderHistory({ resetKey: 'new-entry' }))
  await page.waitForFunction(() => document.querySelector('input[type="search"]').value === '')
  assert.equal(await rows.count(), 3)
})

test('history keyboard search respects the active workspace, open dialogs and the designer', async (t) => {
  const fixture = await setup(t)
  if (!fixture) return
  const { page, history, search } = fixture
  const outside = page.getByRole('button', { name: 'Outside search' })
  const find = (metaKey = false) =>
    page.evaluate((metaKey) => {
      const event = new KeyboardEvent('keydown', {
        key: 'f',
        bubbles: true,
        cancelable: true,
        ctrlKey: !metaKey,
        metaKey,
      })
      document.activeElement.dispatchEvent(event)
      return event.defaultPrevented
    }, metaKey)
  const searchFocused = () => search.evaluate((el) => document.activeElement === el)
  await search.fill('ship')
  await outside.focus()
  assert.equal(await find(), true)
  assert.equal(await searchFocused(), true)
  assert.deepEqual(await search.evaluate((el) => [el.selectionStart, el.selectionEnd]), [0, 4])
  await page.keyboard.press('Escape')
  assert.equal(await search.inputValue(), '')
  assert.equal(await find(true), true)

  await page.evaluate(() => document.querySelector('dialog').showModal())
  assert.equal(await find(), false)
  assert.equal(
    await page.getByRole('button', { name: 'Dialog action' }).evaluate((el) => el === document.activeElement),
    true,
  )
  await page.evaluate(() => document.querySelector('dialog').close())
  await page.evaluate(() => {
    document.querySelector('.desk-builder').hidden = false
  })
  const designer = page.getByRole('textbox', { name: 'Designer input' })
  await designer.focus()
  assert.equal(await find(true), false)
  assert.equal(await designer.evaluate((el) => el === document.activeElement), true)
  await page.evaluate(() => {
    document.querySelector('.desk-builder').hidden = true
  })

  await outside.focus()
  await page.evaluate(() => {
    document.getElementById('fixture').inert = true
  })
  assert.equal(await find(), false)
  await page.evaluate(() => {
    document.getElementById('fixture').inert = false
  })
  await page.evaluate(() => window.renderHistory({ active: false }))
  assert.equal(await find(), false)
  assert.equal(await searchFocused(), false)

  await page.evaluate(() => window.renderHistory({ entries: [] }))
  await history.getByText('Saved entries will appear here.', { exact: true }).waitFor()
  assert.equal(await search.count(), 0)
  assert.equal(await find(), false)
})
