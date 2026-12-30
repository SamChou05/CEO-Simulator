import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { button, poll } from './loopback-host.mjs'
import { relayServer } from './relay-server.mjs'

const csv = `id,kind,title,body,date,owner,status,dependencies
p,plan,Juniper launch,Public launch scheduled for May 10.,2027-05-10,Maya,Confirmed,
t,task,Prepare final artwork,Send artwork seven days before launch.,2027-05-03,Otis,In progress,p
r,task,Approve the press kit,Confirm final sign-off two days before launch.,2027-05-08,Iris,To do,p
b,task,North gallery,Private second client EXCLUDED.,2027-05-08,Maya,To do,`
const update = 'We plan to launch on May 10.'
const notes = `# Update: Client update
Date: 2027-05-10
Status: Draft
Dependencies: p
${update}`
const names = ['Juniper launch', 'Prepare final artwork', 'Client update']
const reshaping =
  'Replace the current views with exactly three views in order. Launch calendar is a timeline for all three kinds. Artwork board is a board for tasks only with the date field labeled Due. Messages is a list for updates only. Keep every record unchanged.'
const delay =
  'What changes if we move launch back two weeks? Propose the date changes for all three records, keeping the artwork lead time. Revise the text of the client update to reflect the new date. Cite each of the three records individually. Leave views alone.'
const draft = 'EXCLUDED unfinished paragraph\nKeep this across changes and restarts.'

function simulate(items, first) {
  if (first)
    return {
      answer: 'Review these three views.',
      citations: [],
      changes: [],
      views: [
        { name: 'Launch calendar', layout: 'timeline', kinds: ['plan', 'task', 'update'] },
        { name: 'Artwork board', layout: 'board', kinds: ['task'], labels: { date: 'Due' } },
        { name: 'Messages', layout: 'list', kinds: ['update'] },
      ],
    }
  return {
    answer: 'The launch moves to May 24. Artwork is due May 17 and the update needs revision.',
    citations: items.map(({ id, revision, body }) => ({ id, revision, quote: body })),
    changes: items.map(({ id, revision, kind }) => ({
      id,
      revision,
      reason: 'Keep the two-week shift consistent.',
      patch: {
        date: kind === 'task' ? '2027-05-17' : '2027-05-24',
        ...(kind === 'update' ? { body: 'We plan to launch on May 24.' } : {}),
      },
    })),
  }
}

