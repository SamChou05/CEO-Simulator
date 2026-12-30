import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const origin = 'http://linked-conversation.test'
const ids = Array.from({ length: 8 }, (_, i) => `10000000-0000-4000-8000-${String(i).padStart(12, '0')}`)
const record = (index, title, extra = {}) => ({
  id: ids[index],
  revision: 1,
  kind: 'task',
  title,
  body: '',
  date: '',
  owner: '',
  status: '',
  links: [],
  ...extra,
})
const view = { name: 'Launch calendar', kinds: ['task'], layout: 'timeline' }
const plan = record(1, 'Launch plan', {
  kind: 'plan',
  body: 'Review dependencies before launch.',
  links: [ids[2], ids[4]],
  source: { file: 'Launch private.txt', row: 1, text: 'Sensitive unselected input' },
})
const task = record(2, 'Partner handoff', { body: 'Handoff on Monday.', links: [ids[1]] })
const update = record(3, 'Launch update', { kind: 'update', body: 'Saved wording before the announcement.' })
const project = {
  id: ids[0],
  name: 'Launch',
  revision: 1,
  views: [view],
  items: [plan, task, update, record(4, 'Excluded note', { body: 'Excluded draft details' })],
}
const updateBody = 'Confirm the handoff before sending the announcement.'
const changes = [
  { id: task.id, revision: 1, patch: { date: '2026-12-30' }, reason: 'Move the handoff.' },
  { id: update.id, revision: 1, patch: { body: updateBody }, reason: 'Clarify the announcement.' },
]
const views = [{ ...view, labels: { owner: 'Lead' } }]
const result = {
  answer: 'The handoff affects the launch update.',
  citations: [task, update].map(({ id, revision, body }) => ({ id, revision, quote: body })),
  changes,
  views,
}

async function fixture(t, browser, replies, initial = project) {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const { outputFiles } = await build({
    absWorkingDir: root,
    bundle: true,
    write: false,
    format: 'iife',
    outdir: 'memory',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    stdin: {
      loader: 'tsx',
      resolveDir: root,
      contents: `
        import { createRoot } from 'react-dom/client'
        import Conversation from './src/linked/Conversation'
        const root = createRoot(document.getElementById('root'))
        window.approvals = []
        window.reveals = []
        window.renderLinked = (changes = {}) => {
          Object.assign(window.linkedFixture, changes)
          const { project, dirtyIds, visible } = window.linkedFixture
          root.render(visible ? <Conversation
            project={project}
            latest={async () => {
              if (window.storageFailed) throw new Error('Cannot read the saved project.')
              return window.linkedFixture.project
            }}
            dirtyIds={dirtyIds}
            reveal={id => window.reveals.push(id)}
            approve={async (...args) => {
              window.approvals.push(args)
              const [, changes, views] = args
              const next = {
                ...project,
                revision: project.revision + 1,
                views: views ?? project.views,
                items: project.items.map(item => {
                  const change = changes.find(change => change.id === item.id)
                  return change ? { ...item, ...change.patch, revision: item.revision + 1 } : item
                }),
              }
              window.renderLinked({ project: next })
            }}
          /> : null)
        }
        window.renderLinked()
      `,
    },
  })
  const context = await browser.newContext({ viewport: { width: 1320, height: 900 } })
  const requests = []
  const errors = []
  context.on('weberror', (error) => errors.push(error.error().message))
  t.after(async () => {
    await context.close()
    assert.deepEqual(errors, [])
  })
  await context.route('**/*', (route) => {
    switch (route.request().url()) {
      case origin + '/':
        return route.fulfill({
          contentType: 'text/html',
          body: `
          <div id="root"></div><link rel="stylesheet" href="/style.css">
          <script>window.linkedFixture = ${JSON.stringify({ project: initial, dirtyIds: [], visible: true })}</script>
          <script src="/app.js"></script>`,
        })
      case origin + '/app.js':
        return route.fulfill({
          contentType: 'text/javascript',
          body: outputFiles.find((file) => file.path.endsWith('.js')).text,
        })
      case origin + '/style.css':
        return route.fulfill({
          contentType: 'text/css',
          body: outputFiles.find((file) => file.path.endsWith('.css')).text,
        })
      case origin + '/api/desks/linked-assist': {
        const reply = replies[requests.length]
        requests.push(route.request().postDataJSON())
        return route.fulfill({ json: { result: reply } })
      }
      default:
        return route.abort()
    }
  })
  const page = await context.newPage()
  page.setDefaultTimeout(6_000)
  await page.goto(origin)
  return { page, requests }
}

