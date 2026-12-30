import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const title = 'Approve launch artwork'
const prefix =
  'Send the consolidated weekly delivery schedule and production sign-off package for the spring distribution campaign to Northbank Retail '
const quote = 'Awaiting design approval.'
const record = (row, title, owner) => ({
  id: randomUUID(),
  revision: 1,
  kind: 'task',
  title,
  owner,
  status: 'Pending',
  date: '',
  links: [],
  body: quote + ' Budget for line ' + row,
  source: { file: 'Northbank.csv', row, text: 'Private import row ' + row },
})
const east = record(2, title, 'Maya')
const west = record(3, title, 'Otis')
const eastLong = record(4, prefix + 'East', 'Maya')
const westLong = record(5, prefix + 'West', 'Otis')
const other = record(6, 'Notify the printers', 'Sam')
const items = [east, west, eastLong, westLong, other]
const project = { id: randomUUID(), name: 'Retail launch', revision: 1, items, views: [] }

test('one plan keeps ambiguous sources distinct through keyboard selection, citations and reversed approvals', async (t) => {
  const { outputFiles } = await build({
    bundle: true,
    write: false,
    outdir: 'memory',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import { createRoot } from 'react-dom/client'
        import Conversation from './src/linked/Conversation'
        import { recordLabels } from './src/linked/recordLabels'
        const project = window.project
        window.labels = (items) => Object.fromEntries(recordLabels(items))
        createRoot(document.getElementById('root')).render(
          <Conversation project={project} dirtyIds={[]} latest={async () => project}
            reveal={id => window.opened = id}
            approve={async (_, changes) => window.applied = changes.map(change => change.id)} />
        )
      `,
    },
  })
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 840, height: 560 } })
  page.setDefaultTimeout(6000)
  const requests = []
  const origin = 'https://relay.invalid/'
  await page.route('**/*', async (route) => {
    const url = route.request().url()
    if (url === origin)
      return route.fulfill({
        contentType: 'text/html',
        body: '<!DOCTYPE html><body style="font-family:Arial"><div id="root" style="width:320px"></div>',
      })
    if (url !== origin + 'api/desks/linked-assist') return route.abort()
    requests.push(route.request().postDataJSON())
    await route.fulfill({
      json: {
        result: {
          answer: 'Both approvals are pending.',
          citations: [east, west].map(({ id, revision }) => ({ id, revision, quote })),
          changes: [west, east].map(({ id, revision }) => ({
            id,
            revision,
            patch: { status: 'In review' },
            reason: 'Move artwork into review.',
          })),
        },
      },
    })
  })
  await page.goto(origin)
  await page.evaluate((value) => (window.project = value), project)
  const bundle = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.addStyleTag({ content: bundle('.css') })
  await page.addScriptTag({ content: bundle('.js') })

  const prompt = page.getByRole('textbox', { name: 'Ask about this workspace' })
  await prompt.fill('Check the approvals.')
  const scope = page.locator('.linked-request-scope')
  const labels = await page.evaluate((rows) => window.labels(rows), items)
  assert.equal(labels[other.id], undefined)
  assert.deepEqual(await page.evaluate((rows) => window.labels(rows), [...items].reverse()), labels)
  for (const item of [east, west, eastLong, westLong]) {
    const name = labels[item.id]
    assert.ok(name.includes(item.title) && name.includes(item.owner))
    assert.ok(name.includes('Northbank.csv') && name.includes('Line ' + item.source.row))
    const box = scope.getByRole('checkbox', { name: 'Include ' + name, exact: true })
    await page.keyboard.press('Tab')
    assert.ok(await box.evaluate((el) => el === document.activeElement))
    assert.ok(
      await box.evaluate((el) =>
        el.closest('label').innerText.includes(el.getAttribute('aria-label').slice(8)),
      ),
    )
    if (item === east || item === west || item === westLong) await page.keyboard.press('Space')
    if (item === eastLong || item === westLong) {
      assert.ok(
        await box.evaluate((el) => {
          const rect = el.closest('label').getBoundingClientRect()
          const list = el.closest('ul').getBoundingClientRect()
          return rect.top >= list.top - 1 && rect.bottom <= list.bottom + 1
        }),
      )
    }
  }
  await page.keyboard.press('Space')
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Space')
  const preview = JSON.parse(await page.locator('.linked-preview pre').textContent())
  assert.deepEqual(
    preview.items,
    [east, west, eastLong].map(({ source, ...item }) => item),
  )
  await page.getByRole('button', { name: 'Ask Relay' }).click()
  await page.getByRole('region', { name: 'Relay response' }).waitFor()
  assert.deepEqual(requests, [preview])

  for (const item of [east, west]) {
    const cite = page.locator('.linked-citations button').filter({ hasText: labels[item.id] })
    await cite.press('Enter')
    assert.equal(await page.evaluate(() => window.opened), item.id)
  }
  const change = page.getByRole('checkbox', { name: 'Apply changes to ' + labels[east.id], exact: true })
  await change.press('Space')
  await page.getByRole('button', { name: 'Apply selected' }).click()
  assert.deepEqual(await page.evaluate(() => window.applied), [east.id])

  const missing = [
    ...[east, west].map((item) => ({ ...item, source: undefined, owner: '' })),
    ...[eastLong, westLong].map((item) => ({ ...item, source: undefined, owner: 'Maya' })),
  ]
  const refs = await page.evaluate((items) => window.labels(items), missing)
  for (const item of missing) assert.ok(refs[item.id].endsWith(item.title))
  assert.notEqual(refs[east.id], refs[west.id])
  assert.notEqual(refs[eastLong.id].slice(0, 32), refs[westLong.id].slice(0, 32))
  assert.deepEqual(await page.evaluate((items) => window.labels(items), missing.reverse()), refs)
  const literal = { ...other, title: refs[eastLong.id] }
  const rows = [...missing, literal]
  const final = await page.evaluate((items) => window.labels(items), rows)
  assert.equal(new Set(rows.map((item) => final[item.id] ?? item.title)).size, rows.length)
})
