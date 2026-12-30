import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { button, poll } from './helpers/loopback-host.mjs'
import { relayServer } from './helpers/relay-server.mjs'

const notes = 'Confirm delivery windows and call the floor lead.\n'.repeat(118)
const plans = ['Park', 'Studio'].map((name) => notes + 'Prepare ' + name + ' on Friday.\n' + notes)
const answer = Array.from(
  { length: 58 },
  (_, i) =>
    'Venue ' +
    (i + 1) +
    ' needs an additional volunteer before the opening. Review arrival times and staffing.',
).join('\n')

// The production shell, documents, save checks and review are real. Intercept only the reply.
test('keyboard review reads a long answer, resumes at the cited passage and applies only the chosen edit', async (t) => {
  const relay = relayServer('review-keys', { built: true })
  let browser
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 840, height: 560 } })
  page.setDefaultTimeout(5500)
  const calls = []
  await page.route('**/*', async (route) => {
    const req = route.request()
    if (!req.url().startsWith(url + '/')) return route.abort()
    if (req.url() !== url + '/api/desks/pane-assist') return route.continue()
    const body = req.postDataJSON()
    calls.push(body)
    const { panes } = body
    await route.fulfill({
      json: {
        result: {
          answer,
          citations: panes.map(({ tab, revision, text }) => ({
            tab,
            revision,
            quote: text.slice(notes.length).split('\n')[0],
          })),
          edits: panes.map(({ tab, revision, text }) => ({
            tab,
            revision,
            before: text,
            after: text.replace('Friday', 'Monday'),
          })),
          commands: [],
        },
      },
    })
  })
  const pane = (n) => page.getByRole('region', { name: 'Pane ' + n, exact: true })
  const doc = (n) => pane(n).getByLabel('Document text', { exact: true })
  const saved = () => page.locator('.pane-saving').waitFor({ state: 'hidden' })
  const dialog = page.getByRole('dialog', { name: 'Ask across panes' })
  await page.goto(url + '/#personal')
  await button(page, 'Open panes').click()
  await button(pane(1), 'Split right').click()
  for (const n of [1, 2]) {
    await button(pane(n), 'Open tab').click()
    await button(pane(n), 'Document').click()
    await doc(n).fill(plans[n - 1])
    await saved()
  }
  await button(page, 'Ask across panes').press('Enter')
  const input = dialog.getByRole('textbox')
  await input.fill('Compare the plans and move both preparations to Monday.')
  const key = (key) => page.keyboard.press(key)
  const focused = (control) => control.evaluate((el) => el === document.activeElement)
  async function tabTo(control, reverse = false) {
    for (let i = 0; i < 12 && !(await focused(control)); i++) await key(reverse ? 'Shift+Tab' : 'Tab')
    assert.ok(await focused(control), 'Expected keyboard focus on ' + control)
  }
  const body = dialog.locator('.pr-body')
  const citations = dialog.getByRole('region', { name: 'Citations' }).getByRole('button')
  const choice = (n) =>
    dialog.getByRole('checkbox', { name: 'Update Pane ' + n + ' · Document', exact: true })
  const apply = button(dialog, 'Apply selected')
  await tabTo(dialog.getByRole('checkbox', { name: 'All panes' }))
  await key('Space')
  await tabTo(input, true)
  await key('Control+Enter')
  await dialog.locator('.pr-answer').waitFor()
  assert.ok(await focused(body))
  assert.equal(await body.evaluate((el) => el.scrollTop), 0)
  await key('PageDown')
  await poll(
    () => body.evaluate((el) => el.scrollTop > 0),
    'read the next page without tabbing past the answer',
  )
  await key('Tab')
  assert.ok(await focused(citations.first()))
  await key('Tab')
  assert.ok(await focused(citations.last()))
  await key('Tab')
  assert.ok(await focused(choice(1)))
  for (const label of ['Before', 'After']) {
    await key('Tab')
    assert.ok(await focused(dialog.getByRole('group', { name: label }).first()))
  }
  await key('Tab')
  assert.ok(await focused(choice(2)))
  await key('Space')
  assert.ok(await choice(2).isChecked())
  assert.ok(!(await choice(1).isChecked()))
  await tabTo(citations.last(), true)
  await key('Enter')
  const resume = button(page, 'Resume review')
  await resume.waitFor()
  await poll(
    () =>
      doc(2).evaluate(
        (el) => el.value.slice(el.selectionStart, el.selectionEnd) === 'Prepare Studio on Friday.',
      ),
    'show exact citation',
  )
  await tabTo(resume)
  await key('Enter')
  await dialog.waitFor()
  assert.ok(
    await citations.last().evaluate((el) => {
      const r = el.getBoundingClientRect()
      return (
        el === document.activeElement &&
        el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
      )
    }),
  )
  assert.ok(await choice(2).isChecked())
  assert.ok(!(await choice(1).isChecked()))
  await tabTo(apply)
  await key('Enter')
  await dialog.waitFor({ state: 'hidden' })
  await saved()
  assert.equal(await doc(1).inputValue(), plans[0])
  assert.equal(await doc(2).inputValue(), plans[1].replace('Friday', 'Monday'))
  assert.equal(calls.length, 1)
})