const button = (page, name) => page.getByRole('button', { name, exact: typeof name === 'string' })
const checkbox = (page, name) => page.getByRole('checkbox', { name, exact: true })
const request = (page) => page.getByRole('textbox', { name: 'Ask about this workspace', exact: true })
const include = (page, title) => checkbox(page, 'Include ' + title)
const approve = (page, title) => checkbox(page, 'Apply changes to ' + title)
const withoutSource = ({ source, ...item }) => item

test('linked workspace conversation in offline Chromium', async (t) => {
  const browser = await chromium.launch()
  t.after(() => browser.close())

  await t.test(
    'sends only selected saved records, restores the unsent question, and applies only reviewed choices',
    async (t) => {
      const { page, requests } = await fixture(t, browser, [
        result,
        { ...result, citations: [], changes: [] },
      ])
      const question = 'Revise the launch update to clarify the handoff.'
      await request(page).fill(question)
      await page.evaluate(() => window.renderLinked({ visible: false }))
      await request(page).waitFor({ state: 'hidden' })
      await page.evaluate(() => window.renderLinked({ visible: true }))
      assert.equal(await request(page).inputValue(), question)
      await page.reload()
      assert.equal(await request(page).inputValue(), question)
      await page.evaluate((project) => window.renderLinked({ project }), { ...project, id: ids[7] })
      await page.waitForFunction(() => document.querySelector('.linked-request textarea')?.value === '')
      await page.evaluate((project) => window.renderLinked({ project }), project)
      await page.waitForFunction(
        (text) => document.querySelector('.linked-request textarea')?.value === text,
        question,
      )
      assert.deepEqual(requests, [])

      for (const item of [plan, task, update]) await include(page, item.title).check()
      await page.evaluate((id) => window.renderLinked({ dirtyIds: [id] }), task.id)
      await button(page, 'Ask Relay').click()
      const apply = button(page, 'Apply selected')
      await apply.waitFor()
      assert.deepEqual(requests, [
        {
          prompt: question,
          items: [{ ...withoutSource(plan), links: [task.id] }, task, update],
          views: [view],
        },
      ])
      assert.equal(await request(page).inputValue(), '')
      assert.ok(await apply.isDisabled())
      assert.ok(await approve(page, task.title).isDisabled())
      await button(page, /Partner handoff.*Handoff on Monday/).click()
      assert.deepEqual(await page.evaluate(() => window.reveals), [task.id])
      await page.locator('.linked-field-changes').getByText(update.body, { exact: true }).waitFor()
      await page.getByText(updateBody, { exact: true }).waitFor()
      await page.getByText('Owner label · Owner', { exact: true }).waitFor()
      await page.getByText(/Owner label.*Lead/).waitFor()
      assert.deepEqual(await page.evaluate(() => window.approvals), [])
      await approve(page, update.title).check()
      await apply.click()
      await page.getByText('Selected changes applied.', { exact: true }).waitFor()
      assert.deepEqual(await page.evaluate(() => window.approvals), [[project, [changes[1]]]])

      await request(page).fill('Rename Owner to Lead in the timeline.')
      for (const item of [plan, task, update]) await include(page, item.title).uncheck()
      await button(page, 'Ask Relay').click()
      await checkbox(page, 'Replace current views').check()
      await apply.click()
      await page.getByText('Selected changes applied.', { exact: true }).waitFor()
      assert.deepEqual(requests[1].items, [])
      assert.deepEqual((await page.evaluate(() => window.approvals))[1].slice(1), [[], views])
    },
  )

  await t.test(
    'blocks an oversized scope, rejects ungrounded responses, and disables stale approvals',
    async (t) => {
      const large = [5, 6, 7].map((index) =>
        record(index, `Large record ${index}`, { body: 'x'.repeat(16_000) }),
      )
      const initial = { ...project, items: [update, ...large] }
      const invalid = { ...result, changes: [], views: [] }
      const valid = { ...result, citations: [result.citations[1]], changes: [changes[1]] }
      const { page, requests } = await fixture(
        t,
        browser,
        [invalid, { ...valid, citations: [] }, valid],
        initial,
      )
      await request(page).fill('Revise the launch update.')
      for (const item of large) await include(page, item.title).check()
      const send = button(page, 'Ask Relay')
      await page.getByRole('alert').filter({ hasText: '48,000' }).waitFor()
      assert.ok(await send.isDisabled())
      assert.deepEqual(requests, [])
      for (const item of large) await include(page, item.title).uncheck()
      await include(page, update.title).check()
      await send.click()
      await page.getByRole('alert').filter({ hasText: 'could not be verified' }).waitFor()
      assert.equal(await request(page).inputValue(), 'Revise the launch update.')

      await send.click()
      await page.getByRole('alert').filter({ hasText: 'could not be verified' }).waitFor()
      await send.click()
      await approve(page, update.title).check()
      await page.evaluate((project) => window.renderLinked({ project }), {
        ...initial,
        views: [{ ...view, labels: { owner: 'Coordinator' } }],
      })
      await page.getByRole('alert').filter({ hasText: 'workspace changed' }).waitFor()
      assert.ok(await button(page, 'Apply selected').isDisabled())
      assert.deepEqual(await page.evaluate(() => window.approvals), [])
    },
  )

  await t.test(
    'a failed follow-up cannot apply an earlier selection and retry checks the saved project',
    async (t) => {
      const conflict = {
        answer: 'Which deadline should I use?',
        citations: result.citations,
        uncertainty: 'conflict',
        changes: [],
      }
      const { page, requests } = await fixture(t, browser, [result, { ...conflict, views: [] }, conflict])
      for (const item of [task, update]) await include(page, item.title).check()
      await request(page).fill('Change the launch date.')
      await button(page, 'Ask Relay').click()
      await approve(page, task.title).check()
      const apply = button(page, 'Apply selected')
      assert.ok(await apply.isEnabled())
      const question = 'Can we confirm the deadline?'
      await request(page).fill(question)
      await button(page, 'Ask Relay').click()
      await page.getByText(/could not be verified/).waitFor()
      assert.equal(await apply.count(), 0)
      assert.equal(await request(page).inputValue(), question)
      await page.evaluate(() => (window.storageFailed = true))
      await request(page).press('Control+Enter')
      await page.getByText('Cannot read the saved project.').waitFor()
      assert.equal(requests.length, 2)
      assert.equal(await request(page).inputValue(), question)
      await page.evaluate(() => (window.storageFailed = false))
      await button(page, 'Ask Relay').click()
      await page.getByText('Sources disagree').waitFor()
      assert.equal(await apply.count(), 0)
      assert.deepEqual(await page.evaluate(() => window.approvals), [])
      assert.deepEqual(requests[1], requests[2])
    },
  )

  await t.test(
    'removing a selected source leaves the prompt intact and drops dangling links on review',
    async (t) => {
      const { page, requests } = await fixture(t, browser, [
        {
          answer: 'Select the partner handoff record.',
          uncertainty: 'insufficient',
          citations: [],
          changes: [],
        },
      ])
      const prompt = 'When can we hand off?'
      await request(page).fill(prompt)
      for (const item of [plan, task]) await include(page, item.title).check()
      await page.evaluate((project) => window.renderLinked({ project }), {
        ...project,
        revision: 2,
        items: [{ ...plan, links: [ids[4]], revision: 2 }, update, project.items[3]],
      })
      await button(page, 'Review updated selection').waitFor()
      assert.ok(await button(page, 'Ask Relay').isDisabled())
      await request(page).press('Control+Enter')
      await button(page, 'Review updated selection').click()
      assert.equal(requests.length, 0)
      assert.equal(await request(page).inputValue(), prompt)
      await button(page, 'Ask Relay').click()
      await page.getByText('Missing or ambiguous information').waitFor()
      assert.deepEqual(requests[0].items, [{ ...withoutSource(plan), links: [], revision: 2 }])
    },
  )
})