export async function walkthrough({ live = false } = {}) {
  const relay = relayServer('linked-walkthrough', { built: true })
  if (live) {
    relay.env.CODEX_BIN = process.env.CODEX_BIN || 'codex'
    relay.env.CODEX_HOME = process.env.CODEX_HOME || join(homedir(), '.codex')
  }
  const errors = []
  const prompts = []
  let context
  try {
    const url = await relay.start()
    if (live)
      await poll(async () => {
        const s = await relay.state()
        return s.online && s.signedIn
      }, 'Default Codex')
    async function launch() {
      context = await chromium.launchPersistentContext(join(relay.home, 'profile'), {
        viewport: { width: 1210, height: 760 },
      })
      context.setDefaultTimeout(9000)
      await context.route('**/api/desks/linked-assist', (route) => {
        const body = route.request().postDataJSON()
        prompts.push(body.prompt)
        const titles = body.items.map((item) => item.title).sort()
        if (
          JSON.stringify(titles) !== JSON.stringify([...names].sort()) ||
          /EXCLUDED|North gallery|Approve the press kit|\.csv|\.md|"source"/.test(JSON.stringify(body)) ||
          body.prompt !== (prompts.length === 1 ? reshaping : delay) ||
          (live && prompts.length > 2)
        ) {
          errors.push('Unexpected provider scope')
          return route.abort()
        }
        return live
          ? route.continue()
          : route.fulfill({ json: { result: simulate(body.items, prompts.length === 1) } })
      })
      return visit(false)
    }
    async function visit(reopen = true) {
      const p = await context.newPage()
      p.on('pageerror', (e) => errors.push(e.message))
      await p.goto(url + '/#start')
      if (reopen) await pick(p)
      return p
    }
    async function pick(p) {
      await p.getByRole('combobox', { name: 'Open linked workspace' }).selectOption({ label: names[0] })
      await p.locator('.linked-workspace').waitFor()
    }
    let page = await launch()
    const click = (name) => button(page, name).click()
    const box = (name) => page.getByRole('checkbox', { name, exact: true })
    const notesField = (p) => p.getByRole('textbox', { name: 'Notes', exact: true })
    const edit = (i) => box('Apply changes to ' + names[i])
    const open = (i) => button(page, 'Open ' + names[i])
    const date = () => page.locator('.linked-record input[type=date]')
    const approved = () => page.locator('.lk-canvas').getByText('Selected changes applied.').waitFor()
    async function ask(question) {
      await page.getByRole('textbox', { name: 'Ask about this workspace' }).fill(question)
      await click('Ask Relay')
      const error = page.locator('.linked-conversation-error')
      await page
        .locator('.linked-question')
        .filter({ hasText: question })
        .or(error)
        .first()
        .waitFor({ timeout: live ? 310000 : 10000 })
      assert.deepEqual(errors, [])
      if (await error.count()) throw Error(await error.innerText())
    }
    await click('Import a plan')
    await page.getByLabel('Choose plan files', { exact: true }).setInputFiles([
      { name: 'Juniper.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) },
      { name: 'Meeting.md', mimeType: 'text/markdown', buffer: Buffer.from(notes) },
    ])
    await page.getByText('Import preview', { exact: true }).waitFor()
    await page.getByRole('textbox', { name: 'Workspace name' }).fill(names[0])
    await click('Create workspace')
    await open(2).waitFor()
    const nav = page.getByRole('navigation', { name: 'Views' })
    assert.ok(await nav.evaluate((el) => el.scrollWidth <= el.clientWidth))
    assert.deepEqual(prompts, [])
    const other = await visit()
    await button(other, 'Open Approve the press kit').click()
    await notesField(other).fill(draft)
    await page.locator('.lk-edits button').waitFor()
    for (const name of names) await box('Include ' + name).check()
    await page.getByText('Preview data for Codex').click()
    const preview = JSON.parse(await page.locator('.linked-preview pre').textContent())
    assert.deepEqual(
      preview.items.map((item) => item.title),
      names,
    )
    assert.doesNotMatch(JSON.stringify(preview), /EXCLUDED|Juniper.csv|Meeting.md/)
    await page.getByText('Preview data for Codex').click()
    await ask(reshaping)
    const proposed = page
      .locator('.linked-view-list')
      .filter({ has: page.getByRole('heading', { name: 'Proposed views' }) })
    await proposed.waitFor()
    const viewNames = ['Launch calendar', 'Artwork board', 'Messages']
    assert.deepEqual(
      await proposed.locator('li strong').allTextContents(),
      viewNames,
      'Names and order before approval',
    )
    const layouts = await proposed.locator('li small').allTextContents()
    const [layout, ...kinds] = layouts[0].split(' · ')
    assert.equal(layout, 'Timeline')
    assert.deepEqual(kinds.sort(), ['Plan', 'Task', 'Update'])
    assert.deepEqual(layouts.slice(1), ['Board · Task', 'List · Update'])
    assert.deepEqual(await proposed.locator('li').nth(1).locator('span').allTextContents(), [
      'Date label · Due',
    ])
    assert.equal(await page.locator('.linked-record-proposal').count(), 0)
    await box('Replace current views').check()
    await click('Apply selected')
    await approved()
    assert.deepEqual(
      await page.locator('.lk-canvas nav button').allTextContents(),
      viewNames,
      'Saved views after approval',
    )
    await page.locator('.lk-timeline').waitFor()
    await click('Artwork board')
    await open(1).click()
    assert.equal(await page.getByLabel('Due', { exact: true }).inputValue(), '2027-05-03')
    await click('Close record')
    await click('Launch calendar')
    await ask(delay)
    for (const [index, name] of names.entries()) {
      const citation = page
        .locator('.linked-citations button')
        .filter({ has: page.locator('span', { hasText: name }) })
        .first()
      await citation.click()
      assert.equal(await page.locator('.linked-record h2').innerText(), name)
      assert.match(
        await page.locator('.linked-record summary').innerText(),
        index === 2 ? /Meeting.md · Line 1/ : /Juniper.csv · Line [23]/,
      )
      assert.ok((await page.locator('.linked-record pre').textContent()).includes(name))
      const mark = page.getByRole('region', { name: 'Cited passage' }).locator('mark')
      const quote = await mark.textContent()
      assert.ok(quote && (await citation.locator('q').textContent()).includes(quote))
      await click('Go to field')
      assert.ok(
        await page.evaluate((quote) => {
          const el = document.activeElement
          return (
            el?.closest('.linked-record') &&
            (el.type === 'date'
              ? el.value.includes(quote)
              : el.value.slice(el.selectionStart, el.selectionEnd) === quote)
          )
        }, quote),
      )
      await click('Close record')
      assert.equal(await edit(index).isChecked(), false)
    }
    assert.deepEqual(
      await page.locator('.linked-field-changes dt').filter({ hasText: 'Date' }).allTextContents(),
      Array(3).fill('Date · 14 days later'),
    )
    await edit(0).check()
    await edit(1).check()
    await click('Apply selected')
    await page.locator('.linked-answer').getByText('Selected changes applied.').waitFor()
    async function checkDates(shifted) {
      await click('Launch calendar')
      await open(0).click()
      assert.equal(await date().inputValue(), shifted ? '2027-05-24' : '2027-05-10')
      assert.match(await page.locator('.linked-record pre').innerText(), /2027-05-10/)
      await click('Close record')
      await open(1).click()
      const task = shifted ? '2027-05-17' : '2027-05-03'
      assert.equal(await date().inputValue(), task)
      await click('Close record')
      await click('Artwork board')
      assert.equal(await open(1).locator('time').textContent(), task)
      await click('Messages')
      await open(2).click()
      assert.equal(await date().inputValue(), '2027-05-10')
      assert.equal(await notesField(page).inputValue(), update)
      await click('Close record')
    }
    await checkDates(true)
    assert.equal(await notesField(other).inputValue(), draft)
    await context.close()
    await relay.stop()
    assert.equal(await relay.start(), url)
    page = await launch()
    await pick(page)
    await checkDates(true)
    await click('Undo last change')
    await click('Confirm undo')
    await page.getByText('Last change undone.').waitFor()
    await checkDates(false)
    await page.locator('.lk-edits button').click()
    assert.equal(await notesField(page).inputValue(), draft)
    await click('Close record')
    assert.deepEqual(prompts, [reshaping, delay])
    if (!live) {
      for (const name of names) await box('Include ' + name).check()
      await ask(delay)
      await edit(0).check()
      const editor = await visit()
      await button(editor, 'Open Juniper launch').click()
      await notesField(editor).fill('New commitment from the client.')
      await poll(() => button(page, 'Apply selected').isDisabled(), 'dirty target protection')
      await button(editor, 'Save changes').click()
      await page.getByText(/workspace changed since the request/).waitFor()
      assert.equal(await button(page, 'Apply selected').isDisabled(), true)
      assert.equal(await edit(0).isChecked(), false)
      await click('Reuse question')
      const composer = page.getByRole('textbox', { name: 'Ask about this workspace' })
      assert.equal(await composer.inputValue(), delay)
      assert.ok(await composer.evaluate((el) => el === document.activeElement))
      assert.ok(await button(page, 'Ask Relay').isDisabled())
      assert.deepEqual(prompts, [reshaping, delay, delay])

      await button(editor, 'Open North gallery').click()
      await editor.evaluate(() => {
        const add = IDBObjectStore.prototype.add
        IDBObjectStore.prototype.add = function (...args) {
          if (this.transaction.db.name === 'relay-linked-edits')
            throw new DOMException('No space', 'QuotaExceededError')
          return add.apply(this, args)
        }
      })
      const canQuit = () =>
        editor.evaluate(() => window.dispatchEvent(new Event('relay:can-quit', { cancelable: true })))
      await notesField(editor).fill('Keep this local until storage is available')
      await editor.getByText(/Local storage is full/).waitFor()
      assert.equal(await canQuit(), false)
      await editor.keyboard.press('Escape')
      assert.equal(await notesField(editor).inputValue(), 'Keep this local until storage is available')
      await button(editor, 'Discard draft').click()
      await button(editor, 'Discard changes').click()
      assert.equal(await canQuit(), true)
    }
    assert.deepEqual(errors, [])
  } finally {
    await relay.cleanup(context)
  }
}
