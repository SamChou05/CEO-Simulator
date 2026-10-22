import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

const goal = 'Juniper rollout'
const steps = [{ id: 'ship', title: 'Verify release', worker: 'source', context: 'rawDraftMarker', deps: [] }]
const raw = JSON.stringify({ goal, steps })

function snapshot() {
  const p = makeProject('Release', '/fixture', 'main')
  // fork-point.mjs copies the marked item but not the planning task into
  // the new agent. A later completed response is the actual fork point.
  const plan = { id: 'draft', role: 'agent', text: raw, planningReply: true, at: 2 }
  const point = { id: 'answer', role: 'agent', text: 'Ready for review', completedReply: true, at: 4 }
  const digest = createHash('sha256').update(JSON.stringify(point.text)).digest('hex')
  p.workers = [
    { id: 'source', name: 'Planner', role: 'Engineer', skin: 1, codex: 'original', chat: [plan, point] },
    {
      id: 'child',
      name: 'Alternative',
      role: 'Engineer',
      skin: 2,
      codex: 'forked',
      forkPoint: { worker: 'source', item: point.id, turn: 'last', digest, at: 5 },
      chat: [
        plan,
        point,
        { id: 'example', role: 'user', text: '{"goal":"exampleInput","steps":[]}', at: 6 },
        {
          id: 'code',
          role: 'agent',
          text: '{"goal":"regularOutput","steps":[]}',
          completedReply: true,
          at: 7,
        },
      ],
    },
  ]
  p.tasks = [
    {
      id: 'plan',
      title: 'Draft release',
      worker: 'source',
      at: 1,
      status: 'cancelled',
      deps: [],
      planOnly: true,
      proposal: {
        id: 'proposal',
        message: plan.id,
        worker: 'source',
        attempt: 'attempt',
        goal,
        steps,
        at: 2,
        declinedAt: 3,
      },
    },
  ]
  p.issues = [
    {
      id: 'review',
      kind: 'review',
      worker: 'source',
      task: 'plan',
      title: 'Review release',
      proposalId: 'proposal',
      at: 2,
      closed: 'Declined',
    },
  ]
  return p
}

test('forked planner output stays out of Quick Open and Chat Find without hiding proposals or ordinary JSON', async (t) => {
  const browser = await chromium.launch().catch((error) => {
    if (!error.message.includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium')
  })
  if (!browser) return
  t.after(() => browser.close())
  const output = await workspaceBundle({ production: true })
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (route) => {
    const url = route.request().url()
    if (url === 'https://relay.invalid/')
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    if (!url.endsWith('/relay.svg')) errors.push(url)
    return route.abort()
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate(() => {
    window.EventSource = class {
      set onmessage(handler) {
        window.publish = (p) =>
          handler({ data: JSON.stringify({ online: true, signedIn: true, projects: [p] }) })
      }
      close() {}
    }
  })
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  await page.waitForFunction(() => !!window.publish)
  const project = snapshot()
  const publish = () => page.evaluate((p) => window.publish(p), project)
  await publish()
  await page.locator('header h1').waitFor()

  const quick = page.getByRole('combobox', { name: 'Search workspace' })
  const options = page.getByRole('dialog', { name: 'Quick search' }).getByRole('option')
  await page.keyboard.press('Control+k')
  await quick.fill('rawDraftMarker')
  await options
    .filter({ hasText: 'rawDraftMarker' })
    .or(page.getByText(/No matches\. Try/))
    .first()
    .waitFor()
  const rawHits = await options.allInnerTexts()
  await quick.fill(goal)
  await options.filter({ hasText: 'Declined' }).waitFor()
  const goalHits = await options.allInnerTexts()
  await quick.fill('exampleInput')
  await options.filter({ hasText: 'exampleInput' }).waitFor()
  await quick.fill('regularOutput')
  await options.filter({ hasText: 'regularOutput' }).click()

  const child = page.getByRole('dialog', { name: 'Thread with Alternative' })
  const find = page.getByRole('textbox', { name: 'Find in chat' })
  await child.getByRole('button', { name: 'Find in chat' }).click()
  for (const text of ['exampleInput', 'regularOutput']) {
    await find.fill(text)
    await child.getByText('1 of 1', { exact: true }).waitFor()
    assert.ok((await child.locator('.rd-find-hit').innerText()).includes(text))
  }
  await find.fill('rawDraftMarker')
  const childCount = await child.getByTitle('Matching items').innerText()
  assert.deepEqual(
    { rawHits, childCount, goals: goalHits.length },
    { rawHits: [], childCount: 'No matches', goals: 1 },
  )
  assert.match(goalHits[0], /Juniper rollout/)
  assert.equal(await child.getByText(raw, { exact: true }).isVisible(), false)
  await child.getByText('Original response', { exact: true }).click()
  await child.getByText(raw, { exact: true }).waitFor()
  await find.fill('rawDraft')
  await child.getByText('No matches', { exact: true }).waitFor()
  // A sync can mark an existing item without changing its ID or text.
  await find.fill('regularOutput')
  await child.getByText('1 of 1', { exact: true }).waitFor()
  const synced = project.workers[1].chat.at(-1)
  delete synced.completedReply
  synced.planningReply = true
  await publish()
  await child.getByText('No matches', { exact: true }).waitFor()
  assert.equal(await child.locator('.rd-find-hit').count(), 0)
  await find.press('Escape')
  await page.keyboard.press('Control+k')
  await quick.fill('Planner')
  await options.getByText('Planner', { exact: true }).click()
  const parent = page.getByRole('dialog', { name: 'Thread with Planner' })
  await parent.getByRole('button', { name: 'Find in chat' }).click()
  await find.fill(goal)
  await parent.locator('.rd-find-hit').getByText(goal, { exact: true }).waitFor()
  assert.equal(await parent.getByText(raw, { exact: true }).isVisible(), false)
  await parent.getByText('Original response', { exact: true }).click()
  await parent.getByText(raw, { exact: true }).waitFor()
  await find.fill('rawDraftMarker')
  await parent.getByText('No matches', { exact: true }).waitFor()
  assert.deepEqual(errors, [])
})
