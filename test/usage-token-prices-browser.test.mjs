import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

test('opt-in project prices use only reported token categories and never change usage or limits', async (t) => {
  const breakdown = {
    inputTokens: 800000,
    cachedInputTokens: 500000,
    outputTokens: 200000,
    reasoningTokens: 50000,
  }
  const meter = { worker: 'a', active: false, turns: 2, tokens: 1000000, breakdown, elapsedMs: 44000 }
  const app = await chatProject(t, ({ p }) => {
    p.usage = {
      limitRevision: 0,
      limits: { turns: 0, peer: 0, concurrent: 3 },
      roots: [],
      waits: [],
      workers: [meter],
    }
    // An attempt is already included in the worker's cumulative report.
    p.tasks.push({
      id: 'one',
      title: 'Review',
      worker: 'a',
      at: 1,
      deps: [],
      status: 'completed',
      attempts: [
        {
          id: 'first',
          worker: 'a',
          turn: 'one',
          status: 'completed',
          startedAt: 1,
          meter: { tokens: meter.tokens, breakdown },
        },
      ],
    })
  })
  if (!app) return
  const { page, button, p, publish, actions, errors } = app
  const open = async () => {
    await button('Project tools').press('Enter')
    await button('Usage').press('Enter')
    await page.getByRole('heading', { name: 'Usage & limits' }).waitFor()
  }
  const panel = page.getByRole('region', { name: 'Token pricing' })
  const field = (name) => panel.getByRole('spinbutton', { name, exact: true })
  const amounts = () => panel.locator('dd').allTextContents()
  const fits = async () => assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await open()
  await button('Set token prices').waitFor()
  assert.deepEqual(await amounts(), [])
  await button('Set token prices').press('Enter')
  assert.match(await panel.innerText(), /USD per million tokens/)
  assert.deepEqual(await panel.getByRole('spinbutton').evaluateAll((inputs) => inputs.map((i) => i.value)), [
    '',
    '',
    '',
  ])
  assert.ok(await field('Uncached input').evaluate((e) => document.activeElement === e))
  await field('Uncached input').fill('2')
  await field('Cached input').fill('-1')
  await button('Save prices').click()
  assert.ok(await field('Cached input').evaluate((e) => e.validity.rangeUnderflow))
  await field('Cached input').fill('0.5')
  await button('Save prices').click()
  assert.ok(await field('Output').evaluate((e) => e.validity.valueMissing))
  await field('Output').fill('8')
  await field('Output').press('Enter')
  await button('Edit prices').waitFor()
  assert.deepEqual(await amounts(), ['$2.45', '$0.75'])
  assert.doesNotMatch(await panel.innerText(), /Partial/)
  assert.equal(await page.locator('.usage-stats dd').last().textContent(), '1,000,000')
  await fits()

  await page.locator('.usage-heading').getByRole('button', { name: 'Close' }).click()
  await open()
  await button('Edit prices').press('Enter')
  assert.equal(await field('Cached input').inputValue(), '0.5')
  await field('Output').fill('10')
  await page.setViewportSize({ width: 320, height: 740 })
  await fits()
  p.usage.workers.push({ worker: 's', active: false, turns: 1, elapsedMs: 50, tokens: 200 })
  await publish()
  await page.getByText('1,000,200', { exact: true }).waitFor()
  assert.equal(await field('Output').inputValue(), '10')
  await panel.getByRole('button', { name: 'Cancel' }).click()
  assert.match(await panel.innerText(), /Partial estimate.*1,000,000 of 1,000,200 reported tokens priced/)
  assert.deepEqual(await amounts(), ['$2.45', '$0.75'])
  await fits()
  p.usage.workers.pop()
  meter.partial = true
  await publish()
  await panel.getByText(/Based on reported/).waitFor()
  assert.match(await panel.innerText(), /Partial estimate/)
  delete meter.partial
  meter.breakdown = { ...breakdown, cachedInputTokens: 800001 }
  await publish()
  await panel.getByText(/savings unknown/).waitFor()
  assert.deepEqual(await amounts(), [])
  delete meter.breakdown
  delete meter.tokens
  await publish()
  await page.locator('.usage-stats').getByText('Unknown').waitFor()
  assert.deepEqual(await amounts(), [])
  meter.tokens = 1
  meter.breakdown = { inputTokens: 1, cachedInputTokens: 1, outputTokens: 0, reasoningTokens: 0 }
  await publish()
  await panel.locator('dl').waitFor()
  assert.deepEqual(await amounts(), ['< $0.0001', '< $0.0001'])
  await button('Edit prices').click()
  await field('Cached input').fill('0')
  await button('Save prices').click()
  assert.deepEqual(await amounts(), ['$0.00', '< $0.0001'])
  await button('Edit prices').click()
  await field('Cached input').fill('3')
  await button('Save prices').click()
  assert.match(await panel.innerText(), /Estimated extra cache cost/)
  meter.tokens = 0
  meter.breakdown = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0 }
  await publish()
  await panel.getByText('Estimated cache savings').waitFor()
  assert.deepEqual(await amounts(), ['$0.00', '$0.00'])
  await button('Edit prices').click()
  await button('Clear prices').click()
  await button('Set token prices').waitFor()
  assert.deepEqual(await amounts(), [])
  assert.equal(await page.evaluate((id) => localStorage.getItem('relay:tokenPrices:' + id), p.id), null)
  p.demo = true
  await publish()
  await page.getByText(/Demo tasks use simulated slots/).waitFor()
  assert.equal(await panel.count(), 0)
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})
