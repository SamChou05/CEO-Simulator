import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const root = fileURLToPath(new URL('..', import.meta.url))
const { outputFiles } = await build({
  absWorkingDir: root,
  stdin: {
    contents: `
      import { useState } from 'react'
      import { createRoot } from 'react-dom/client'
      import ImportPlan from './src/linked/ImportPlan'
      globalThis.creates = []
      function Harness() {
        const [open, setOpen] = useState(false)
        return <>
          <button onClick={() => setOpen(true)}>Open import</button>
          {open && <ImportPlan close={() => setOpen(false)} create={async (name, items) => {
            globalThis.creates.push({ name, items })
            await new Promise((resolve, reject) => {
              globalThis.finishCreate = () => resolve()
              globalThis.failCreate = () => reject(new Error('The workspace could not be saved.'))
            })
            setOpen(false)
          }} />}
        </>
      }
      createRoot(document.getElementById('root')).render(<Harness />)
    `,
    loader: 'tsx',
    resolveDir: root,
  },
  bundle: true,
  jsx: 'automatic',
  write: false,
  outdir: 'memory',
})

async function launch(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium for linked import browser checks')
    return
  }
  t.after(() => browser.close())
  const context = await browser.newContext({ offline: true })
  const origin = 'https://relay.invalid/'
  await context.route(origin, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' }),
  )
  const page = await context.newPage()
  page.setDefaultTimeout(7000)
  await page.goto(origin)
  await page.addStyleTag({ content: outputFiles.find(({ path }) => path.endsWith('.css')).text })
  await page.addScriptTag({ content: outputFiles.find(({ path }) => path.endsWith('.js')).text })
  await page.getByRole('button', { name: 'Open import', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Import a plan', exact: true })
  const picker = dialog.getByLabel('Choose plan files', { exact: true })
  const name = dialog.getByRole('textbox', { name: 'Workspace name', exact: true })
  const create = dialog.getByRole('button', { name: 'Create workspace', exact: true })
  const preview = dialog.getByRole('region', { name: 'Import preview', exact: true })
  return { page, dialog, picker, name, create, preview }
}

const file = (name, content) => ({
  name,
  mimeType: name.endsWith('.csv') ? 'text/csv' : 'text/plain',
  buffer: Buffer.from(content),
})

test('reviews and creates one workspace from multiple local plan files', async (t) => {
  const fixture = await launch(t)
  if (!fixture) return
  const { page, dialog, picker, name, create, preview } = fixture
  const requests = []
  page.on('request', (request) => requests.push(request.url()))
  const row = 'p,Launch notes,"Exact body\r\n<img src=unexpected>",2028-02-29,Ada,Ready,'
  assert.equal(await create.isDisabled(), true)
  await picker.setInputFiles([
    file(
      'Plan.csv',
      ['id,Title,Body,Date,Owner,Status,Dependencies', row, 't,Publish checklist,,,,,p'].join('\r\n'),
    ),
    file('Summary.md', '# Release plan\n\nKeep stakeholders informed.\n'),
  ])
  await preview.waitFor()
  const csv = preview.getByRole('region', { name: 'Plan.csv', exact: true })
  const mapping = dialog.getByRole('region', { name: 'Column mapping', exact: true })
  assert.equal(await mapping.getByRole('combobox', { name: 'Map id', exact: true }).inputValue(), 'id')
  assert.equal(
    await mapping.getByRole('combobox', { name: 'Map Dependencies', exact: true }).inputValue(),
    'dependencies',
  )
  await csv.getByText('Details and source · line 2', { exact: true }).click()
  assert.equal(await csv.getByLabel('Original source', { exact: true }).first().textContent(), row)
  assert.equal(await csv.getByText('2028-02-29', { exact: true }).count(), 1)
  assert.equal(await csv.getByText('Ada', { exact: true }).count(), 1)
  assert.equal(await csv.getByText('Ready', { exact: true }).count(), 1)
  assert.equal(await csv.getByText('Launch notes', { exact: true }).count(), 2)
  assert.equal(await preview.getByText('Release plan', { exact: true }).count(), 1)
  assert.equal(await dialog.locator('img').count(), 0)
  assert.ok(await name.inputValue())
  await name.fill('Reviewed launch')
  assert.deepEqual(await page.evaluate(() => globalThis.creates), [])
  await dialog.locator('form').evaluate((form) => {
    form.requestSubmit()
    form.requestSubmit()
  })
  await dialog.getByRole('button', { name: 'Creating workspace…', exact: true }).waitFor()
  await page.keyboard.press('Escape')
  assert.equal(await dialog.isVisible(), true)

  const attempts = await page.evaluate(() => globalThis.creates)
  assert.equal(attempts.length, 1)
  assert.equal(attempts[0].name, 'Reviewed launch')
  const [plan, task, notes] = attempts[0].items
  assert.deepEqual(task.links, [plan.id])
  assert.deepEqual(plan.source, { file: 'Plan.csv', row: 2, text: row })
  assert.equal(notes.title, 'Release plan')
  await page.evaluate(() => globalThis.finishCreate())
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(requests, [])
})

test('clears a rejected batch, accepts a replacement drop, and keeps that preview after a save failure', async (t) => {
  const fixture = await launch(t)
  if (!fixture) return
  const { page, dialog, picker, name, create, preview } = fixture
  await picker.setInputFiles([file('Plan.csv', 'title\nDraft 1')])
  await preview
    .getByRole('strong')
    .filter({ hasText: /^Draft 1$/ })
    .waitFor()
  await name.fill('My workspace')
  await picker.setInputFiles([
    file('Valid.csv', 'title\nDraft 2'),
    file('Broken.csv', 'title,body\nBroken,"Missing quote'),
  ])
  await dialog.getByRole('alert').waitFor()
  assert.match(await dialog.getByRole('alert').textContent(), /Broken\.csv/)
  assert.equal(await preview.count(), 0)
  assert.equal(await create.isDisabled(), true)
  assert.deepEqual(await page.evaluate(() => globalThis.creates), [])

  const transfer = await page.evaluateHandle(() => {
    const files = new DataTransfer()
    files.items.add(new File(['Document the release.\n'], 'Notes.txt', { type: 'text/plain' }))
    return files
  })
  await dialog.dispatchEvent('drop', { dataTransfer: transfer })
  await transfer.dispose()
  await preview.getByRole('region', { name: 'Notes.txt', exact: true }).waitFor()
  assert.equal(await name.inputValue(), 'My workspace')
  await create.click()
  await page.evaluate(() => globalThis.failCreate())
  await dialog.getByRole('alert').filter({ hasText: 'The workspace could not be saved.' }).waitFor()
  assert.equal(await create.isEnabled(), true)
  assert.equal(await preview.getByRole('region', { name: 'Notes.txt', exact: true }).isVisible(), true)
  assert.equal(await name.inputValue(), 'My workspace')

  await page.keyboard.press('Escape')
  await dialog.getByRole('button', { name: 'Discard import' }).click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(
    await page
      .getByRole('button', { name: 'Open import', exact: true })
      .evaluate((button) => document.activeElement === button),
    true,
  )
})

test('a failed file read keeps corrected mappings and guards unsaved import edits until discard', async (t) => {
  const fixture = await launch(t)
  if (!fixture) return
  const { page, dialog, picker, preview, create } = fixture
  const quitAllowed = () =>
    page.evaluate(() => window.dispatchEvent(new Event('relay:can-quit', { cancelable: true })))
  const csv = (row) => file('Signs.csv', 'Name,Sign,Due date\n' + row)
  await picker.setInputFiles(csv('Max,Survey,2027-05-18'))
  await preview.waitFor()
  assert.equal(await quitAllowed(), true)
  await dialog.getByLabel('Map Name').selectOption('owner')
  const column = dialog.getByLabel('Map Sign')
  await column.selectOption('title')
  assert.equal(await quitAllowed(), false)
  await picker.setInputFiles(csv('"Missing close quote'))
  await dialog.getByRole('alert').filter({ hasText: /quote/i }).waitFor()
  assert.equal(await quitAllowed(), false)
  await picker.setInputFiles(csv('Pia,Permit,2027-05-20'))
  await preview.getByText('Permit', { exact: true }).waitFor()
  assert.equal(await column.inputValue(), 'title')
  assert.equal(await dialog.getByLabel('Map Name').inputValue(), 'owner')
  assert.equal(await create.isEnabled(), true)
  await column.focus()
  await page.keyboard.press('Escape')
  const keep = dialog.getByRole('button', { name: 'Keep editing' })
  assert.ok(await keep.evaluate((el) => document.activeElement === el))
  await page.keyboard.press('Escape')
  assert.ok(await column.evaluate((el) => document.activeElement === el))
  assert.equal(await column.inputValue(), 'title')
  await page.keyboard.press('Escape')
  await dialog.getByRole('button', { name: 'Discard import' }).click()
  assert.equal(await quitAllowed(), true)
  assert.deepEqual(await page.evaluate(() => globalThis.creates), [])
})

test('corrects missing and conflicting CSV mappings before creating the workspace', async (t) => {
  const fixture = await launch(t)
  if (!fixture) return
  const { page, dialog, picker, create, preview } = fixture
  await picker.setInputFiles(
    file('Rollout.csv', 'Project wording,Owner,Availability\r\nShip the release,Ada,Next week'),
  )
  const mapping = dialog.getByRole('region', { name: 'Column mapping', exact: true })
  const wording = mapping.getByRole('combobox', { name: 'Map Project wording', exact: true })
  const owner = mapping.getByRole('combobox', { name: 'Map Owner', exact: true })
  const availability = mapping.getByRole('combobox', { name: 'Map Availability', exact: true })
  await wording.waitFor()
  assert.equal(await wording.inputValue(), '')
  await dialog.getByRole('alert').waitFor()
  assert.match(await dialog.getByRole('alert').textContent(), /title/i)
  assert.equal(await preview.count(), 0)
  assert.equal(await create.isDisabled(), true)

  await wording.selectOption('title')
  await preview.getByText('Ship the release', { exact: true }).waitFor()
  assert.equal(await create.isEnabled(), true)
  await owner.selectOption('title')
  await dialog.getByRole('alert').waitFor()
  assert.equal(await create.isDisabled(), true)
  assert.equal(await preview.count(), 0)

  await owner.selectOption('owner')
  await availability.selectOption('date')
  await dialog.getByRole('alert').waitFor()
  assert.match(await dialog.getByRole('alert').textContent(), /date/i)
  assert.equal(await create.isDisabled(), true)
  await availability.selectOption('status')
  await preview.getByText('Next week', { exact: true }).waitFor()
  await create.click()
  const [attempt] = await page.evaluate(() => globalThis.creates)
  assert.equal(attempt.items[0].title, 'Ship the release')
  assert.equal(attempt.items[0].owner, 'Ada')
  assert.equal(attempt.items[0].status, 'Next week')
  assert.equal(attempt.items[0].source.text, 'Ship the release,Ada,Next week')
  await page.evaluate(() => globalThis.finishCreate())
  await dialog.waitFor({ state: 'hidden' })
})

test('pages wide CSV mappings and retains edits across column pages', async (t) => {
  const fixture = await launch(t)
  if (!fixture) return
  const { dialog, picker, create, preview } = fixture
  const headers = Array.from({ length: 42 }, (_, index) => `Field ${index + 1}`).join(',')
  const row = ['Description from the first column', ...Array(40).fill(''), 'Release checklist'].join(',')
  await picker.setInputFiles(file('Wide.csv', `${headers}\r\n${row}`))
  const group = dialog.getByRole('group', { name: 'Wide.csv', exact: true })
  const column = (position) => group.getByRole('combobox', { name: `Map Field ${position}`, exact: true })
  const previous = group.getByRole('button', { name: 'Previous columns in Wide.csv', exact: true })
  const next = group.getByRole('button', { name: 'Next columns in Wide.csv', exact: true })
  await group.getByRole('status').filter({ hasText: 'Columns 1–40 of 42' }).waitFor()
  assert.equal(await group.getByRole('combobox').count(), 40)
  assert.equal(await previous.isDisabled(), true)
  await column(1).selectOption('body')
  await next.click()
  await group.getByRole('status').filter({ hasText: 'Columns 41–42 of 42' }).waitFor()
  assert.equal(await next.isDisabled(), true)
  await column(42).selectOption('title')
  await preview.getByText('Release checklist', { exact: true }).waitFor()
  assert.equal(await create.isEnabled(), true)
  await previous.click()
  assert.equal(await column(1).inputValue(), 'body')
  assert.equal(await create.isEnabled(), true)
})

test('reviews a built-in sample locally before replacing it or creating a workspace', async (t) => {
  const fixture = await launch(t)
  if (!fixture) return
  const { page, dialog, picker, create, preview } = fixture
  const requests = []
  page.on('request', (request) => requests.push(request.url()))
  const sample = dialog.getByRole('button', { name: 'Try a sample plan', exact: true })
  const csv = preview.getByRole('region', { name: 'Lantern Desk launch (sample).csv', exact: true })
  const meeting = preview.getByRole('region', { name: 'Lantern Desk meeting (sample).md', exact: true })
  const loadSample = async () => {
    await sample.click()
    await csv.waitFor()
    await meeting.waitFor()
    assert.equal(await sample.isVisible(), false)
    assert.deepEqual(await page.evaluate(() => globalThis.creates), [])
    assert.deepEqual(requests, [])
  }

  assert.equal(await create.isDisabled(), true)
  await loadSample()
  await picker.setInputFiles(file('Replacement.csv', 'title\nA plan of my own'))
  await preview.getByRole('region', { name: 'Replacement.csv', exact: true }).waitFor()
  assert.equal(await csv.count(), 0)
  assert.equal(await meeting.count(), 0)
  assert.deepEqual(await page.evaluate(() => globalThis.creates), [])

  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: 'Open import', exact: true }).click()
  await loadSample()
  await create.click()
  const attempts = await page.evaluate(() => globalThis.creates)
  assert.equal(attempts.length, 1)
  assert.equal(attempts[0].items.length, 3)
  const { plan, task, update } = Object.fromEntries(attempts[0].items.map((item) => [item.kind, item]))
  assert.equal(plan.title, 'Launch Lantern Desk')
  assert.equal(task.title, 'Prepare the announcement')
  assert.equal(update.title, 'Lantern Desk client update')
  assert.equal(update.status, 'Draft')
  assert.equal(update.date, plan.date)
  assert.match(update.body, /^We plan to launch Lantern Desk on March 18\./)
  assert.equal(plan.date, '2027-03-18')
  assert.equal(task.date, '2027-03-11')
  assert.equal(Date.parse(plan.date) - Date.parse(task.date), 7 * 24 * 60 * 60 * 1000)
  assert.deepEqual(plan.links, [task.id])
  assert.deepEqual(new Set(update.links), new Set([plan.id, task.id]))
  assert.equal(plan.source.file, 'Lantern Desk launch (sample).csv')
  assert.equal(update.source.file, 'Lantern Desk meeting (sample).md')
  await page.evaluate(() => globalThis.finishCreate())
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(requests, [])
})

