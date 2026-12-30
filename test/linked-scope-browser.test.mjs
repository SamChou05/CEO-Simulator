import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const origin = 'http://127.0.0.1:23382/'
const endpoint = origin + 'api/desks/linked-assist'
const prompt = 'Can I approve printing?'
const button = (page, name) => page.getByRole('button', { name, exact: true })
const question = (page) => page.getByRole('textbox', { name: 'Ask about this workspace' })
const include = (page, title = 'Maple') => page.getByRole('checkbox', { name: 'Include ' + title })
const ask = (page) => button(page, 'Ask Relay')
const review = (page) => button(page, 'Review updated selection')
const preview = (page) => page.locator('.linked-preview pre')
const response = (page) => page.getByRole('region', { name: 'Relay response' })
const citation = (page) => response(page).getByRole('list', { name: 'Citations' }).getByRole('button')
const staleAlert = (page) =>
  response(page)
    .getByRole('alert')
    .filter({ hasText: /changed/i })

// Exercise the real workspace, including its two-window refresh and durable
// project store. Seed the same plan once for both pages, without a running host.
const { outputFiles } = await build({
  bundle: true,
  write: false,
  format: 'iife',
  outdir: 'memory',
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
  stdin: {
    loader: 'tsx',
    resolveDir: fileURLToPath(new URL('..', import.meta.url)),
    contents: `
      import { createRoot } from 'react-dom/client'
      import Workspace from './src/linked/Workspace'
      import { createProject, listProjects } from './src/linked/store'
      import './src/linked/workspace.css'
      const item = (title, body) => ({
        id: crypto.randomUUID(), revision: 1, kind: 'task', title, body,
        owner: '', status: '', date: '', links: []
      })
      async function open() {
        const excluded = item('Cedar', 'Unselected estimate')
        const [saved] = await listProjects()
        const project = saved ?? await createProject('Print launch', [
          { ...item('Maple', 'Proofs due Friday'), links: [excluded.id],
            source: { file: 'private.csv', row: 2, text: 'Original import' } },
          excluded
        ])
        createRoot(document.getElementById('root')).render(
          <Workspace initial={project} label={project.name} close={() => {}} />
        )
      }
      open()
    `,
  },
})

async function fixture(t, browser, missed = false) {
  const context = await browser.newContext({ offline: true, viewport: { width: 1080, height: 690 } })
  const sent = []
  const errors = []
  context.setDefaultTimeout(5000)
  context.on('weberror', (e) => errors.push(e.error().message))
  t.after(async () => {
    await context.close()
    assert.deepEqual(errors, [])
  })
  await context.route('**/*', (route) => {
    const url = route.request().url()
    if (url === origin)
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    if (url === endpoint) {
      sent.push({ route, body: route.request().postDataJSON() })
      return
    }
    return route.abort()
  })
  async function open(noBroadcast) {
    const page = await context.newPage()
    await page.goto(origin)
    if (noBroadcast) await page.evaluate(() => delete window.BroadcastChannel)
    await page.addStyleTag({ content: outputFiles.find((file) => file.path.endsWith('.css')).text })
    await page.addScriptTag({ content: outputFiles.find((file) => file.path.endsWith('.js')).text })
    await page.locator('.linked-request textarea:not([readonly])').waitFor()
    return page
  }
  const left = await open(missed)
  const right = await open(false)
  await question(left).fill(prompt)
  await include(left).check()
  await include(left, 'Cedar').check()
  await include(left, 'Cedar').uncheck()
  await left.getByText('Preview data for Codex', { exact: true }).click()
  const original = JSON.parse(await preview(left).innerText())
  assert.equal(original.items.length, 1)
  assert.equal(original.items[0].body, 'Proofs due Friday')
  assert.deepEqual(original.items[0].links, [])
  assert.doesNotMatch(JSON.stringify(original), /Cedar|Unselected estimate|private\.csv|Original import/)
  return { left, right, sent, original }
}

