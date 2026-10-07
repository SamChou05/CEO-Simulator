import assert from 'node:assert/strict'
import test from 'node:test'
import { makeProject } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'

test('goal usage is opt-in and follows the whole assignment across refreshed snapshots', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 640 })
  await page.locator('.shade').evaluate((el) => (el.className = 'shade panel-task'))
  const p = makeProject('Docs', '/fixture', 'main')
  p.workers = ['lead', 'editor'].map((id, skin) => ({
    id,
    name: 'Sky',
    role: 'Engineer',
    skin,
    chat: [],
    lead: !skin,
  }))
  const run = (id, worker, meter) => ({
    id,
    worker,
    turn: 'turn-' + id,
    cwd: p.cwd,
    status: 'completed',
    startedAt: 10,
    endedAt: 20,
    meter,
  })
  const root = {
    id: 'docs',
    title: 'Publish release notes',
    worker: 'lead',
    status: 'completed',
    at: 1,
    deps: [],
    attempts: [run('first', 'lead')],
  }
  const child = {
    ...root,
    id: 'delegate',
    title: 'Edit ' + 'a'.repeat(70),
    worker: 'editor',
    parent: root.id,
    attempts: [run('child', 'editor')],
  }
  p.tasks = [
    root,
    child,
    { ...root, id: 'other', title: 'Other goal', attempts: [run('other', 'lead', { tokens: 999 })] },
  ]
  const show = (id = child.id) =>
    page.evaluate(([p, id]) => window.show([p, { kind: 'task', id }, { projects: [p] }]), [p, id])
  const toggle = page.locator('summary').filter({ hasText: 'Goal token usage' })
  const usage = page.getByRole('region', { name: 'Goal token usage' })
  await show()
  assert.equal(await page.locator('[aria-label="Goal token usage"]').count(), 0)
  await toggle.press('Enter')
  await usage.waitFor()
  assert.match(await usage.innerText(), /Whole goal.*Publish release notes.*Tokens unknown/s)
  const mix = usage.getByRole('region', { name: 'Token breakdown' })
  assert.equal(await mix.count(), 0)

  root.attempts[0].meter = {
    tokens: 50,
    breakdown: { inputTokens: 40, cachedInputTokens: 20, outputTokens: 10, reasoningTokens: 3 },
  }
  await show()
  assert.match(await usage.innerText(), /50 reported tokens \(partial\)/)
  assert.match(await mix.innerText(), /40.*20 cached.*10.*3 reasoning/s)

  child.attempts[0].meter = { tokens: 0 }
  p.messages = [
    {
      id: 'peer',
      text: 'Private message',
      kind: 'message',
      state: 'acted',
      from: 'lead',
      to: 'editor',
      at: 2,
      usageRoot: 'task:docs',
      attempts: [run('message', 'editor', { tokens: 7 })],
    },
  ]
  await show()
  assert.match(await usage.innerText(), /57 reported tokens \(partial\).*Lifetime start count unavailable/s)
  p.usage = { roots: [{ root: 'task:docs', total: 3 }], workers: [], waits: [] }
  await show()
  const text = await usage.innerText()
  assert.match(text, /57 reported tokens/)
  assert.match(text, /50 of 57 reported tokens/)
  assert.doesNotMatch(text, /999|Other goal|Private message|partial/i)
  const rows = usage.getByRole('listitem')
  assert.equal(await rows.count(), 3)
  assert.match(await rows.first().innerText(), /Account unknown/)
  assert.match(
    await rows.filter({ hasText: 'Publish release notes' }).innerText(),
    /Sky \(lead\).*50 tokens/s,
  )
  assert.match(await rows.filter({ hasText: child.title }).innerText(), /Sky \(editor\).*0 tokens/s)
  assert.match(await rows.filter({ hasText: 'Message' }).innerText(), /Sky \(editor\).*7 tokens/s)
  assert.ok(
    await usage.evaluate((el) =>
      [el, ...el.querySelectorAll('li,dl')].every(
        (node) =>
          node.scrollWidth <= node.clientWidth + 1 && node.getBoundingClientRect().right <= innerWidth + 1,
      ),
    ),
  )
  for (let i = 1; i <= 3; i++) root.attempts.push(run('retry-' + i, 'lead', { tokens: 1 }))
  p.usage.roots[0].total = 6
  await show()
  assert.equal(await rows.count(), 5)
  await usage.getByRole('button', { name: /Show more attempts/ }).press('Enter')
  assert.equal(await rows.count(), 6)
  await toggle.press('Space')
  await page.locator('[aria-label="Goal token usage"]').waitFor({ state: 'detached' })
  await show(root.id)
  await toggle.press('Enter')
  await usage.waitFor()
  assert.match(await usage.innerText(), /60 reported tokens/)
  assert.equal(await rows.count(), 5)
  delete child.attempts[0].turn
  p.tasks[2].attempts[0].id = 'message'
  await show(root.id)
  assert.match(await usage.innerText(), /53 reported tokens \(partial\).*1 unconfirmed · 1 ambiguous/s)
  assert.equal(await mix.getByText(/50 of 53/).count(), 1)
  p.demo = true
  await show(root.id)
  assert.equal(await toggle.count(), 0)
  assert.deepEqual(await page.evaluate(() => window.events), [])
  assert.deepEqual(errors, [])
})
