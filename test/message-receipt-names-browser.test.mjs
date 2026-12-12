import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

test('message receipt distinguishes matching names without sending or changing the destination', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 650 })
  const sender = { id: 'api', name: 'QA', role: 'Developer', skin: 0, chat: [] }
  const to = { ...sender, id: 'web' }
  const handoff = {
    id: 'receipt',
    kind: 'handoff',
    from: sender.id,
    to: to.id,
    at: 1,
    createdByUser: true,
    text: 'Review changes',
    state: 'received',
    receivedAt: 2,
  }
  const show = (workers, changes = {}) => {
    const p = {
      id: 'project',
      name: 'Release',
      workers,
      tasks: [],
      notes: [],
      issues: [],
      events: [],
      messages: [{ ...handoff, ...changes }],
    }
    return page.evaluate((args) => window.show(args), [p, { kind: 'message', id: handoff.id }])
  }
  const identities = page.locator('.rd-identity')
  const events = () => page.evaluate(() => window.events.splice(0))
  const button = (name) => page.getByRole('button', { name, exact: true })

  await show([to, sender])
  assert.deepEqual(await identities.allTextContents(), ['QA (api)', 'QA (web)'])
  await page.getByText('You sent this on behalf of QA (api).').waitFor()
  await page.getByText(/QA \(web\) received this handoff/).waitFor()
  assert.deepEqual(await events(), [])
  await button('QA (api)').press('Enter')
  await button('QA (web)').click()
  assert.deepEqual(
    (await events()).map((e) => [e.kind, e.id]),
    [
      ['thread', 'api'],
      ['thread', 'web'],
    ],
  )
  await button('Record action').click()
  await page.getByRole('textbox', { name: 'What action did QA (web) take?' }).waitFor()
  await button('Cancel').click()

  await show([sender, { ...to, name: 'qa' }], { state: 'sent', receivedAt: undefined, defer: true })
  assert.deepEqual(await identities.allTextContents(), ['QA (api)', 'qa (web)'])
  await page.getByText(/qa \(web\) will get this/).waitFor()
  await show([{ ...sender, archived: true }, to])
  assert.deepEqual(await identities.allTextContents(), ['QA (api)', 'QA (web)'])
  await show([sender, { ...to, name: 'Kai' }])
  assert.deepEqual(await identities.allTextContents(), ['QA', 'Kai'])
  await show([to])
  assert.deepEqual(await identities.allTextContents(), ['QA'])
  await show([to], { from: undefined, createdByUser: false })
  await page.getByText('You', { exact: true }).waitFor()
  assert.deepEqual(await events(), [])
  assert.deepEqual(errors, [])
})
