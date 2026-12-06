// Isolated offline Chromium with synthetic snapshots and captured actions.
import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

test('review a shorter handoff and copy one current decision without changing other fields or sending', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 568 })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  const report = '  Added checkout. 👩🏽‍💻\n' + 'Trace line 12\n'.repeat(90) + 'Check tax rounding.  '
  const task = {
    id: 'checkout',
    worker: 'a',
    title: 'Billing',
    result: report,
    files: 'src/billing.ts',
    status: 'completed',
  }
  const decision = {
    id: 'private-record-id',
    decision: true,
    revision: 2,
    at: 5,
    text: 'Round line totals only.',
    history: [{ revision: 1, text: 'Prior version' }],
  }
  const p = {
    id: 'shop',
    name: 'Shop',
    workers: [
      { id: 'a', name: 'Ari', chat: [{ text: 'Private conversation' }] },
      { id: 'b', name: 'Bea' },
    ],
    tasks: [task],
    messages: [],
    issues: [],
    notes: [
      decision,
      { id: 'finding', text: 'Private note' },
      { ...decision, id: 'withdrawn', text: 'Withdrawn rule', withdrawn: true },
      { ...decision, id: 'broken', text: 'Malformed rule', revision: 0 },
      { ...decision, id: 'duplicate', text: 'Ambiguous rule' },
      { id: 'duplicate', text: 'Duplicate ID' },
    ],
  }
  const panel = { kind: 'message', tab: 'handoff', worker: 'a', source: 'b', task: task.id }
  const show = () => page.evaluate(([p, panel]) => window.show([p, panel, { projects: [p] }]), [p, panel])
  const button = (name) => page.getByRole('button', { name, exact: true })
  const field = (name) => page.getByRole('textbox', { name, exact: true })
  const events = () => page.evaluate(() => window.events)
  const result = field('Result')
  const preview = page.getByRole('region', { name: 'Recipient preview' })
  const tools = page.locator('.draft-context')
  await show()
  await button('Shorten').press('Enter')
  const excerpt = await tools.locator('.rd-copy').textContent()
  assert.match(excerpt, /^Added checkout. 👩🏽‍💻\n[\s\S]*\[… middle omitted …\][\s\S]*Check tax rounding\.$/)
  assert.ok(excerpt.length < report.length * 0.75)
  await tools
    .getByText(Array.from(report.trim()).length + ' → ' + Array.from(excerpt).length + ' characters')
    .waitFor()
  assert.equal(await result.inputValue(), report)
  await page.keyboard.press('Escape')
  assert.equal(await button('Shorten').getAttribute('aria-expanded'), 'false')
  await button('Shorten').click()
  await button('Use excerpt').press('Enter')
  assert.equal(await result.inputValue(), excerpt)
  await button('Templates').click()
  assert.ok(await button('Save draft').isDisabled())
  await button('Templates').click()
  await field('Remaining work').fill('Run checks.')
  const timing = page.getByRole('checkbox', { name: /Deliver with next assignment/ })
  await timing.check()
  await button('Decisions').click()
  const select = page.getByRole('combobox', { name: 'Project decision' })
  assert.equal(await select.locator('option').count(), 2)
  await select.selectOption(decision.id)
  assert.doesNotMatch(await tools.innerText(), /Prior version|Private|Withdrawn|Malformed|Ambiguous/)
  assert.ok(await tools.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  assert.equal(await result.inputValue(), excerpt)

  decision.revision++
  decision.text = 'Round at the invoice level.'
  await show()
  assert.ok(await button('Insert decision').isDisabled())
  await tools.getByText(/Decision changed/).waitFor()
  await select.selectOption(decision.id)
  const quote = '[Project decision · v3]\n' + decision.text
  assert.equal(await tools.locator('.rd-copy').textContent(), quote)
  await button('Insert decision').press('Enter')
  const body = excerpt + '\n\n' + quote
  assert.equal(await result.inputValue(), body)
  await button('Decisions').click()
  await select.selectOption(decision.id)
  assert.ok(await button('Insert decision').isDisabled())
  await button('Undo').click()
  assert.equal(await result.inputValue(), excerpt)
  await button('Undo').click()
  assert.equal(await result.inputValue(), report)
  await button('Shorten').click()
  await button('Use excerpt').click()
  await button('Decisions').click()
  await select.selectOption(decision.id)
  await button('Insert decision').click()
  await button('Preview').click()
  assert.deepEqual(await preview.locator('.rd-copy').allTextContents(), [body, task.files, 'Run checks.'])
  decision.withdrawn = true
  await show()
  await page
    .getByRole('alert')
    .filter({ hasText: /Check the copied v3/ })
    .waitFor()
  await button('Edit').click()
  await page
    .getByRole('alert')
    .filter({ hasText: /Check the copied v3/ })
    .waitFor()
  await button('Undo').click()
  assert.equal(await result.inputValue(), excerpt)
  assert.ok(await timing.isChecked())
  assert.equal(await field('Relevant files').inputValue(), task.files)
  assert.equal(await field('Remaining work').inputValue(), 'Run checks.')
  assert.deepEqual(await events(), [])

  decision.withdrawn = false
  await show()
  await button('Decisions').click()
  await select.selectOption(decision.id)
  await button('Insert decision').click()
  await result.fill(body + '\nReviewed.')
  assert.equal(await button('Undo').count(), 0)
  await button('Send handoff').click()
  const actions = (await events()).filter((event) => event.type)
  assert.equal(actions.length, 1)
  const { key, ...data } = actions[0].data
  assert.deepEqual(data, {
    exactAddress: true,
    from: 'a',
    to: 'b',
    task: task.id,
    kind: 'handoff',
    defer: true,
    files: task.files,
    remaining: 'Run checks.',
    text: body + '\nReviewed.',
  })
  assert.deepEqual(errors, [])
})

test('find older guidance beyond the recent brief, without submitting a search or cutting quoted text', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const rule = 'Do not remove this clause. '.repeat(30) + 'Use the invoice currency.'
  const p = {
    id: 'shop',
    name: 'Shop',
    workers: [
      { id: 'a', name: 'Ari' },
      { id: 'b', name: 'Bea' },
    ],
    tasks: [],
    issues: [],
    messages: [],
    notes: [
      ...Array.from({ length: 11 }, (_, i) => ({
        id: 'n' + i,
        at: i,
        text: 'Recent decision ' + i,
        decision: true,
      })),
      { id: 'legacy', at: 0, decision: true, text: rule },
    ],
  }
  await page.evaluate(
    (p) => window.show([p, { kind: 'message', worker: 'a', source: 'b' }, { projects: [p] }]),
    p,
  )
  const button = (name) => page.getByRole('button', { name, exact: true })
  const text = page.getByRole('textbox', { name: 'Message', exact: true })
  const draft = 'Review this order.'
  await text.fill(draft)
  await button('Decisions').click()
  const search = page.getByRole('searchbox', { name: 'Filter decisions' })
  await search.fill('INVOICE')
  await search.press('Enter')
  const select = page.getByRole('combobox', { name: 'Project decision' })
  assert.equal(await select.locator('option').count(), 2)
  await select.selectOption('legacy')
  await button('Insert decision').click()
  assert.equal(await text.inputValue(), draft + '\n\n[Project decision · v1]\n' + rule)
  assert.equal(await button('Shorten').count(), 0)
  await button('Undo').click()
  assert.equal(await text.inputValue(), draft)
  await text.fill('A'.repeat(1000))
  assert.equal(await button('Shorten').count(), 0)
  assert.deepEqual(await page.evaluate(() => window.events), [])
  assert.deepEqual(errors, [])
})
