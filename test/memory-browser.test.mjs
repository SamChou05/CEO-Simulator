import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { memoryStore } from '../server/memory-store.mjs'
import { memoryService } from '../server/memory.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const { outputFiles } = await build({
  absWorkingDir: root,
  stdin: {
    contents: `
      import { useState } from 'react'
      import { createRoot } from 'react-dom/client'
      import './src/style.css'
      import './src/workspace.css'
      import './src/themes.css'
      import Memory from './src/memory/Memory'
      import PaneReview from './src/panes/PaneReview'
      import { freshLayout } from './src/panes/layout'
      const project = freshLayout('today').projects[0]
      function Harness() {
        const [space, select] = useState('today')
        const [review, show] = useState()
        window.chooseSpace = select
        window.openPanes = (space, initialPrompt) => show({ space, initialPrompt })
        if (review) return <PaneReview {...review} project={project} contents={{}}
          checkSources={async (_, matches) => matches(project, {})}
          close={() => show(undefined)} />
        return space ? <Memory space={space} close={() => select('')} /> : null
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

const origin = 'https://relay.invalid'
const button = (root, name) => root.getByRole('button', { name, exact: true })
const checkbox = (root, name) => root.getByRole('checkbox', { name, exact: true })
const field = (root, name) => root.getByRole('textbox', { name, exact: true })
const event = (kind, text) => ({
  kind,
  text,
  sources: [{ space: 'today', kind: 'report', id: 'private-source-' + kind, revision: 3 }],
})
const enable = (store, space) =>
  store.act(space, { action: 'settings', expected: 0, contribute: true, read: true })

// Exercise the real SQLite policy behind an intercepted local HTTP boundary.
async function fixture(t, seed) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium for the memory dialog checks')
    return
  }
  const db = new DatabaseSync(':memory:')
  const store = memoryStore(db)
  const service = memoryService(db)
  const failures = []
  t.after(async () => {
    await browser.close()
    db.close()
    assert.deepEqual(failures, [])
  })
  if (seed) {
    enable(store, 'today')
    for (const item of seed) store.record('today', item)
  }
  const context = await browser.newContext({ offline: true, viewport: { width: 1050, height: 730 } })
  const requests = []
  const questions = []
  await context.route('**/*', async (route) => {
    const request = route.request()
    if (request.url() === origin + '/') {
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    }
    if (request.url() === origin + '/api/desks/pane-assist' && request.method() === 'POST') {
      questions.push(request.postDataJSON())
      return route.fulfill({
        json: { result: { answer: 'Reviewed.', citations: [], commands: [], edits: [] } },
      })
    }
    if (request.url() !== origin + '/api/desks/memory' || request.method() !== 'POST') {
      failures.push('Unexpected request ' + request.url())
      return route.abort()
    }
    const body = request.postDataJSON()
    requests.push(body)
    try {
      const result = service.request(body)
      await route.fulfill({ json: { result } })
    } catch (error) {
      if (!error.status) failures.push(error.message)
      await route.fulfill({ status: error.status ?? 500, json: { error: error.message } })
    }
  })
  async function open() {
    const page = await context.newPage()
    page.setDefaultTimeout(6000)
    page.on('pageerror', (error) => failures.push(error.message))
    await page.goto(origin)
    await page.addStyleTag({ content: outputFiles.find((file) => file.path.endsWith('.css')).text })
    await page.addScriptTag({ content: outputFiles.find((file) => file.path.endsWith('.js')).text })
    const dialog = page.getByRole('dialog', { name: 'Memory', exact: true })
    await checkbox(dialog, 'Learn from this workspace').waitFor()
    return { page, dialog }
  }
  return { store, requests, questions, open, ...(await open()) }
}

test('learning and recall are independent, opt-in and bound to the selected workspace', async (t) => {
  const ui = await fixture(t)
  if (!ui) return
  const { page, dialog, requests, store } = ui
  assert.deepEqual(requests, [{ space: 'today', action: 'inspect' }])
  const learn = checkbox(dialog, 'Learn from this workspace')
  const read = checkbox(dialog, 'Use memory here')
  assert.equal(await learn.isChecked(), false)
  assert.equal(await read.isChecked(), false)
  await read.click()
  await dialog.locator('input[aria-label="Use memory here"]:checked').waitFor()
  assert.deepEqual(requests.at(-1), {
    space: 'today',
    action: 'settings',
    expected: 0,
    read: true,
    contribute: false,
  })
  await learn.click()
  await dialog.locator('input[aria-label="Learn from this workspace"]:checked').waitFor()
  await read.click()
  await dialog.locator('input[aria-label="Use memory here"]:not(:checked)').waitFor()
  assert.deepEqual(store.inspect('today'), { revision: 3, items: [], contribute: true, read: false })
  store.record('today', event('fact', 'Private release date'))
  await button(dialog, 'Refresh memory').click()
  await dialog.getByText('Private release date').waitFor()
  await page.evaluate(() => window.chooseSpace('coding'))
  await dialog.getByText(/Coding · Stored/).waitFor()
  await learn.waitFor()
  assert.equal(await learn.isChecked(), false)
  assert.equal(await read.isChecked(), false)
  assert.doesNotMatch(await dialog.innerText(), /Private release date/)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
})

test('sharing requires fresh general wording and a separate exact approval, with pause and revoke', async (t) => {
  const privateText = 'Acorn reports always list issues first.'
  const general = 'Put blockers before progress in status updates.'
  const ui = await fixture(t, [
    event('fact', 'Acorn is due in March.'),
    event('event', 'Met Acorn today.'),
    event('preference', privateText),
    event('procedure', 'Acorn checks each draft before release.'),
  ])
  if (!ui) return
  const { dialog, requests, store } = ui
  enable(store, 'coding')
  const recall = () => store.retrieve('coding', { query: 'status updates' })
  assert.equal(await button(dialog, 'Share').count(), 2)
  for (const name of ['Fact', 'Event'])
    assert.equal(await button(dialog.getByRole('article', { name }), 'Share').count(), 0)
  const original = dialog.getByRole('article', { name: 'Preference' }).filter({ hasText: privateText })
  await original.getByText('Sources · 1').click()
  await original.getByText(/private-source-preference · Revision 3/).waitFor()
  await button(original, 'Share').click()
  const wording = field(dialog, 'General wording')
  const preview = button(dialog, 'Preview sharing')
  assert.equal(await wording.inputValue(), '')
  assert(await preview.isDisabled())
  await wording.fill(privateText)
  assert(await preview.isDisabled())
  await wording.fill('Send to local@example.invalid')
  assert(await preview.isDisabled())
  await wording.fill('Use ' + 'short '.repeat(50))
  assert(await preview.isDisabled())
  await wording.fill('  ' + general + '  ')
  await preview.click()
  await dialog.getByText(general, { exact: true }).waitFor()
  assert.doesNotMatch(await dialog.innerText(), /Acorn|private-source/)
  assert.equal(requests.length, 1)
  assert.deepEqual(recall(), [])
  await button(dialog, 'Back to editing').click()
  assert.equal((await wording.inputValue()).trim(), general)
  await preview.click()
  await button(dialog, 'Confirm sharing').click()
  await button(dialog, 'Revoke').waitFor()
  const share = requests.at(-1)
  assert.deepEqual(share, { space: 'today', action: 'share', id: share.id, expected: 1, text: general })
  assert.equal(recall().length, 1)
  assert.equal(recall()[0].text, general)
  assert.deepEqual(recall()[0].sources, [])
  assert.doesNotMatch(JSON.stringify(recall()), /Acorn|private-source|today/)
  const learn = checkbox(dialog, 'Learn from this workspace')
  await learn.click()
  await dialog.getByText('Personal · Sharing paused').waitFor()
  assert(await button(original, 'Share').isDisabled())
  assert.deepEqual(recall(), [])
  await learn.click()
  await dialog.getByText('Personal', { exact: true }).waitFor()
  assert.equal(recall().length, 1)
  await button(dialog, 'Revoke').click()
  assert.equal(recall().length, 1)
  await button(dialog, 'Confirm revoke').click()
  await original.waitFor()
  assert.deepEqual(recall(), [])
  assert.equal(store.inspect('today').items.length, 4)
})

test('concurrent corrections never rebase typed text or overwrite another window', async (t) => {
  const ui = await fixture(t, [event('fact', 'Release in March.')])
  if (!ui) return
  const { page, dialog, store, requests } = ui
  const other = await ui.open()
  await button(dialog, 'Edit').click()
  const text = field(dialog, 'Memory text')
  await text.fill('Release in April.')
  await button(other.dialog, 'Edit').click()
  await field(other.dialog, 'Memory text').fill('Release in May.')
  await button(other.dialog, 'Save changes').click()
  await other.dialog.getByText('Release in May.').waitFor()
  await button(dialog, 'Save changes').click()
  await dialog.getByRole('alert').waitFor()
  assert.equal(requests.at(-1).expected, 1)
  assert.equal(await text.inputValue(), 'Release in April.')
  await button(dialog, 'Refresh memory').click()
  await dialog.getByText(/Memory changed elsewhere/).waitFor()
  assert(await button(dialog, 'Save changes').isDisabled())
  assert.equal(await text.inputValue(), 'Release in April.')
  assert.equal(
    await page.evaluate(() => window.dispatchEvent(new Event('relay:can-quit', { cancelable: true }))),
    false,
  )
  await page.keyboard.press('Escape')
  await button(dialog, 'Keep editing').click()
  assert.equal(await text.inputValue(), 'Release in April.')
  await button(dialog, 'Cancel').click()
  await button(dialog, 'Discard changes').click()
  await dialog.getByText('Release in May.').waitFor()
  assert.equal(store.inspect('today').items[0].text, 'Release in May.')
  assert.equal(
    await page.evaluate(() => window.dispatchEvent(new Event('relay:can-quit', { cancelable: true }))),
    true,
  )
})

test('forget and clear require confirmation and clear cannot remove later changes', async (t) => {
  const first = event('fact', 'Release owner confirmed.')
  const ui = await fixture(t, [first, event('event', 'Reviewed the outline.')])
  if (!ui) return
  const { dialog, store, requests } = ui
  await button(dialog.getByRole('article', { name: 'Fact' }), 'Forget').click()
  assert.equal(requests.length, 1)
  await button(dialog, 'Confirm forget').click()
  await dialog.getByText('Reviewed the outline.').waitFor()
  store.record('today', first)
  assert.equal(store.inspect('today').items.length, 1)
  await button(dialog, 'Clear all').click()
  store.record('today', event('procedure', 'Check the report before release.'))
  await button(dialog, 'Confirm clear').click()
  await dialog.getByRole('alert').waitFor()
  assert.equal(store.inspect('today').items.length, 2)
  await button(dialog, 'Refresh memory').click()
  await dialog.getByText(/Memory changed elsewhere/).waitFor()
  assert(await button(dialog, 'Confirm clear').isDisabled())
  await button(dialog, 'Cancel').click()
  await button(dialog, 'Clear all').click()
  await button(dialog, 'Confirm clear').click()
  await dialog.getByText('No memories saved here').waitFor()
  assert.deepEqual(store.inspect('today').items, [])
})

test('private wording is rejected and another window cannot replace an approved copy from a stale preview', async (t) => {
  const ui = await fixture(t, [event('procedure', 'Acorn summarizes Friday reports in order.')])
  if (!ui) return
  const { dialog, store, requests } = ui
  const other = await ui.open()
  await button(dialog, 'Share').click()
  const wording = field(dialog, 'General wording')
  await wording.fill('Put Acorn first.')
  assert.ok(await button(dialog, 'Preview sharing').isDisabled())
  assert.match(await dialog.getByRole('alert').innerText(), /acorn/i)
  assert.equal(store.inspect('today').items.length, 1)
  assert.equal(
    requests.some((request) => request.action === 'share'),
    false,
  )
  const proposed = 'Check each report before release.'
  await wording.fill(proposed)
  await button(dialog, 'Preview sharing').click()
  const approved = 'Review the draft and ask about missing owners.'
  await button(other.dialog, 'Share').click()
  await field(other.dialog, 'General wording').fill(approved)
  await button(other.dialog, 'Preview sharing').click()
  await button(other.dialog, 'Confirm sharing').click()
  await button(other.dialog, 'Revoke').waitFor()
  await button(dialog, 'Confirm sharing').click()
  await dialog.getByRole('alert').waitFor()
  assert.equal(requests.at(-1).expected, 1)
  await button(dialog, 'Refresh memory').click()
  await dialog.getByText(/Memory changed elsewhere/).waitFor()
  assert(await button(dialog, 'Confirm sharing').isDisabled())
  assert.equal(store.inspect('today').items.find((item) => item.scope === 'personal').text, approved)
  await button(dialog, 'Back to editing').click()
  assert.equal(await wording.inputValue(), proposed)
})

test('an explicit correction survives a paused save and stays private until separately shared', async (t) => {
  const ui = await fixture(t)
  if (!ui) return
  const { dialog, store, requests, page } = ui
  const add = button(dialog, 'Add preference')
  assert.ok(await add.isDisabled())
  await checkbox(dialog, 'Learn from this workspace').click()
  await add.and(page.locator(':enabled')).waitFor()
  await add.press('Enter')
  const editor = field(dialog, 'Preference or correction')
  await editor.and(page.locator(':focus')).waitFor()
  const text = 'Cedar status updates should list risks first.'
  await editor.fill('  ' + text + '  ')
  const settings = store.inspect('today')
  store.act('today', { action: 'settings', expected: settings.revision, read: false, contribute: false })
  await button(dialog, 'Save preference').click()
  await dialog.getByRole('alert').waitFor()
  assert.equal((await editor.inputValue()).trim(), text)
  assert.deepEqual(store.inspect('today').items, [])
  await page.keyboard.press('Escape')
  await button(dialog, 'Keep editing').click()
  enable(store, 'coding')
  store.act('today', {
    action: 'settings',
    expected: store.inspect('today').revision,
    read: false,
    contribute: true,
  })
  await button(dialog, 'Save preference').click()
  await dialog.getByText(text, { exact: true }).waitFor()
  assert.deepEqual(requests.at(-1), { action: 'learn', space: 'today', text })
  assert.equal(store.inspect('today').items[0].scope, 'workspace')
  assert.deepEqual(store.retrieve('coding', { query: 'status updates' }), [])
  assert.equal(await checkbox(dialog, 'Use memory here').isChecked(), false)
})

test('pane questions send only checked wording once and recheck revoked sharing before handoff', async (t) => {
  const ui = await fixture(t, [event('preference', 'Cedar reports should list risks first.')])
  if (!ui) return
  const { store, page, questions, requests } = ui
  await page.setViewportSize({ width: 840, height: 560 })
  enable(store, 'coding')
  const text = 'Put blockers before progress in status updates.'
  const [item] = store.inspect('today').items
  store.act('today', { action: 'share', id: item.id, expected: item.revision, text })
  const query = 'status updates'
  const [shared] = store.retrieve('coding', { query })
  await page.evaluate((prompt) => window.openPanes('coding', prompt), '  ' + query + '  ')
  const dialog = page.getByRole('dialog', { name: 'Ask across panes' })
  const prompt = field(dialog, 'Ask across panes')
  assert.equal(await prompt.inputValue(), '  ' + query + '  ')
  assert.equal(await checkbox(dialog, 'All panes').isChecked(), false)
  assert.deepEqual(questions, [])
  await checkbox(dialog, 'All panes').check()
  const choose = async () => {
    await button(dialog, 'Use memory').press('Enter')
    const picker = page.getByRole('dialog', { name: 'Use memory' })
    await picker.getByText(text, { exact: true }).waitFor()
    assert.doesNotMatch(await picker.innerText(), /Cedar|private-source|Today/)
    assert.deepEqual(requests.at(-1), { space: 'coding', action: 'recall', query })
    const include = checkbox(picker, 'Include preference 1')
    assert.equal(await include.isChecked(), false)
    await include.press('Space')
    await button(picker, 'Done').press('Enter')
  }
  await choose()
  await dialog.getByText('Preview data for Codex').click()
  const preview = JSON.parse(await dialog.locator('details pre').textContent())
  assert.deepEqual(preview.memory, [text])
  assert.equal(preview.prompt, query)
  assert.doesNotMatch(JSON.stringify(preview), /Cedar|private-source|coding|today|guidance/)
  assert.doesNotMatch(
    await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])),
    /blockers|Cedar/,
  )
  await button(dialog, 'Ask Relay').click()
  await dialog.getByText('Reviewed.').waitFor()
  assert.deepEqual(questions[0], {
    ...preview,
    memory: { space: 'coding', items: [{ id: shared.id, revision: shared.revision, text }] },
  })
  await dialog.getByText('Memory included (1)').click()
  await dialog.getByText(text, { exact: true }).waitFor()
  await button(dialog, 'Back to request').click()
  assert.equal(await button(dialog, 'Remove selected memories').count(), 0)
  await choose()
  store.act('today', { action: 'revoke', id: shared.id, expected: shared.revision })
  await button(dialog, 'Ask Relay').click()
  await dialog.getByText(/verify the selected memories/).waitFor()
  assert.equal(questions.length, 1)
  assert.equal(await button(dialog, 'Remove selected memories').count(), 0)
  await button(dialog, 'Ask Relay').click()
  await dialog.getByText('Reviewed.').waitFor()
  assert.equal(questions.length, 2)
  assert.ok(!Object.hasOwn(questions[1], 'memory'))
})

test('changing, recovering or moving a question never restores permission to include memory', async (t) => {
  const ui = await fixture(t, [
    event('preference', 'Status updates should include dates.'),
    event('event', 'Reviewed status updates with a client.'),
    event('fact', 'Status updates live at https://example.invalid'),
  ])
  if (!ui) return
  const { page, questions } = ui
  const query = 'status updates'
  await page.evaluate((prompt) => window.openPanes('today', prompt), query)
  const dialog = page.getByRole('dialog', { name: 'Ask across panes' })
  const prompt = field(dialog, 'Ask across panes')
  const remove = button(dialog, 'Remove selected memories')
  const choose = async () => {
    await button(dialog, 'Use memory').click()
    const picker = page.getByRole('dialog', { name: 'Use memory' })
    await checkbox(picker, 'Include preference 1').check()
    assert.equal(await picker.getByRole('checkbox').count(), 1)
    assert.doesNotMatch(await picker.innerText(), /client|example.invalid/)
    await button(picker, 'Done').click()
    await remove.waitFor()
  }
  await choose()
  await prompt.fill('status updates for https://example.invalid')
  assert.ok(await button(dialog, 'Use memory').isDisabled())
  assert.equal(await remove.count(), 0)
  await prompt.fill(query + '?')
  await page.evaluate(() => window.openPanes('today', 'another draft'))
  assert.equal(await prompt.inputValue(), query + '?')
  assert.equal(await remove.count(), 0)
  await choose()
  await checkbox(dialog, 'Share layout only').check()
  assert.ok(await button(dialog, 'Use memory').isDisabled())
  assert.equal(await remove.count(), 0)
  await checkbox(dialog, 'Share layout only').uncheck()
  await choose()
  await page.evaluate(() => window.openPanes('coding'))
  await remove.waitFor({ state: 'detached' })
  assert.equal(await prompt.inputValue(), '')
  assert.equal(await remove.count(), 0)
  await page.evaluate(() => window.openPanes('today'))
  await dialog.getByText(/Unfinished requests/).click()
  await button(dialog, 'Resume request').click()
  await page.waitForFunction(
    () => document.querySelector('.pane-review textarea').value === 'status updates?',
  )
  assert.equal(await remove.count(), 0)
  assert.equal(await checkbox(dialog, 'All panes').isChecked(), false)
  assert.deepEqual(questions, [])
})
