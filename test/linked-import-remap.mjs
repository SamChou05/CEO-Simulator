// Production UI, local CSVs, and a new browser profile for each import.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const filename = 'Équipe.csv'
const headers = ['Name', 'Deliverable', 'Date', 'Deadline', 'Notes']
const reviewed = ['owner', 'title', '', 'date', 'body']
const button = (root, name) => root.getByRole('button', { name, exact: true })

function csv(name, deadline, columns = headers) {
  const rows = [
    ['"Nuñez, José"', '"Hôtel, phase 2"', '2028-01-02', '2028-02-29', '"Ligne 1, ""signé""\r\nLigne 2"'],
    ['李美', 'Valider entrée', '2028-01-03', deadline, 'Notes de mai'],
    ['Chloë', 'Fixer la date', '2028-01-04', '', ''],
  ]
  const lines = rows.map((row) => columns.map((key) => row[headers.indexOf(key)]).join(','))
  return { name, mimeType: 'text/csv', buffer: Buffer.from([columns.join(','), ...lines].join('\r\n')) }
}

async function fixture(t) {
  const relay = relayServer('linked-remap', { built: true })
  let context
  const errors = []
  t.after(async () => {
    await relay.cleanup(context)
    assert.deepEqual(errors, [])
  })
  const url = await relay.start()
  async function launch() {
    context = await chromium.launchPersistentContext(join(relay.home, 'profile'), {
      viewport: { width: 1152, height: 720 },
      env: relay.env,
    })
    context.setDefaultTimeout(6000)
    context.on('weberror', (event) => errors.push(event.error().message))
    await context.route('**/*', (route) => {
      const target = new URL(route.request().url())
      return target.origin === url && !target.pathname.includes('assist') ? route.continue() : route.abort()
    })
    const page = context.pages()[0]
    await page.goto(url + '/#start')
    await button(page, 'Import a plan').waitFor()
    return page
  }
  async function restart() {
    await context.close()
    await relay.stop()
    assert.equal(await relay.start(), url)
    return launch()
  }
  const page = await launch()
  await button(page, 'Import a plan').click()
  const panel = page.getByRole('dialog', { name: 'Import a plan' })
  const picker = panel.getByLabel('Choose plan files', { exact: true })
  const preview = panel.getByRole('region', { name: 'Import preview' })
  const create = button(panel, 'Create workspace')
  const mapping = (name) => panel.getByRole('combobox', { name: 'Map ' + name, exact: true })
  const matches = () => Promise.all(headers.map((key) => mapping(key).inputValue()))

  // The defaults form a valid but unrelated plan. The date problem is
  // discovered only after the user has matched the actual task columns.
  await picker.setInputFiles(csv(filename, '15/03/2028'))
  await preview.waitFor()
  await panel.getByRole('textbox', { name: 'Workspace name' }).fill('Printemps')
  for (const [index, header] of headers.entries()) await mapping(header).selectOption(reviewed[index])
  await panel
    .getByRole('alert')
    .filter({ hasText: /Équipe\.csv .*line 4.*YYYY-MM-DD/ })
    .waitFor()
  assert.ok(await create.isDisabled())
  assert.deepEqual(await matches(), reviewed)

  async function retry(file) {
    await picker.setInputFiles(file)
    await preview.waitFor()
    return matches()
  }
  return { page, preview, create, restart, retry }
}

test('a corrected CSV keeps reviewed mappings and saves the corrected records through restart', async (t) => {
  const { page, preview, create, restart, retry } = await fixture(t)
  assert.deepEqual(await retry(csv(filename, '2028-03-15')), reviewed)
  assert.ok(await create.isEnabled())
  await page.getByText('Kept your column matches for Équipe.csv.').waitFor()
  const expected = [
    ['Hôtel, phase 2', 'Nuñez, José', '2028-02-29'],
    ['Valider entrée', '李美', '2028-03-15'],
    ['Fixer la date', 'Chloë', ''],
  ]
  assert.deepEqual(
    await preview.getByRole('strong').allTextContents(),
    expected.map(([title]) => title),
  )
  await create.click()
  await button(page, 'Open Hôtel, phase 2').waitFor()
  const reopened = await restart()
  await reopened.getByRole('combobox', { name: 'Open linked workspace' }).selectOption({ label: 'Printemps' })
  const record = reopened.getByRole('dialog', { name: 'Record details' })
  const value = (label) => record.getByLabel(label, { exact: true }).inputValue()
  for (const [title, owner, date] of expected) {
    await button(reopened, 'Open ' + title).click()
    assert.equal(await value('Title'), title)
    assert.equal(await value('Owner'), owner)
    assert.equal(await value('Date'), date)
    if (owner === 'Nuñez, José')
      assert.equal(
        await record.getByRole('textbox', { name: 'Notes', exact: true }).inputValue(),
        'Ligne 1, "signé"\nLigne 2',
      )
    await button(record, 'Close record').click()
  }
})

test('reordered headers in the same file do not inherit old column positions', async (t) => {
  const { page, create, retry } = await fixture(t)
  const order = ['Deliverable', 'Name', 'Date', 'Deadline', 'Notes']
  // Read by header, not DOM order. The changed file starts with fresh defaults.
  const fields = await retry(csv(filename, '2028-03-15', order))
  assert.deepEqual(fields, ['title', '', 'date', '', 'body'])
  assert.ok(await create.isDisabled())
  await page.getByRole('checkbox', { name: /I checked the matches.*Équipe/ }).check()
  assert.ok(await create.isEnabled())
})

test('a different filename with identical headers starts with fresh matches', async (t) => {
  const { retry, create } = await fixture(t)
  assert.deepEqual(await retry(csv('École.csv', '2028-03-15')), ['title', '', 'date', '', 'body'])
  assert.ok(await create.isEnabled())
})