async function inView(locator) {
  assert.ok(
    await locator.evaluate((element) => {
      const { top, bottom, left, right } = element.getBoundingClientRect()
      const x = (left + right) / 2
      return [top + 1, bottom - 1].every((y) => element.contains(document.elementFromPoint(x, y)))
    }),
    'The message or action must be visible without scrolling',
  )
}

test('wide launch import keeps date and save errors visible and retries the exact reviewed rows', async (t) => {
  const fixture = await launch(t)
  if (!fixture) return
  const { page, dialog, picker, name, create, preview } = fixture
  await page.setViewportSize({ width: 1024, height: 620 })
  const header =
    'Ticket,Summary,Region,Department,Tags,Client,Milestone,Contact,Assignee,Due date,State,Priority,Estimate,Version,Comments,URL'
  const rows = Array.from(
    { length: 40 },
    (_, i) =>
      'L-' +
      i +
      ',Task ' +
      i +
      ',West,Art,Launch,Company A,Rollout,Les,Sam,04/18/2027,Open,Medium,2,V2,Review pending,https://example.invalid',
  )
  await picker.setInputFiles([
    file('Launch.csv', [header, ...rows].join('\r\n')),
    file('Update.md', '# Update: Spring launch\n\nAsk the client to check the proofs.'),
  ])
  const issue = dialog.getByRole('alert')
  await issue.filter({ hasText: 'YYYY-MM-DD' }).waitFor()
  await inView(issue)
  await inView(create)
  assert.equal(await create.isEnabled(), false)
  await name.fill('April review')
  const date = dialog.getByLabel('Map Due date')
  await date.selectOption('')
  assert.equal(await date.locator('option:checked').innerText(), 'Source only')
  await dialog.getByText(/full CSV row on this device/).waitFor()
  await dialog.getByLabel('Map Comments').selectOption('body')
  await preview.locator('summary').last().click()
  await create.click()
  await page.evaluate(() => globalThis.failCreate())
  await issue.filter({ hasText: 'The workspace could not be saved.' }).waitFor()
  await inView(issue)
  await inView(create)
  assert.equal(await create.evaluate((button) => button === document.activeElement), true)
  assert.equal(await preview.locator('li').count(), 41)
  assert.equal(await name.inputValue(), 'April review')
  assert.equal(await date.inputValue(), '')
  assert.equal(await dialog.getByLabel('Map Comments').inputValue(), 'body')
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => globalThis.creates.length === 2)
  const [first, retry] = await page.evaluate(() => globalThis.creates)
  assert.deepEqual(retry, first)
  assert.equal(retry.items[0].source.text, rows[0])
  assert.equal(retry.items[0].body, 'Review pending')
  assert.equal(retry.items[0].date, '')
  await page.evaluate(() => globalThis.finishCreate())
  await dialog.waitFor({ state: 'hidden' })
})

