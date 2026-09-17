import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { makeProject, id } from '../server/store.mjs'
import { brief } from '../server/project-brief.mjs'
import { updateNote } from '../server/project-notes.mjs'

async function fixture(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (e) {
    if (!e.message.includes("Executable doesn't exist")) throw e
    return t.skip('Install Playwright Chromium for the guidance review test')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
      import {createRoot} from 'react-dom/client'
      import {flushSync} from 'react-dom'
      import './src/style.css'
      import './src/workspace.css'
      import './src/themes.css'
      import {Details} from './src/Details'
      const root=createRoot(document.querySelector('.modal'))
      window.show=(p,id)=>flushSync(()=>root.render(<Details panel={{kind:'brief',id}} p={p}
        open={panel=>window.opened=panel} close={()=>{}} act={window.save} />))
    `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 360, height: 780 } })
  page.setDefaultTimeout(3500)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.setContent(
    '<!doctype html><div class="shade drawer panel-brief"><div class="modal"></div></div>',
  )
  const p = makeProject('Payments', '/fixture', 'main')
  p.brief.goals = 'Ship payments'
  const finding = {
    id: 'finding-id',
    at: 12,
    text: 'Observed a duplicate when retrying',
    worker: 'qa',
    revision: 2,
  }
  const rule = { id: 'rule-id', at: 3, text: 'Verify payments', decision: true, revision: 3 }
  p.notes = [finding, rule, { id: 'old', at: 2, text: 'Old rule', decision: true, withdrawn: true }]
  p.workers = [{ id: 'qa', name: 'Gale', chat: [{ text: 'Hidden unrelated chat' }], skin: 1 }]
  const writes = []
  await page.exposeFunction('save', (type, data) => {
    const request = { type, key: id(), ...data }
    writes.push(request)
    return updateNote(p, request).note.id
  })
  const code = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.addStyleTag({ content: code('.css') })
  await page.addScriptTag({ content: code('.js') })
  const show = (next = p, noteId) => page.evaluate(([p, id]) => window.show(p, id), [next, noteId])
  await show()
  const button = (name) => page.getByRole('button', { name, exact: true })
  const propose = button('Propose guidance')
  const section = page.getByRole('region', { name: 'Project guidance' })
  const editor = section.getByRole('textbox', { name: 'Proposed decision' })
  const target = section.getByRole('combobox')
  const review = button('Review guidance')
  const create = button('Approve new decision')
  const edit = button('Approve update')
  t.after(() => assert.deepEqual(errors, []))
  return {
    show,
    button,
    propose,
    section,
    editor,
    target,
    review,
    create,
    edit,
    page,
    p,
    finding,
    rule,
    writes,
  }
}

test('Project brief reviews guidance locally until explicit approval at phone width', async (t) => {
  const ui = await fixture(t)
  if (!ui) return
  const {
    show,
    button,
    propose,
    section,
    editor,
    target,
    review,
    create,
    edit,
    page,
    p,
    finding,
    rule,
    writes,
  } = ui
  const proposal = 'Use sandbox tests before review'
  const initial = brief(p)
  await propose.press('Enter')
  await section.getByText('Saved finding · v2').waitFor()
  await section.getByText(/finding-id/).waitFor()
  await section.getByText(/Gale/).waitFor()
  assert.equal(await target.locator('option').count(), 2)
  await editor.fill('Never saved')
  await button('Cancel').click()
  assert.ok(await propose.evaluate((b) => b === document.activeElement))

  async function prepare(update = false) {
    await propose.click()
    if (update) await target.selectOption(rule.id)
    await editor.fill(' ' + proposal + ' ')
    await review.click()
    await section.getByRole('paragraph').filter({ hasText: proposal }).waitFor()
  }
  await prepare(true)
  await section.getByText('Current decision · v3').waitFor()
  await section.getByText(rule.text).waitFor()
  await section.getByText('Proposed decision · v4').waitFor()
  await section.locator('summary').press('Enter')
  assert.deepEqual(await section.locator('li').allTextContents(), [proposal])
  assert.doesNotMatch(await section.innerText(), /Hidden unrelated chat/)
  assert.ok(await section.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await button('Decline').click()
  assert.deepEqual(writes, [])
  assert.deepEqual(brief(p), initial)

  for (const [notes, reason] of [
    [[{ ...finding, revision: 3, text: 'Changed' }, rule], /finding changed/],
    [[rule], /finding changed/],
    [[finding, { ...rule, withdrawn: true }], /decision changed/],
    [[finding, rule, { ...rule, id: 'another' }], /Recent decisions changed/],
  ]) {
    await prepare(true)
    await show({ ...p, notes })
    assert.match(await section.getByRole('alert').innerText(), reason)
    assert.ok(await edit.isDisabled())
    await button('Decline').click()
    await show()
  }
  assert.deepEqual(writes, [])
  await prepare(true)
  await edit.click()
  await section.waitFor({ state: 'hidden' })
  assert.deepEqual(brief(p).decisions, [proposal])
  assert.equal(rule.history[0].text, 'Verify payments')
  assert.equal(writes.length, 1)
  assert.equal(writes[0].type, 'note')
  assert.equal(writes[0].guidance.source.revision, 2)
  assert.equal(writes[0].expectedRevision, 3)
  assert.doesNotMatch(JSON.stringify(writes), /Hidden unrelated chat/)
  await show()
  await propose.click()
  await editor.fill('Retry at most twice')
  await review.click()
  await section.locator('summary').click()
  assert.deepEqual(await section.locator('li').allTextContents(), ['Retry at most twice', proposal])
  await create.click()
  await section.waitFor({ state: 'hidden' })
  assert.equal(writes.length, 2)
  assert.equal(writes[1].id, undefined)
  assert.deepEqual(brief(p).decisions, ['Retry at most twice', proposal])
})

test('pending worker guidance requires an explicit choice against the same suggestion', async (t) => {
  const ui = await fixture(t)
  if (!ui) return
  const { show, button, section, editor, review, create, page, p, finding, writes } = ui
  const suggestion = 'Run the sandbox tests'
  finding.suggestedGuidance = suggestion
  await show()
  const pending = button('Review suggestion')
  const decline = button('Decline suggestion')
  const confirm = button('Confirm decline')
  const changed = {
    ...p,
    notes: [{ ...finding, suggestedGuidance: 'Changed proposal' }, ...p.notes.slice(1)],
  }
  const before = brief(p)
  await page.getByText('Suggested rule · Pending review').press('Enter')
  await page.getByText(suggestion, { exact: true }).waitFor()
  await pending.press('Enter')
  assert.equal(await editor.inputValue(), suggestion)
  await editor.fill('My proposed revision')
  await review.click()
  await show(changed)
  assert.ok(await create.isDisabled())
  assert.ok(await decline.isDisabled())
  await button('Cancel').click()
  await show()
  await pending.click()
  await decline.click()
  await show(changed)
  assert.ok(await confirm.isDisabled())
  await button('Go back').click()
  await button('Cancel').click()
  assert.deepEqual(writes, [])
  await show()
  await pending.click()
  await decline.click()
  await confirm.click()
  await section.waitFor({ state: 'hidden' })
  await show()
  assert.deepEqual(brief(p), before)
  assert.equal(await pending.count(), 0)
  assert.equal(writes.length, 1)
  assert.equal(writes[0].guidance.decline, true)
  assert.equal(writes[0].guidance.source.suggestedGuidance, suggestion)
  assert.equal(finding.suggestedGuidance, undefined)
})

test('edited suggestion records navigable version provenance until the precise finding is unavailable', async (t) => {
  const ui = await fixture(t)
  if (!ui) return
  const { show, button, section, editor, review, create, page, p, finding, writes } = ui
  finding.suggestedGuidance = 'Unapproved words'
  await show()
  await button('Review suggestion').click()
  await editor.fill('Approved words')
  await review.click()
  await section.getByText('Unapproved words', { exact: true }).waitFor()
  await section
    .getByRole('paragraph')
    .filter({ hasText: /^Approved words$/ })
    .waitFor()
  assert.ok(await section.evaluate((el) => el.scrollWidth <= el.clientWidth))
  assert.deepEqual(writes, [])
  await create.click()
  await section.waitFor({ state: 'hidden' })
  await show()
  assert.equal(finding.suggestedGuidance, undefined)
  assert.deepEqual(brief(p).decisions, ['Approved words', 'Verify payments'])
  const link = button('Open source finding · v2')
  await link.click()
  assert.deepEqual(await page.evaluate(() => window.opened), { kind: 'brief', id: finding.id })
  updateNote(p, { type: 'note', id: p.notes[0].id, expectedRevision: 1, text: 'Manual edit' })
  await show()
  assert.equal(await link.count(), 0)
  await page.getByText('History (1)').click()
  await link.waitFor()
  await show({ ...p, notes: [...p.notes, { ...finding }] })
  assert.equal(await link.count(), 0)
  await page.getByText('Source finding v2 unavailable · finding-id').waitFor()
  await show()
  await link.waitFor()
  const sourceRow = page.locator('.rd-box').filter({ has: button('Propose guidance') })
  await sourceRow.getByTitle('Edit note').click()
  await page.getByRole('textbox', { name: 'Edit finding' }).fill('Corrected finding')
  await button('Save').click()
  await page.getByRole('textbox', { name: 'Edit finding' }).waitFor({ state: 'hidden' })
  await show()
  assert.equal(await link.count(), 0)
  await page.getByText('Source finding v2 unavailable · finding-id').waitFor()
})

test('the finding editor warns before clearing a suggestion and blocks a stale edit', async (t) => {
  const ui = await fixture(t)
  if (!ui) return
  const { show, button, page, p, finding, writes } = ui
  finding.suggestedGuidance = 'Initial suggestion'
  await show()
  const row = page.locator('.rd-box').filter({ has: button('Review suggestion') })
  await row.getByTitle('Edit note').click()
  await page.getByText(/also clears its suggested rule/).waitFor()
  const input = page.getByRole('textbox', { name: 'Edit finding' })
  await input.fill('Correction')
  await show({ ...p, notes: [{ ...finding, suggestedGuidance: 'Replacement' }, ...p.notes.slice(1)] })
  assert.ok(await button('Save').isDisabled())
  assert.equal(await input.inputValue(), 'Correction')
  await button('Cancel').click()
  await show()
  await row.getByTitle('Edit note').click()
  await input.fill('Correction')
  await button('Save').click()
  await input.waitFor({ state: 'hidden' })
  assert.equal(writes.length, 1)
  assert.equal(writes[0].expectedSuggestion, 'Initial suggestion')
  assert.equal(finding.suggestedGuidance, undefined)
  assert.equal(finding.revision, 3)
})

test('jump cycles through unique pending rules by source and preserves the active review', async (t) => {
  const ui = await fixture(t)
  if (!ui) return
  const { show, page, p, button, editor, writes } = ui
  const first = { id: 'one', at: 2, text: 'Lookup failed', suggestedGuidance: 'Confirm retries' }
  const second = { ...first, id: 'two', text: 'Call timed out' }
  const duplicate = { ...first, id: 'duplicate' }
  const others = Array.from({ length: 16 }, (_, i) => ({
    id: 'ordinary-' + i,
    at: 3,
    text: 'Unrelated finding ' + i,
  }))
  p.notes = [
    duplicate,
    first,
    ...others,
    second,
    { ...duplicate },
    { ...first, id: 'withdrawn', withdrawn: true },
    { ...first, id: 'blank', suggestedGuidance: '  ' },
    { ...first, id: 'rule', decision: true },
  ]
  await show()
  const jump = (count) => button('Next rule (' + count + ') · Pending suggestions')
  const focused = async (source) => {
    const review = page.locator('button:focus')
    assert.equal(await review.innerText(), 'Review suggestion')
    assert.equal(
      await review.evaluate((el) => document.getElementById(el.getAttribute('aria-describedby')).textContent),
      source.text,
    )
    assert.equal(await review.evaluate((el) => el.closest('.rd-box').querySelector('details').open), true)
    const bounds = await review.boundingBox()
    assert.ok(bounds.y > 0 && bounds.y + bounds.height < page.viewportSize().height)
  }
  assert.equal(await button('Review suggestion').count(), 2)
  assert.ok(await page.locator('.rd-head').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await jump(2).press('Enter')
  await focused(first)
  await page.keyboard.press('Tab')
  await page.keyboard.press('Space')
  await focused(second)
  await page.keyboard.press('Enter')
  assert.equal(await editor.inputValue(), second.suggestedGuidance)
  assert.ok(await jump(2).isDisabled())
  await button('Cancel').click()
  await focused(second)
  await jump(2).click()
  await focused(first)

  await page.keyboard.press('Enter')
  await editor.fill('Keep this correction')
  await show({ ...p, notes: p.notes.filter((n) => n !== first) })
  assert.equal(await editor.inputValue(), 'Keep this correction')
  assert.ok(await jump(1).isDisabled())
  assert.ok(await button('Review guidance').isDisabled())
  await button('Cancel').click()
  assert.ok(await jump(1).evaluate((el) => el === document.activeElement))
  await page.keyboard.press('Enter')
  await focused(second)
  await page.keyboard.press('Enter')
  // A different tab resolves the current rule while its review is open.
  await show({ ...p, notes: [first, ...others, { ...second, suggestedGuidance: undefined }] })
  await button('Cancel').click()
  assert.ok(await jump(1).evaluate((el) => el === document.activeElement))
  await page.keyboard.press('Enter')
  await focused(first)
  await show({ ...p, notes: others })
  assert.equal(await page.getByRole('button', { name: /Next rule/ }).count(), 0)
  assert.deepEqual(writes, [])
})

test('a linked finding stays selected until a deliberate jump and editing disables jumps', async (t) => {
  const ui = await fixture(t)
  if (!ui) return
  const { page, p, finding, show, button, writes } = ui
  const other = { ...finding, id: 'second', text: 'Check two', suggestedGuidance: 'Rule two' }
  finding.suggestedGuidance = 'Rule one'
  p.notes = [finding, other]
  await show(p, finding.id)
  const row = page.locator('.rd-suggest').filter({ hasText: finding.text })
  assert.equal(await row.count(), 1)
  assert.equal(await page.locator('details[open]').count(), 0)
  const jump = button('Next rule (2) · Pending suggestions')
  await row.getByTitle('Edit note').click()
  assert.ok(await jump.isDisabled())
  await button('Cancel').click()
  await jump.press('Enter')
  await page.keyboard.press('Enter')
  assert.equal(await ui.editor.inputValue(), other.suggestedGuidance)
  assert.deepEqual(writes, [])
})