async function edit(page, value) {
  await button(page, 'Open Maple').click()
  await page.getByRole('textbox', { name: 'Notes' }).fill(value)
  await button(page, 'Save changes').click()
  await page.getByRole('dialog', { name: 'Record details' }).waitFor({ state: 'hidden' })
  await page.getByText('Record saved.', { exact: true }).waitFor()
}

async function submit(page, sent) {
  const index = sent.length
  const requested = page.waitForRequest(endpoint)
  await question(page).press('Control+Enter')
  await requested
  await button(page, 'Stop').waitFor()
  return sent[index]
}

async function deliver(page, { route, body }, cite = true) {
  const { id, revision, body: quote } = body.items[0]
  const citations = cite ? [{ id, revision, quote }] : []
  const result = { answer: 'Approval is pending.', citations, changes: [] }
  await route.fulfill({ json: { result } })
  await response(page).getByText(result.answer).waitFor()
}

test('linked question scope across two offline windows', async (t) => {
  const browser = await chromium.launch()
  t.after(() => browser.close())

  await t.test('requires review when a selected title stays the same but its notes change', async (t) => {
    const { left, right, sent, original } = await fixture(t, browser)
    await left.getByText('Preview data for Codex', { exact: true }).click()
    await edit(right, 'Updated print estimate')
    await review(left).waitFor()
    assert.ok(await ask(left).isDisabled())
    await question(left).press('Control+Enter')
    assert.equal(await question(left).inputValue(), prompt)
    assert.equal(sent.length, 0)
    await review(left).click()
    await preview(left).waitFor()
    const updated = { ...original.items[0], revision: 2, body: 'Updated print estimate' }
    assert.deepEqual(JSON.parse(await preview(left).innerText()).items, [updated])
    assert.ok(await ask(left).isEnabled())
    const request = await submit(left, sent)
    assert.deepEqual(request.body, { ...original, items: [updated] })
    await deliver(left, request)
    await citation(left).click()
    const details = left.getByRole('dialog', { name: 'Record details' })
    assert.equal(await details.getByRole('textbox', { name: 'Notes' }).inputValue(), updated.body)
    assert.equal(sent.length, 1)
  })

  await t.test(
    'submit checks storage after a missed notification and never sends removed notes',
    async (t) => {
      const { left, right, sent, original } = await fixture(t, browser, true)
      await edit(right, '')
      assert.deepEqual(JSON.parse(await preview(left).innerText()), original)
      assert.ok(await ask(left).isEnabled())
      await ask(left).click()
      await review(left).waitFor()
      assert.equal(sent.length, 0)
      assert.ok(await ask(left).isDisabled())
      assert.equal(await question(left).inputValue(), prompt)
      await include(left).uncheck()
      await include(left).check()
      const request = await submit(left, sent)
      assert.deepEqual(request.body.items, [{ ...original.items[0], revision: 2, body: '' }])
      assert.equal(sent.length, 1)
      await deliver(left, request, false)
    },
  )

  await t.test('reselecting records cannot silently approve a changed set of views', async (t) => {
    const { left, right, sent, original } = await fixture(t, browser)
    await question(right).fill('Show a proof board')
    const { route } = await submit(right, sent)
    const views = [{ name: 'Proof board', layout: 'board', kinds: ['task'] }]
    const result = { answer: 'Use a proof board.', citations: [], changes: [], views }
    await route.fulfill({ json: { result } })
    await right.getByRole('checkbox', { name: 'Replace current views' }).check()
    await button(right, 'Apply selected').click()
    await review(left).waitFor()
    await include(left).uncheck()
    await include(left).check()
    assert.ok(await ask(left).isDisabled())
    await question(left).press('Control+Enter')
    assert.equal(sent.length, 1)
    await review(left).click()
    const updated = { ...original, views }
    assert.deepEqual(JSON.parse(await preview(left).innerText()), updated)
    const request = await submit(left, sent)
    assert.deepEqual(request.body, updated)
    await deliver(left, request)
  })

  for (const missed of [false, true]) {
    const mode = missed ? 'without broadcast' : 'with broadcast'
    await t.test(`changed notes during a request mark the answer and citation stale ${mode}`, async (t) => {
      const { left, right, sent, original } = await fixture(t, browser, missed)
      const request = await submit(left, sent)
      assert.deepEqual(request.body, original)
      await edit(right, 'Proofs due Monday')
      await deliver(left, request)
      await staleAlert(left).waitFor()
      assert.equal(await question(left).inputValue(), prompt)
      assert.ok(await citation(left).isDisabled())
      assert.match(await citation(left).innerText(), /Proofs due Friday/)
      assert.equal(sent.length, 1)
    })

    await t.test(`a citation cannot open notes removed after delivery ${mode}`, async (t) => {
      const { left, right, sent } = await fixture(t, browser, missed)
      await deliver(left, await submit(left, sent))
      assert.ok(await citation(left).isEnabled())
      assert.equal(await response(left).getByRole('alert').count(), 0)
      await edit(right, '')
      if (missed) {
        // The visible answer still looks current. Following its link must
        // recheck the durable revision even when no broadcast reached us.
        assert.ok(await citation(left).isEnabled())
        await citation(left).click()
      }
      await staleAlert(left).waitFor()
      assert.ok(await citation(left).isDisabled())
      assert.equal(await left.getByRole('dialog', { name: 'Record details' }).count(), 0)
      assert.equal(sent.length, 1)
    })
  }

  for (const followup of ['', '  Keep this new draft instead.  ']) {
    await t.test(
      'stale reply returns to ' + (followup ? 'the current draft' : 'the original question'),
      async (t) => {
        const { left, right, sent } = await fixture(t, browser)
        const original = '  Check the proof date.\nIs Friday still accurate?  '
        await question(left).fill(original)
        await deliver(left, await submit(left, sent))
        assert.equal(await question(left).inputValue(), '')
        if (followup) await question(left).fill(followup)
        await edit(right, 'Proofs due Monday')
        await staleAlert(left).waitFor()
        await button(left, followup ? 'Return to draft' : 'Reuse question').click()
        assert.equal(await question(left).inputValue(), followup || original)
        assert.ok(await question(left).evaluate((el) => el === document.activeElement))
        assert.equal(await ask(left).isDisabled(), true)
        assert.equal(sent.length, 1)
        await review(left).click()
        const updated = JSON.parse(await preview(left).innerText())
        assert.equal(updated.items[0].body, 'Proofs due Monday')
        assert.doesNotMatch(JSON.stringify(updated), /Cedar|Unselected estimate/)
        assert.equal(sent.length, 1)
        const next = await submit(left, sent)
        assert.equal(next.body.prompt, (followup || original).trim())
        assert.deepEqual(next.body, updated)
        await deliver(left, next)
      },
    )
  }

  await t.test('an answer without citations or edits still warns about a stale source', async (t) => {
    const { left, right, sent } = await fixture(t, browser)
    const request = await submit(left, sent)
    await edit(right, 'Already approved')
    await deliver(left, request, false)
    await staleAlert(left).waitFor()
    assert.equal(await citation(left).count(), 0)
    assert.equal(sent.length, 1)
  })
})