test('a Markdown web link reports its actual line with a correction while preserving ID checks', async (t) => {
  const fixture = await launch(t)
  if (!fixture) return
  const { dialog, picker, create, preview } = fixture
  const batch = (meta) => [
    file('Launch.csv', 'id,title\nl,Rollout'),
    file('Notes.md', '# Update: Proof review\nOwner: Sam\n' + meta),
  ]
  await picker.setInputFiles(batch('Links: https://example.invalid'))
  await dialog
    .getByRole('alert')
    .filter({ hasText: /Notes.md \(line 3\).*Website/ })
    .waitFor()
  assert.equal(await create.isDisabled(), true)
  await picker.setInputFiles(batch('Links: missing'))
  await dialog
    .getByRole('alert')
    .filter({ hasText: /line 3.*record ID/ })
    .waitFor()
  assert.equal(await create.isDisabled(), true)
  await picker.setInputFiles(batch('Links: l\nWebsite: https://example.invalid'))
  await preview.getByText('Proof review', { exact: true }).waitFor()
  assert.equal(await create.isEnabled(), true)
})

test('a repeated heading requires review on retry and never reuses an old row', async (t) => {
  const fixture = await launch(t)
  if (!fixture) return
  const { dialog, picker, create, preview } = fixture
  const csv = (row) => file('Activity.csv', 'Title,Team,Team\n' + row)
  await picker.setInputFiles(csv('Proofread,Editing,Celia'))
  const owner = dialog.getByLabel('Map Team · column 3')
  await owner.selectOption('owner')
  await picker.setInputFiles(csv('Publish,Delivery,Iris'))
  await preview.getByText('Publish', { exact: true }).waitFor()
  assert.equal(await owner.inputValue(), 'owner')
  assert.equal(await create.isDisabled(), true)
  assert.doesNotMatch(await preview.innerText(), /Proofread|Celia/)
  const review = dialog.getByRole('checkbox', { name: /I checked.*Activity/ })
  await review.check()
  assert.equal(await create.isEnabled(), true)
  await dialog.getByLabel('Map Team · column 2').selectOption('owner')
  assert.ok(!(await review.isChecked()), 'Approval must not transfer to a different Owner column')
  assert.ok(await review.isDisabled())
  await owner.selectOption('')
  await preview.getByText('Delivery', { exact: true }).waitFor()
  assert.ok(await create.isDisabled())
  await review.check()
  assert.ok(await create.isEnabled())
})
