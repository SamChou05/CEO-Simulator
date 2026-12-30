import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { chromium } from 'playwright'
import { button } from './helpers/loopback-host.mjs'
import { relayServer } from './helpers/relay-server.mjs'

async function examples(t) {
  const relay = relayServer('report-examples', { built: true })
  const browser = await chromium.launch()
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  const space = 'custom-' + randomUUID()
  const post = async (body, path = 'automations', status = 200) => {
    const response = await fetch(url + '/api/desks/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({ space, ...body }),
    })
    const { result, error } = await response.json()
    assert.equal(response.status, status, error)
    return result
  }
  const routine = {
    name: 'Weekly reports',
    instructions: 'Summarize progress.',
    fields: ['Client', 'Figures'],
  }
  await post({ action: 'create', routine }, 'routines')
  const save = async (client, count) => {
    const id = randomUUID()
    const entry = {
      id,
      title: 'Progress report',
      inputs: [client, count + ' proofs'],
      output: client + ' received ' + count + ' proofs.',
    }
    await post({ action: 'save', revision: 1, entry }, 'routines')
    return id
  }
  const privateId = await save('Not learned', 70)
  await post({ action: 'learning', enabled: true })
  const old = await save('Fern', 21)
  await save('Other', 13)
  await save('East', 33)
  const recent = await save('Fern', 42)
  const current = await post({ action: 'inspect' })
  assert.deepEqual(current.suggestion.exampleIds, [recent, old])
  const page = await browser.newPage({ viewport: { width: 840, height: 560 } })
  page.setDefaultTimeout(6500)
  const requests = []
  await page.route('**/api/desks/automations', (route) => {
    requests.push(route.request().postDataJSON())
    return route.continue()
  })
  await page.addInitScript((id) => sessionStorage.setItem('relay:desk', id), space)
  await page.goto(url)
  await button(page, 'Automations').click()
  const suggestion = page.getByRole('region', { name: 'Suggested routine' })
  await suggestion.waitFor()
  return { page, post, requests, suggestion, old, recent, privateId, routine, space }
}

test('a suggestion distinguishes same-title reports and opens the exact example outside the visible three', async (t) => {
  const { page, requests, suggestion, old, recent, post } = await examples(t)
  const labels = await suggestion.locator('li').allInnerTexts()
  assert.equal(new Set(labels).size, 2, 'identically titled reports need distinct labels')
  const inputs = page.getByRole('textbox', { name: 'Fresh Figures' })
  await inputs.fill('Draft next week · 64')
  const links = suggestion.locator('li button')
  const report = page.getByRole('dialog', { name: 'Saved example' })
  for (const [i, total] of [42, 21].entries()) {
    await links.nth(i).press('Enter')
    await report.getByText('Fern received ' + total + ' proofs.', { exact: true }).waitFor()
    assert.equal(
      await report
        .locator('dd')
        .allInnerTexts()
        .then((xs) => xs.join('|')),
      'Fern|' + total + ' proofs',
    )
    assert.doesNotMatch(await report.innerText(), /Other|East|Not learned|Draft next/)
    await page.keyboard.press('Escape')
    await report.waitFor({ state: 'hidden' })
    assert.ok(await links.nth(i).evaluate((el) => el === document.activeElement))
  }
  assert.equal(await inputs.inputValue(), 'Draft next week · 64')
  const learning = page.getByRole('region', { name: 'Learning', exact: true })
  await button(learning, 'Show all 4 examples').click()
  const row = learning.locator('details').filter({ hasText: labels[1] })
  await row.locator('summary').click()
  await button(row, 'View saved report').click()
  await report.getByText('Fern received 21 proofs.').waitFor()
  await button(report, 'Close example').click()
  await row.getByRole('textbox').fill('Mention outstanding proofs first.')
  await button(row, 'Save correction').click()
  await button(row, 'Save correction').and(page.locator(':disabled')).waitFor()
  const state = await post({ action: 'inspect' })
  assert.deepEqual(
    state.learning.observations.filter((o) => o.correction).map((o) => o.id),
    [old],
  )
  assert.deepEqual(
    requests.filter((r) => r.action === 'example').map((r) => r.id),
    [recent, old, old],
  )
  assert.deepEqual(
    requests.filter((r) => !['example', 'inspect'].includes(r.action)).map((r) => r.action),
    ['correct'],
  )
})

test('forgotten examples disappear from an open review without losing the new draft or the original report', async (t) => {
  const { page, post, suggestion, privateId, old, routine } = await examples(t)
  const example = { action: 'example', id: old }
  await post({ ...example, id: privateId }, 'automations', 404)
  const other = 'custom-' + randomUUID()
  await post({ space: other, action: 'create', routine: { ...routine, name: 'Another client' } }, 'routines')
  await post({ ...example, space: other }, 'automations', 404)
  const notes = page.getByRole('textbox', { name: 'Fresh Figures' })
  await notes.fill('Keep current draft')
  await suggestion.locator('li button').last().click()
  const report = page.getByRole('dialog', { name: 'Saved example' })
  await report.getByText('Fern received 21 proofs.').waitFor()
  await post({ action: 'forget', id: old })
  await report.getByText(/no longer available/).waitFor()
  assert.doesNotMatch(await report.innerText(), /Fern|21 proofs/)
  await post(example, 'automations', 404)
  await button(report, 'Close example').click()
  assert.equal(await notes.inputValue(), 'Keep current draft')
  assert.ok(
    await page
      .getByRole('heading', { name: 'Learning', exact: true })
      .evaluate((el) => el === document.activeElement),
  )
  const saved = await post({ action: 'inspect' }, 'routines')
  assert.ok(saved.entries.some((entry) => entry.id === old))
})

test('retrying a failed example read uses the original labels after the routine changes', async (t) => {
  const { page, post, suggestion, routine, old } = await examples(t)
  const link = suggestion.locator('li button').last()
  const report = page.getByRole('dialog', { name: 'Saved example' })
  let reads = 0
  await page.route('**/api/desks/automations', (route) => {
    const body = route.request().postDataJSON()
    if (body.action === 'example' && ++reads === 1)
      return route.fulfill({ status: 503, json: { error: 'Read interrupted.' } })
    return route.fallback()
  })
  await link.click()
  await report.getByText('Read interrupted.').waitFor()
  await post(
    {
      action: 'revise',
      revision: 1,
      plan: {
        routine: { ...routine, fields: ['New quantities', 'Customer'] },
        sources: [1, 0],
        accent: 'default',
        layout: 'columns',
      },
    },
    'routines',
  )
  await button(report, 'Try again').press('Enter')
  await report.getByText('Fern received 21 proofs.').waitFor()
  assert.deepEqual(await report.locator('dt').allTextContents(), ['Client', 'Figures'])
  assert.deepEqual(await report.locator('dd').allTextContents(), ['Fern', '21 proofs'])
  assert.equal(reads, 2)
  const response = await post({ action: 'example', id: old })
  assert.deepEqual(Object.keys(response).sort(), ['fields', 'id', 'inputs', 'output', 'revision'])
})