test('a delayed citation cannot replace a record opened for editing while the saved read is pending', async (t) => {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const { left, sent } = await fixture(t, browser)
  await deliver(left, await submit(left, sent))
  await left.evaluate(() => {
    const original = IDBObjectStore.prototype.get
    IDBObjectStore.prototype.get = function (...args) {
      if (this.name === 'projects') {
        IDBObjectStore.prototype.get = original
        const complete = this.transaction.oncomplete
        this.transaction.oncomplete = () => {
          window.releaseRead = complete
        }
      }
      return original.apply(this, args)
    }
  })
  await citation(left).press('Enter')
  await left.waitForFunction(() => !!window.releaseRead)
  await button(left, 'Open Cedar').click()
  const editor = left.getByRole('dialog', { name: 'Record details' })
  const notes = editor.getByRole('textbox', { name: 'Notes' })
  await notes.fill('Quote is not confirmed yet.')
  await notes.evaluate((el) => el.setSelectionRange(6, 12, 'backward'))
  await left.evaluate(async () => {
    window.releaseRead()
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
  assert.equal(await editor.getByRole('heading', { level: 2 }).innerText(), 'Cedar')
  assert.deepEqual(
    await notes.evaluate((el) => [
      el.value,
      el === document.activeElement,
      el.selectionStart,
      el.selectionEnd,
      el.selectionDirection,
    ]),
    ['Quote is not confirmed yet.', true, 6, 12, 'backward'],
  )
  assert.equal(sent.length, 1)
})

test('opening a repeated citation locates each saved passage and returns to the same link', async (t) => {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const { left, right, sent } = await fixture(t, browser)
  await left.setViewportSize({ width: 840, height: 560 })
  const filler = 'Review with the workshop. '.repeat(80)
  const body = filler + 'Art approved.\n' + filler + 'Print not approved.\n' + filler + 'Paper approved.'
  await edit(right, body)
  await review(left).click()
  const { route, body: request } = await submit(left, sent)
  const { id, revision } = request.items[0]
  await route.fulfill({
    json: {
      result: {
        answer: 'Check which approval is outstanding.',
        citations: [{ id, revision, quote: 'approved' }],
        changes: [],
      },
    },
  })
  await citation(left).press('Enter')
  const details = left.getByRole('dialog', { name: 'Record details' })
  await details.waitFor()
  const source = details.getByRole('region', { name: 'Cited passage' })
  assert.equal(await source.count(), 1)
  const mark = source.locator('mark')
  for (const [i, text] of ['Art approved.', 'Print not approved.', 'Paper approved.'].entries()) {
    if (i) await button(source, 'Next match').press('Enter')
    assert.equal(await mark.textContent(), 'approved')
    assert.ok((await source.innerText()).includes(text))
    assert.ok((await source.innerText()).includes(i + 1 + ' of 3'))
    assert.ok(
      await mark.evaluate((el) => {
        const r = el.getBoundingClientRect()
        return document.elementFromPoint(r.left + 4, r.top + 4) === el
      }),
    )
  }
  await button(source, 'Previous match').press('Enter')
  await button(source, 'Go to field').press('Enter')
  const from = body.indexOf('approved', body.indexOf('Print not'))
  assert.deepEqual(
    await details
      .getByRole('textbox', { name: 'Notes' })
      .evaluate((el) => [el.value, el === document.activeElement, el.selectionStart, el.selectionEnd]),
    [body, true, from, from + 8],
  )
  await left.waitForFunction(
    () => {
      const el = document.activeElement
      return el.scrollTop > el.scrollHeight / 3 && el.scrollTop < el.scrollHeight * 0.75
    },
    null,
    { timeout: 1200 },
  )
  await left.keyboard.press('Escape')
  await details.waitFor({ state: 'hidden' })
  assert.ok(await citation(left).evaluate((el) => el === document.activeElement))
  await citation(left).press('Enter')
  await mark.waitFor()
  await edit(right, 'Saved text changed in another window.')
  await details.getByText('This citation refers to an earlier version of the record.').waitFor()
  assert.equal(await mark.count(), 0)
  assert.equal(await button(details, 'Go to field').count(), 0)
  assert.equal(await details.getByRole('textbox', { name: 'Notes' }).inputValue(), body)
  await left.keyboard.press('Escape')
  await details.waitFor({ state: 'hidden' })
  assert.ok(await citation(left).isDisabled())
  assert.equal(sent.length, 1)
})
