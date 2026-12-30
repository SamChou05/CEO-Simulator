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

async function fixture(t, viewport = { width: 1152, height: 720 }) {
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
      viewport,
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

test('cancelling the CSV chooser keeps the retry open after a malformed file or a rejected save', async (t) => {
  const { page, create, preview, restart } = await fixture(t, { width: 840, height: 560 })
  const panel = page.getByRole('dialog', { name: 'Import a plan' })
  const focused = (target) => target.evaluate((el) => el === document.activeElement)
  async function tabTo(target) {
    for (let i = 0; i < 20; i++) {
      if (await focused(target)) return
      await page.keyboard.press('Tab')
    }
    assert.fail('Keyboard could not reach ' + target)
  }
  // Intercept the native file dialog in headless Chromium. Dismissal fires
  // a bubbling cancel on the file input, not an Escape on the import dialog.
  page.on('filechooser', () => {})
  async function choose(file) {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.keyboard.press('Enter')])
    if (file) return chooser.setFiles(file)
    await chooser.element().dispatchEvent('cancel', { bubbles: true, cancelable: false })
  }
  await tabTo(button(panel, 'Choose different files'))
  await choose({
    name: filename,
    mimeType: 'text/csv',
    buffer: Buffer.from('Name,Deliverable\nNina,"Broken'),
  })
  const error = panel.getByRole('alert')
  await error.filter({ hasText: /Close the quoted CSV field/ }).waitFor()
  await choose()
  assert.ok(await focused(button(panel, 'Choose plan files')))
  assert.match(await error.innerText(), /Close the quoted CSV field/)
  assert.ok(await create.isDisabled())
  await choose(csv(filename, '2028-03-15'))
  await preview.waitFor()
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = function (...args) {
      if (this.transaction.db.name === 'relay-linked' && this.name === 'projects') {
        IDBObjectStore.prototype.add = add
        throw new DOMException('Full', 'QuotaExceededError')
      }
      return add.apply(this, args)
    }
  })
  await tabTo(create)
  await page.keyboard.press('Enter')
  await error.filter({ hasText: /Your preview is still here/ }).waitFor()
  assert.ok(await focused(create))
  const rows = await preview.locator('li').allInnerTexts()
  await tabTo(button(panel, 'Choose different files'))
  await choose()
  assert.ok(await focused(button(panel, 'Choose different files')))
  assert.match(await error.innerText(), /Your preview is still here/)
  assert.deepEqual(await preview.locator('li').allInnerTexts(), rows)
  await choose(csv(filename, '2028-03-16'))
  await preview.getByText('2028-03-16', { exact: true }).waitFor()
  await tabTo(create)
  await page.keyboard.press('Enter')
  await button(page, 'Open Valider entrée').waitFor()
  const reopened = await restart()
  const projects = reopened.getByRole('combobox', { name: 'Open linked workspace' })
  await projects.waitFor()
  assert.deepEqual(await projects.locator('option:enabled').allInnerTexts(), ['Printemps'])
  await projects.selectOption({ label: 'Printemps' })
  await button(reopened, 'Open Valider entrée').waitFor()
  assert.deepEqual(await reopened.locator('.lk-item time').allInnerTexts(), [
    '2028-02-29',
    '2028-03-16',
    'No date',
  ])
})

test('fixing a date mid-review preserves both the partial mapping and the need to review changed headings', async (t) => {
  const { page, create, preview, restart } = await fixture(t, { width: 840, height: 560 })
  const panel = page.getByRole('dialog', { name: 'Import a plan' })
  const picker = panel.getByLabel('Choose plan files', { exact: true })
  const confirm = panel.getByRole('checkbox', { name: /I checked the matches.*Équipe/ })
  const batch = (date) => [
    {
      name: filename,
      mimeType: 'text/csv',
      buffer: Buffer.from('Name,Deliverable,Coordinator,Date\nVermilion,Check the proofs,Jo,' + date),
    },
    {
      name: 'Launch notes.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# Plan: Spring launch\nOwner: Marie\n\nInspect the venue.'),
    },
    { name: 'Delivery.txt', mimeType: 'text/plain', buffer: Buffer.from('Leave parcels at the east gate.') },
  ]
  await picker.setInputFiles(batch('15/03/2028'))
  await panel.getByRole('alert').filter({ hasText: 'YYYY-MM-DD' }).waitFor()
  await confirm.waitFor()
  const coordinator = panel.getByLabel('Map Coordinator')
  await coordinator.selectOption('owner')
  await page.keyboard.press('Escape')
  await button(panel, 'Keep editing').press('Enter')
  await picker.setInputFiles(batch('2028-03-15'))
  await preview.getByText('Vermilion', { exact: true }).waitFor()
  assert.equal(await coordinator.inputValue(), 'owner')
  assert.ok(await create.isDisabled(), 'Fixing a date must not approve Name as the new Title')
  assert.ok(!(await confirm.isChecked()))
  await panel.getByLabel('Map Name').selectOption('')
  await panel.getByLabel('Map Deliverable').selectOption('title')
  await preview.getByText('Check the proofs', { exact: true }).waitFor()
  assert.equal(await preview.locator('li').count(), 3)
  await confirm.press('Space')
  await create.press('Enter')
  await button(page, 'Open Check the proofs').waitFor()
  const reopened = await restart()
  await reopened.getByRole('combobox', { name: 'Open linked workspace' }).selectOption({ label: 'Printemps' })
  await button(reopened, 'Open Check the proofs').click()
  const record = reopened.getByRole('dialog', { name: 'Record details' })
  assert.equal(await record.getByLabel('Owner', { exact: true }).inputValue(), 'Jo')
  assert.equal(await record.getByLabel('Date', { exact: true }).inputValue(), '2028-03-15')
})
