import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { assignmentState } from '../server/github/related.mjs'

const repo = 'garden/picker'
const workers = [
  { id: 'one', name: 'Ari' },
  { id: 'two', name: 'Bea' },
]
const issue = {
  number: 18,
  kind: 'issue',
  title: 'Private issue title',
  author: 'private-reporter',
  state: 'OPEN',
  updatedAt: '2026-12-01T12:00:00Z',
  labels: ['private-label'],
}
const pr = {
  ...issue,
  number: 42,
  kind: 'pr',
  title: 'Private pull request',
  head: 'private-branch',
  oid: 'a'.repeat(40),
  base: 'main',
  mergeState: 'CLEAN',
  checksState: 'SUCCESS',
  reviewDecision: 'APPROVED',
}

const review = {
  author: 'private-reviewer',
  state: 'APPROVED',
  body: 'Private review body',
  submittedAt: '2026-12-01T10:00:00Z',
  oid: pr.oid,
}

// A real browser origin gives localStorage its normal lifetime across remounts.
// The only document is fulfilled in memory. No Relay process or provider runs.
async function fixture(t, browser) {
  const page = await browser.newPage({ offline: true })
  t.after(() => page.close())
  page.setDefaultTimeout(4000)
  const origin = 'http://127.0.0.1:49912/'
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', (route) => {
    if (route.request().url() === origin)
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><div class="shade panel-github"><div class="modal"></div></div>',
      })
    errors.push(route.request().url())
    return route.abort()
  })
  await page.goto(origin)
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
        import {StrictMode} from 'react'
        import {createRoot} from 'react-dom/client'
        import {flushSync} from 'react-dom'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import GitHub from './src/github/GitHub'
        const root = createRoot(document.querySelector('.modal'))
        window.drafts = []
        window.opened = []
        window.show = (p, navigate, github) => flushSync(() => root.render(<StrictMode>
          <GitHub p={p} panel={{kind:'github',worker:'one',github}} act={(type,data)=>window.read({type,...data})}
            onOpenTask={navigate ? id=>window.opened.push(id) : undefined}
            open={draft=>window.drafts.push(draft)} close={()=>root.render(null)}/>
        </StrictMode>))
      `,
    },
    bundle: true,
    write: false,
    outdir: 'memory',
    jsx: 'automatic',
  })
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const calls = []
  const source = { repo, items: [issue, pr], detail: {} }
  await page.exposeFunction('read', (action) => {
    calls.push(action.type)
    const { repo, items } = source
    const rows = items.map((item) => ({
      ...item,
      url: 'https://github.com/' + repo + (item.kind === 'pr' ? '/pull/' : '/issues/') + item.number,
    }))
    if (action.type === 'githubList')
      return {
        repo,
        items: rows.filter((item) => item.state.toLowerCase() === action.state),
        truncated: false,
      }
    const item = rows.find((item) => action.kind === item.kind && item.number === action.number)
    if (action.type !== 'githubDetail' || action.repo !== repo || !item) {
      errors.push(action)
      throw new Error('Unexpected action')
    }
    const detail = { ...item, body: 'Private description' }
    if (item.kind === 'pr') {
      detail.checks = [{ name: 'Private test name', state: item.checksState }]
      detail.reviews = [{ ...review, state: item.reviewDecision }]
      detail.truncated = false
      Object.assign(detail, source.detail)
    }
    return { repo, item: detail }
  })
  t.after(() => assert.deepEqual(errors, []))
  const button = (name) => page.getByRole('button', { name })
  const press = (name) => button(name).click()
  const storage = () => page.evaluate(() => JSON.stringify(localStorage))
  const project = { id: 'first', cwd: '/fixture', name: 'Picker', workers, tasks: [] }
  const render = (changes = {}, navigate = false, github) =>
    page.evaluate(({ p, navigate, github }) => window.show(p, navigate, github), {
      p: { ...project, ...changes },
      navigate,
      github,
    })
  async function delayedRefresh(action = 'Refresh from GitHub') {
    // Hold one response after capturing its data, not the provider's next state.
    await page.evaluate(() => {
      delete window.release
      const read = window.read
      window.read = async (request) => {
        window.read = read
        const value = await read(request)
        return new Promise((resolve) => {
          window.release = () => resolve(value)
        })
      }
    })
    await press(action)
    await page.waitForFunction(() => typeof window.release === 'function')
    return () => page.evaluate(() => window.release())
  }
  async function reopen(changes = {}) {
    await press('Close GitHub')
    await button('Close GitHub').waitFor({ state: 'hidden' })
    await render(changes)
    await button(/Private issue title/).waitFor()
  }
  await render()
  const mark = page.getByRole('button', { name: 'Mark reviewed', exact: true })
  const personal = page.getByRole('region', { name: 'Personal PR review' })
  return { page, calls, source, button, press, storage, render, reopen, delayedRefresh, mark, personal }
}

test('local GitHub tracking in an offline browser', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for browser tests')
  }
  t.after(() => browser.close())
  await t.test(
    'an entire linked mission can finish during confirmation without a direct task link',
    async (t) => {
      const { page, render, button, press, mark, source, delayedRefresh } = await fixture(t, browser)
      await press(/Private pull request/)
      await press('Track locally')
      await button('Stop tracking').waitFor()
      source.items = [issue, { ...pr, checksState: 'FAILURE' }]
      await press('Refresh from GitHub')
      await mark.waitFor()
      const run = (id, repo) => ({
        id,
        at: 1,
        goal: 'Verify the fix',
        source: { github: { repo, kind: 'pr', number: 42 }, stepId: 'check' },
        steps: [{ id: 'check', task: id + '-check' }],
      })
      const stage = (mission, status) => ({
        id: mission + '-check',
        title: 'Verify',
        worker: 'one',
        mission,
        step: 'check',
        status,
        github: null,
        at: 1,
      })
      const foreign = run('other', 'fork/picker')
      const fork = stage('other', 'completed')
      await render({ missions: [foreign], tasks: [fork] })
      await page.evaluate(() => new Promise(requestAnimationFrame))
      assert.ok(await mark.isEnabled())
      await press('Review follow-up')
      const release = await delayedRefresh('Refresh & draft')
      const missions = [run('linked', repo), foreign]
      // The source link on the stage was removed. The immutable mission
      // source still identifies the run, including after its last stage finishes.
      await render({ missions, tasks: [stage('linked', 'working'), fork] })
      await render({ missions, tasks: [stage('linked', 'completed'), fork] })
      await release()
      await button('Stop tracking').waitFor()
      assert.equal(
        await page.evaluate(() => window.drafts.length),
        0,
        'A stale confirmation must not open a draft',
      )
      assert.ok(await mark.isDisabled())
      assert.equal(await page.getByRole('region', { name: 'Related tasks' }).count(), 0)
      const runs = page.getByRole('region', { name: 'Related missions' })
      assert.equal(await runs.getByRole('button').count(), 1)
      assert.match(await runs.innerText(), /Run 2/)
      await press('Refresh checks')
      await mark.waitFor()
      assert.ok(await mark.isEnabled())
      await press('Review follow-up')
      await press('Refresh & draft')
      await page.waitForFunction(() => window.drafts.length === 1)
    },
  )

  await t.test('older open and unavailable issue runs stay visible ahead of completed runs', async (t) => {
    const { page, render, press, button, calls } = await fixture(t, browser)
    await page.setViewportSize({ width: 320, height: 690 })
    const github = { kind: 'issue', repo, number: issue.number }
    const missions = [6, 5, 4, 3, 2, 1].map((n) => ({
      id: 'run-' + n,
      at: n,
      goal: 'Check the issue',
      source: { github, stepId: 'check' },
      steps: [{ id: 'check', task: 'check-' + n }],
    }))
    const tasks = missions
      .map(({ id, steps }) => ({
        id: steps[0].task,
        mission: id,
        step: 'check',
        title: 'Check',
        worker: 'one',
        at: 1,
        github: null,
        status: id === 'run-1' ? 'blocked' : id === 'run-3' ? 'cancelled' : 'completed',
      }))
      .filter((task) => task.mission !== 'run-2')
    await render({ missions, tasks })
    await press(/Private issue title/)
    const section = page.getByRole('region', { name: 'Related missions' })
    await section.waitFor()
    assert.match(await button(/Run 1 · Check/).innerText(), /1 unfinished/)
    assert.match(await button(/Run 2 · Check/).innerText(), /1 unavailable/)
    assert.ok(await section.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await button('Next missions').press('Enter')
    assert.match(await button(/Run 3 · Check/).innerText(), /1 cancelled/)
    await button(/Run 3 · Check/).press('Enter')
    assert.deepEqual(await page.evaluate(() => window.drafts), [{ kind: 'missions', id: 'run-3' }])
    assert.deepEqual(calls, ['githubList', 'githubDetail'])
  })

  await t.test('legacy marks gain run comparisons only after an explicit review with IDs', async (t) => {
    const { page, source, button, press, storage, mark, personal } = await fixture(t, browser)
    await page.setViewportSize({ width: 390, height: 844 })
    const rows = [
      { name: 'test', state: 'FAILURE' },
      { name: 'test', state: 'SUCCESS' },
    ]
    source.items = [issue, { ...pr, checksState: 'FAILURE' }]
    source.detail.checks = rows
    await press(/Private pull request/)
    await press('Track locally')
    await mark.press('Enter')
    await personal.getByText(/Marked reviewed/).waitFor()
    const id = 'CR_' + 'a'.repeat(125)
    source.detail.checks = [
      { ...rows[0], id },
      { ...rows[1], id: 'CR_b' },
    ]
    await press('Refresh from GitHub')
    await page.getByText('CR_b', { exact: true }).waitFor()
    assert.match(await personal.innerText(), /Limited comparison/)
    assert.doesNotMatch(await personal.innerText(), /No changes detected|Check runs changed/)
    assert.equal(await button('Acknowledge').count(), 0)
    assert.equal(await page.locator('a[href*="CR_"]').count(), 0)
    assert.ok(await page.getByText(id, { exact: true }).evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
    await mark.press('Enter')
    await personal.getByText(/Marked reviewed/).waitFor()
    source.detail.checks = [
      { ...rows[0], id: 'CR_b' },
      { ...rows[1], id },
    ]
    await press('Refresh from GitHub')
    await personal.getByText(/Check runs changed/).waitFor()
    await button('Review follow-up').waitFor()
    assert.doesNotMatch(await storage(), /CR_/)
    source.detail.checks = rows
    await press('Refresh from GitHub')
    await page.getByText(/Some checks share a name/).waitFor()
    assert.equal(await button('Review follow-up').count(), 0)
    assert.match(await personal.innerText(), /Limited comparison/)
    assert.doesNotMatch(await page.locator('.gh-changed').innerText(), /Returned to acknowledged/)
  })

  await t.test('returning to the list restores focus before the next search edit', async (t) => {
    const { page, button, press } = await fixture(t, browser)
    const search = page.getByLabel('Search GitHub items')
    await search.fill('#18')
    await press(/Private issue title/)
    await button('Draft task').waitFor()
    // Start editing as soon as React reveals the list. Simulate a frame
    // between selecting text and sending the Delete key, as in locator.clear.
    const focus = await button('Back to list').evaluate(async (back) => {
      back.click()
      await Promise.resolve()
      const input = document.querySelector('[aria-label="Search GitHub items"]')
      const restored = document.activeElement.textContent
      input.focus()
      input.select()
      await new Promise((resolve) => requestAnimationFrame(resolve))
      return { restored, editing: document.activeElement === input }
    })
    assert.match(focus.restored, /Private issue title/)
    assert.equal(focus.editing, true)
    await page.keyboard.press('Delete')
    assert.equal(await search.inputValue(), '')
    await button(/Private pull request/).waitFor()
  })

  await t.test(
    'a linked issue retains its tracked owner and a late read cannot overwrite another link',
    async (t) => {
      const { page, source, button, press, render, storage, calls, delayedRefresh } = await fixture(
        t,
        browser,
      )
      await press(/Private issue title/)
      await page.getByLabel('Tracking owner').selectOption('two')
      await press('Track locally')
      await button('Stop tracking').waitFor()
      const saved = await storage()
      await press('Draft task')
      const { github } = await page.evaluate(() => window.drafts[0])
      const task = {
        id: 'a',
        at: 1,
        worker: 'one',
        status: 'completed',
        title: 'Earlier fix',
        github,
        context: '',
      }
      await render({ tasks: [task] }, true, github)
      await button('Back to task').waitFor()
      await button(/Earlier fix.*Ari/).waitFor()
      assert.equal(await page.getByLabel('Tracking owner').inputValue(), 'two')
      await press('Draft task')
      const draft = await page.evaluate(() => window.drafts.at(-1))
      assert.deepEqual(draft.github, github)
      assert.equal(draft.evidenceKind, 'github')
      assert.equal(draft.worker, 'two')
      assert.equal(draft.expectedGitHub, assignmentState({ id: 'first', tasks: [task] }, github).scope)

      source.items = [{ ...issue, state: 'CLOSED' }, pr]
      const release = await delayedRefresh()
      const other = { repo, kind: 'pr', number: 42 }
      await render({ tasks: [task] }, true, other)
      await page.getByRole('heading', { name: /Private pull request/ }).waitFor()
      await release()
      await press('Draft task')
      assert.deepEqual(await page.evaluate(() => window.drafts.at(-1).github), other)
      assert.equal(await button(/Earlier fix/).count(), 0)
      assert.equal(await storage(), saved)
      assert.deepEqual(calls, ['githubList', 'githubDetail', 'githubDetail', 'githubDetail', 'githubDetail'])
    },
  )

  await t.test(
    'a fresh task snapshot links actual owners and guards separate work from the preview',
    async (t) => {
      const { page, calls, source, button, press, render, storage } = await fixture(t, browser)
      await press(/Private pull request/)
      await press('Track locally')
      source.items = [issue, { ...pr, checksState: 'FAILURE' }]
      await press('Refresh from GitHub')
      await button('Acknowledge').waitFor()
      const saved = await storage()
      await press('Draft task')
      const [draft] = await page.evaluate(() => window.drafts)
      assert.match(draft.contextDraft, /Tracked changes/)
      assert.equal(draft.evidenceKind, 'github')
      assert.equal(draft.worker, 'one')
      assert.deepEqual(draft.github, { repo, kind: 'pr', number: 42 })
      assert.equal(draft.expectedGitHub, assignmentState({ id: 'first', tasks: [] }, draft.github).scope)
      // The saved task was reassigned after the draft opened. The watch still belongs to Ari.
      const task = {
        id: 'fix',
        worker: 'two',
        title: 'Fix picker focus',
        status: 'working',
        at: 2,
        context: 'User replaced the entire preview.',
        github: draft.github,
      }
      const done = {
        ...task,
        id: 'inspect',
        worker: 'one',
        title: 'Inspect regression',
        status: 'completed',
        at: 1,
      }
      await render({ tasks: [done, task] }, true)
      const current = button(/Fix picker focus/)
      await current.waitFor()
      assert.match(await current.innerText(), /Bea/)
      assert.match(await current.innerText(), /Working/)
      await current.click()
      await press(/Inspect regression/)
      assert.deepEqual(await page.evaluate(() => window.opened), ['fix', 'inspect'])
      await press('Draft task')
      await press('Cancel')
      await press('Preview reference')
      await page.getByRole('region', { name: 'Related tasks' }).waitFor()
      await press('Draft task')
      await button('Draft separate task').waitFor()
      // A changed assignment invalidates the pending confirmation.
      const updated = { tasks: [done, { ...task, worker: 'one' }] }
      await render(updated, true)
      await button(/Fix picker focus.*Ari/).waitFor()
      await press('Draft task')
      await button('Draft separate task').waitFor()
      assert.deepEqual(await page.evaluate(() => window.drafts), [draft])
      await press('Draft separate task')
      const expectedGitHub = assignmentState({ id: 'first', ...updated }, draft.github).scope
      assert.deepEqual(await page.evaluate(() => window.drafts), [draft, { ...draft, expectedGitHub }])
      assert.deepEqual(calls, ['githubList', 'githubDetail', 'githubDetail'])
      assert.equal(await storage(), saved)
    },
  )

  await t.test(
    'closed task history survives remount but never follows a project switch or fork',
    async (t) => {
      const { page, source, button, press, reopen } = await fixture(t, browser)
      await press(/Private issue title/)
      await press('Track locally')
      await press('Draft task')
      const { contextDraft: context, github } = await page.evaluate(() => window.drafts[0])
      assert.deepEqual(github, { repo, kind: 'issue', number: 18 })
      const task = {
        id: 'audit',
        worker: 'one',
        title: 'Audit keyboard controls',
        status: 'completed',
        at: 1,
        context,
      }
      const cancelled = { ...task, id: 'cancel', title: 'Extra audit', status: 'cancelled', at: 2 }
      await reopen({ tasks: [task, cancelled] })
      await press(/Private issue title/)
      await page.getByText(task.title).waitFor()
      assert.match(await page.locator('body').innerText(), /Completed/)
      assert.match(await page.locator('body').innerText(), /Cancelled/)
      assert.equal(
        await page.getByRole('button', { name: /Audit keyboard controls/, disabled: false }).count(),
        0,
      )
      await press('Draft task')
      assert.equal(await page.evaluate(() => window.drafts.length), 2)
      await reopen({ id: 'second' })
      await press(/Private issue title/)
      await button('Draft task').waitFor()
      assert.equal(await page.getByText(task.title).count(), 0)
      source.repo = 'fork/picker'
      await reopen({ tasks: [{ ...task, status: 'working' }] })
      await press(/Private issue title/)
      await button('Draft task').waitFor()
      assert.equal(await page.getByText(task.title).count(), 0)
      await press('Draft task')
      assert.match(await page.evaluate(() => window.drafts.at(-1).contextDraft), /fork\/picker\/issues\/18/)
    },
  )

  await t.test(
    'a keyboard review is personal, survives acknowledgements and stores no discussion',
    async (t) => {
      const { page, calls, source, press, button, mark, personal, storage, reopen } = await fixture(
        t,
        browser,
      )
      await page.setViewportSize({ width: 390, height: 760 })
      source.detail.threads = [
        {
          id: 'private-thread',
          path: 'private.ts',
          outdated: false,
          resolved: false,
          partial: false,
          comments: [{ author: 'private-author', body: 'Private inline comment' }],
        },
      ]
      await press(/Private pull request/)
      await button('Track locally').waitFor()
      assert.equal(await mark.count(), 0)
      await press('Track locally')
      await page.getByText('Private inline comment').waitFor()
      await mark.focus()
      await page.keyboard.press('Shift+Tab')
      await page.keyboard.press('Tab')
      assert.ok(await mark.evaluate((el) => el === document.activeElement))
      await page.keyboard.press('Enter')
      const since = personal.getByText('Since your review', { exact: true })
      await since.waitFor()
      assert.deepEqual(calls, ['githubList', 'githubDetail'])
      assert.doesNotMatch(await storage(), /private|github\.com/i)

      // Individual checks and reviews move even when both rollups stay green.
      const update = { ...pr, oid: 'b'.repeat(40) }
      source.items = [issue, update]
      source.detail.checks = [{ name: 'Private second test', state: 'SUCCESS' }]
      source.detail.reviews = [
        review,
        {
          ...review,
          oid: update.oid,
          author: 'private-second',
          submittedAt: '2026-12-01T11:00:00Z',
        },
      ]
      await press('Refresh from GitHub')
      await personal.getByText(/Head changed/).waitFor()
      assert.match(await personal.innerText(), /Checks changed/)
      assert.match(await personal.innerText(), /new review/i)
      assert.ok(await personal.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      await button('Checks & reviews').press('Enter')
      assert.ok(
        await page
          .getByRole('region', { name: 'PR checks and reviews' })
          .evaluate((el) => el === document.activeElement),
      )
      await press('Acknowledge')
      await button('Acknowledge').waitFor({ state: 'hidden' })
      assert.match(await personal.innerText(), /Head changed/)
      await reopen()
      await press(/Private pull request/)
      await personal.getByText(/new review/i).waitFor()
      assert.deepEqual(calls, ['githubList', 'githubDetail', 'githubDetail', 'githubList', 'githubDetail'])

      source.items = [issue, { ...update, checksState: 'FAILURE' }]
      delete source.detail.checks
      await press('Refresh from GitHub')
      await button('Acknowledge').waitFor()
      assert.match(await personal.innerText(), /Checks changed · Passed → Failed/)
      await mark.press('Space')
      await personal.getByText(/Head changed/).waitFor({ state: 'hidden' })
      assert.equal(await button('Acknowledge').count(), 1)
      assert.equal(calls.length, 6)
      assert.equal(await page.evaluate(() => window.drafts.length), 0)
      assert.doesNotMatch(await storage(), /private|github\.com/i)
      await press('Stop tracking')
      await button('Track locally').waitFor()
      assert.equal(await storage(), '{}')
      await press('Track locally')
      await mark.waitFor()
      assert.equal(await since.count(), 0)
    },
  )

  await t.test(
    'review comparisons require the same project, repository and PR and complete evidence',
    async (t) => {
      const { source, press, mark, personal, reopen, button } = await fixture(t, browser)
      await press(/Private pull request/)
      await press('Track locally')
      await mark.click()
      const since = personal.getByText('Since your review', { exact: true })
      await since.waitFor()
      for (const [id, origin, number] of [
        ['second', repo, 42],
        ['first', 'fork/picker', 42],
        ['first', repo, 43],
      ]) {
        source.repo = origin
        source.items = [issue, { ...pr, number }]
        await reopen({ id })
        await press(/Private pull request/)
        await press('Track locally')
        await mark.waitFor()
        assert.equal(await since.count(), 0)
      }

      source.items = [issue, { ...pr, oid: 'd'.repeat(40), checksState: 'FAILURE' }]
      source.detail = {
        truncated: true,
        reviews: [review, { ...review, submittedAt: '2026-12-01T11:00:00Z' }],
      }
      await reopen()
      await press(/Private pull request/)
      await since.waitFor()
      const lines = await personal.innerText()
      assert.match(lines, /Head changed/)
      assert.match(lines, /Limited comparison/)
      assert.doesNotMatch(lines, /Checks changed|new review/i)
      await mark.click()
      await personal.getByText(/Marked reviewed/).waitFor()

      // A complete read cannot retroactively establish the missing baseline.
      source.detail = {}
      source.items = [issue, pr]
      await press('Refresh from GitHub')
      await personal.getByText(/Head changed/).waitFor()
      assert.match(await personal.innerText(), /Limited comparison/)
      assert.doesNotMatch(await personal.innerText(), /Checks changed|new review/i)
      source.detail = { oid: undefined }
      await press('Refresh from GitHub')
      await button('Stop tracking').waitFor()
      assert.equal(await mark.count(), 0)
    },
  )

  await t.test('a stale mark and a late detail cannot overwrite another tab’s newer review', async (t) => {
    const context = await browser.newContext({ offline: true })
    const first = await fixture(t, context)
    await first.press(/Private pull request/)
    await first.press('Track locally')
    await first.mark.waitFor()
    const second = await fixture(t, context)
    await second.press(/Private pull request/)
    await second.mark.waitFor()
    // Only the marker changes while the first request is in flight. A guard
    // comparing the current checks and head alone would accept the late read.
    first.source.items = [issue, { ...pr, oid: 'b'.repeat(40) }]
    const release = await first.delayedRefresh()
    await second.mark.click()
    await second.personal.getByText('Since your review', { exact: true }).waitFor()
    const saved = await second.storage()
    await release()
    await first.page.getByText('Refresh this item').waitFor()
    assert.equal(await first.mark.count(), 0)
    assert.equal(await first.storage(), saved)

    // A partial response can have identical head, checks and review summaries.
    // It still must not replace a complete marker saved during the request.
    first.source.items = [issue, pr]
    first.source.detail.truncated = true
    const partial = await first.delayedRefresh()
    await second.press('Refresh from GitHub')
    await second.mark.click()
    await second.personal.getByText(/Marked reviewed/).waitFor()
    const latest = await second.storage()
    await partial()
    await first.personal.getByText(/Refresh this PR/).waitFor()
    assert.ok(await first.mark.isDisabled())
    assert.equal(await first.storage(), latest)

    first.source.items = [issue, { ...pr, oid: 'b'.repeat(40) }]
    first.source.detail.truncated = false
    await first.press('Refresh from GitHub')
    await first.personal.getByText(/Head changed/).waitFor()
    await second.page.getByText('Refresh this item').waitFor()
    // Simulate Stop tracking in a second tab before React receives its
    // storage event. A click with the old watch must not restore that row.
    assert.ok(await first.mark.isEnabled())
    await first.mark.evaluate((button) => {
      localStorage.removeItem(localStorage.key(0))
      button.click()
    })
    assert.equal(await first.storage(), '{}')
    assert.deepEqual(first.calls, [
      'githubList',
      'githubDetail',
      'githubDetail',
      'githubDetail',
      'githubDetail',
    ])
  })

  await t.test('reopening a tab-only watch keeps the saved roster intact at the limit', async (t) => {
    const context = await browser.newContext({ offline: true })
    const first = await fixture(t, context)
    const key = 'relay:github-watch:v1:first:' + repo
    await first.page.evaluate((key) => {
      const seeds = Array.from({ length: 11 }, (_, i) => ({
        number: i + 1,
        kind: 'issue',
        worker: 'one',
        baseline: { state: 'OPEN' },
      }))
      localStorage.setItem(key, JSON.stringify(seeds))
    }, key)
    await first.reopen()
    const second = await fixture(t, context)
    await first.press(/Private pull request/)
    await first.page.evaluate(() => {
      Storage.prototype.setItem = () => {
        throw new DOMException('Storage full', 'QuotaExceededError')
      }
    })
    await first.press('Track locally')
    await first.page.getByText(/Browser storage is unavailable/).waitFor()
    await first.press('Close GitHub')
    await first.button('Close GitHub').waitFor({ state: 'hidden' })

    await second.press(/Private issue title/)
    await second.press('Track locally')
    await second.button('Stop tracking').waitFor()
    const saved = await second.storage()
    await first.render()
    await first.press(/^Tracked/)
    await first.page.getByText(/discard tab-only changes for #42/).waitFor()
    assert.deepEqual(await first.storage(), saved)
    await first.press('Use saved tracking')
    await first.button('Stop tracking #18').waitFor()
    assert.equal(await first.button('Stop tracking #42').count(), 0)
    assert.equal(await first.button(/Stop tracking #/).count(), 12)
    assert.deepEqual(await first.storage(), saved)
  })

  await t.test(
    'a tab-only follow-up cannot draft or mark an older head after storage recovers',
    async (t) => {
      const context = await browser.newContext({ offline: true })
      const first = await fixture(t, context)
      await first.press(/Private pull request/)
      await first.press('Track locally')
      await first.mark.waitFor()
      const second = await fixture(t, context)
      await second.press(/^Tracked/)

      // Only the write for failing head B hits quota. Its confirmation is still in flight
      // when the other tab refreshes and reviews passing head C.
      await first.page.evaluate(() => {
        const write = Storage.prototype.setItem
        Storage.prototype.setItem = () => {
          Storage.prototype.setItem = write
          throw new DOMException('Storage full', 'QuotaExceededError')
        }
      })
      first.source.items = [issue, { ...pr, oid: 'b'.repeat(40), checksState: 'FAILURE' }]
      await first.press('Refresh from GitHub')
      await first.page.getByText(/Browser storage is unavailable/).waitFor()
      await first.press('Review follow-up')
      const release = await first.delayedRefresh('Refresh & draft')

      const latest = 'c'.repeat(40)
      second.source.items = [issue, { ...pr, oid: latest }]
      await second.press('Refresh tracked')
      await second.press(/Private pull request #42.*Head.*cccccccc/)
      await second.mark.click()
      await second.personal.getByText(/Marked reviewed/).waitFor()
      const heads = () =>
        second.page.evaluate((key) => {
          const [watch] = JSON.parse(localStorage.getItem(key))
          return { observed: (watch.current ?? watch.baseline).oid, reviewed: watch.reviewed?.oid }
        }, 'relay:github-watch:v1:first:' + repo)
      assert.deepEqual(await heads(), { observed: latest, reviewed: latest })

      await release()
      await first.page.getByRole('button', { name: 'Refresh from GitHub', disabled: false }).waitFor()
      if ((await first.mark.isVisible()) && (await first.mark.isEnabled())) await first.mark.click()
      const drafts = await first.page.evaluate(() => window.drafts.length)
      assert.deepEqual({ drafts, ...(await heads()) }, { drafts: 0, observed: latest, reviewed: latest })

      const reads = first.calls.length
      await first.page.getByText(/discard tab-only changes for #42/).waitFor()
      await first.press('Use saved tracking')
      await first.page.getByText('Refresh this item').waitFor()
      assert.equal(first.calls.length, reads)
      assert.equal(await first.button('Draft task').count(), 0)
      first.source.items = second.source.items
      await first.press('Refresh from GitHub')
      await first.personal
        .getByText(/cccccccc/)
        .first()
        .waitFor()
      assert.equal(first.calls.length, reads + 1)
      assert.deepEqual(await heads(), { observed: latest, reviewed: latest })
    },
  )

  await t.test(
    'stale tabs cannot mix revisions in drafts or reverse another tab’s acknowledgement',
    async (t) => {
      const context = await browser.newContext({ offline: true })
      const first = await fixture(t, context)
      await first.press(/Private pull request/)
      await first.press('Track locally')
      await first.button('Stop tracking').waitFor()
      const second = await fixture(t, context)
      await second.press(/Private pull request/)
      await second.button('Stop tracking').waitFor()

      second.source.items = [issue, { ...pr, checksState: 'FAILURE', reviewDecision: 'CHANGES_REQUESTED' }]
      await second.press('Refresh from GitHub')
      await second.button('Acknowledge').waitFor()
      await first.page.getByText('Refresh this item').waitFor()
      assert.equal(await first.button('Acknowledge').count(), 0)
      assert.equal(await first.button('Draft task').count(), 0)
      first.source.items = second.source.items
      await first.press('Refresh from GitHub')
      await first.button('Acknowledge').waitFor()
      await first.press('Draft task')
      const draft = await first.page.evaluate(() => window.drafts[0].contextDraft)
      assert.match(draft, /Checks.*Passed.*Failed/)
      assert.doesNotMatch(draft, /Checks · Passed\n|Review · Approved\n/)

      const release = await first.delayedRefresh()
      second.source.items = [issue, { ...pr, checksState: 'PENDING' }]
      await second.press('Refresh from GitHub')
      await second.page.getByText(/Checks.*Passed.*Pending/).waitFor()
      await second.press('Acknowledge')
      await second.button('Acknowledge').waitFor({ state: 'hidden' })
      const acknowledged = await second.storage()
      await release()
      await first.page.getByText('Refresh this item').waitFor()
      assert.equal(await first.storage(), acknowledged)
      assert.equal(await second.button('Acknowledge').count(), 0)

      await first.press('Back to list')
      const releaseList = await first.delayedRefresh()
      second.source.items = [issue, pr]
      await second.press('Refresh from GitHub')
      await second.page.getByText(/Checks.*Pending.*Passed/).waitFor()
      await second.press('Acknowledge')
      await second.button('Acknowledge').waitFor({ state: 'hidden' })
      const latest = await second.storage()
      await releaseList()
      await first.button(/Private pull request/).waitFor()
      assert.equal(await first.storage(), latest)
      assert.equal(await first.button(/^Tracked.*changed/).count(), 0)
    },
  )

  await t.test(
    'retains an off-page change until acknowledged and drafts once for its selected owner',
    async (t) => {
      const { page, calls, source, button, press, storage, render, reopen } = await fixture(t, browser)
      await press(/Private pull request/)
      const owner = page.getByLabel('Tracking owner')
      await owner.selectOption('two')
      assert.equal(await storage(), '{}')
      await press('Track locally')
      await button('Stop tracking').waitFor()
      await render({ name: 'New snapshot' })
      assert.equal(await owner.inputValue(), 'two')
      assert.deepEqual(calls, ['githubList', 'githubDetail'])
      source.items = [
        issue,
        { ...pr, state: 'CLOSED', checksState: 'FAILURE', reviewDecision: 'CHANGES_REQUESTED' },
      ]
      await press('Refresh from GitHub')
      await button('Acknowledge').waitFor()
      const saved = await storage()
      assert.doesNotMatch(saved, /private|github\.com/i)
      assert.deepEqual(calls, ['githubList', 'githubDetail', 'githubDetail'])
      await reopen()
      await press(/Tracked/)
      assert.equal(calls.length, 4)
      await press(/Pull request #42/)
      await button('Acknowledge').waitFor()
      assert.equal(await owner.inputValue(), 'two')
      assert.deepEqual(await page.evaluate(() => window.drafts), [])
      await press('Draft task')
      const drafts = await page.evaluate(() => window.drafts)
      assert.equal(drafts.length, 1)
      assert.equal(drafts[0].kind, 'task')
      assert.equal(drafts[0].worker, 'two')
      assert.match(drafts[0].contextDraft, /Checks.*Passed.*Failed/i)
      assert.match(drafts[0].contextDraft, /Review.*Approved.*Changes requested/i)
      assert.match(drafts[0].contextDraft, /Status.*Open.*Closed/i)
      assert.equal(await storage(), saved)
      await render({ workers: [workers[0], { ...workers[1], archived: true }] })
      await page.getByRole('button', { name: 'Draft task', disabled: true }).waitFor()
      await owner.selectOption('one')
      await page.getByRole('button', { name: 'Draft task', disabled: false }).waitFor()
      await press('Acknowledge')
      await button('Acknowledge').waitFor({ state: 'hidden' })
      assert.doesNotMatch(await storage(), /private|github\.com/i)
      await press('Refresh from GitHub')
      await button('Stop tracking').waitFor()
      assert.equal(await owner.inputValue(), 'one')
      assert.equal(await button('Acknowledge').count(), 0)
      await press('Preview reference')
      assert.doesNotMatch(await page.locator('pre').innerText(), /Tracked changes/)
      assert.deepEqual(calls, [
        'githubList',
        'githubDetail',
        'githubDetail',
        'githubList',
        'githubDetail',
        'githubDetail',
      ])
    },
  )

  await t.test('a late detail cannot replace the same PR number in another repository', async (t) => {
    const { page, source, button, press, storage, delayedRefresh, render } = await fixture(t, browser)
    await press(/Private pull request/)
    await page.getByLabel('Tracking owner').selectOption('two')
    await press('Track locally')
    await button('Stop tracking').waitFor()
    await press('Preview reference')
    const context = await page.locator('pre').innerText()
    const task = { id: 'fix', title: 'Original task', status: 'queued', at: 1, worker: 'two', context }
    await render({ tasks: [task] }, true)
    await button(/Original task/).waitFor()
    await press('Draft task')
    await button('Draft separate task').waitFor()
    const before = await storage()
    source.items = [{ ...pr, checksState: 'FAILURE' }]
    const release = await delayedRefresh()
    assert.equal(await button(/Original task|Draft separate task/).count(), 0)
    await press('Back to list')
    source.repo = 'other/picker'
    source.items = [{ ...pr, title: 'New repository PR' }]
    await press('Refresh from GitHub')
    await press(/New repository PR/)
    await button('Track locally').waitFor()
    await release()
    assert.equal(await button(/Original task|Draft separate task/).count(), 0)
    await press('Draft task')
    const [draft] = await page.evaluate(() => window.drafts)
    assert.equal(draft.worker, 'one')
    assert.equal(draft.evidenceKind, 'github')
    const github = { repo: 'other/picker', kind: 'pr', number: 42 }
    assert.deepEqual(draft.github, github)
    assert.equal(draft.expectedGitHub, assignmentState({ id: 'first', tasks: [task] }, github).scope)
    assert.ok(draft.contextDraft.includes('https://github.com/other/picker/pull/42'))
    assert.doesNotMatch(draft.contextDraft, /garden\/picker|Tracked changes|Failed/)
    assert.equal(await storage(), before)
    // Even a completed response for this number must belong to the requested repository.
    await page.evaluate(() => {
      const read = window.read
      window.read = async (request) => ({ ...(await read(request)), repo: 'garden/picker' })
    })
    await press('Refresh from GitHub')
    await page.getByText(/item or repository changed/).waitFor()
    assert.equal(await button('Draft task').count(), 0)
    assert.equal(await storage(), before)
  })

  await t.test('isolates issue tracking by project and repository and persists removal', async (t) => {
    const { page, source, button, press, reopen, storage } = await fixture(t, browser)
    await press(/Private issue title/)
    await press('Track locally')
    await button('Stop tracking').waitFor()
    assert.doesNotMatch(await storage(), /private|github\.com/i)
    await reopen({ id: 'second' })
    await press(/Private issue title/)
    await button('Track locally').waitFor()
    source.repo = 'other/picker'
    await reopen()
    await press(/Private issue title/)
    await button('Track locally').waitFor()
    source.repo = repo
    await reopen()
    source.items = [pr, { ...issue, state: 'CLOSED' }]
    await page.getByLabel('GitHub state').selectOption('closed')
    await button(/Private issue title/).waitFor()
    await press(/^Tracked/)
    await button(/Private issue title #18.*Status.*Open.*Closed/).click()
    await press('Stop tracking')
    await button('Track locally').waitFor()
    source.items = [issue, pr]
    await reopen()
    await press(/Private issue title/)
    await button('Track locally').waitFor()
  })

  await t.test(
    'a failed local write keeps tracking temporary without losing the pending change',
    async (t) => {
      const { page, source, button, press, storage, calls, mark, personal } = await fixture(t, browser)
      await page.setViewportSize({ width: 360, height: 700 })
      await page.evaluate(() => {
        document.documentElement.dataset.theme = 'dark'
        Storage.prototype.setItem = () => {
          throw new DOMException('Storage full', 'QuotaExceededError')
        }
      })
      await press(/Private pull request/)
      await press('Track locally')
      await page.getByText(/Browser storage is unavailable/).waitFor()
      await mark.click()
      await personal.getByText(/Marked reviewed.*This tab only/).waitFor()
      source.items = [
        issue,
        {
          ...pr,
          checksState: 'FAILURE',
          draft: true,
          mergeState: 'BEHIND',
          author: 'a'.repeat(80),
          labels: ['label'.repeat(12)],
        },
      ]
      await press('Back to list')
      await press('Refresh from GitHub')
      await press(/^Tracked.*1 changed/)
      await button(/Private pull request #42.*Passed.*Failed/).click()
      await button('Acknowledge').waitFor()
      await personal.getByText(/Checks changed/).waitFor()
      assert.equal(await storage(), '{}')
      assert.ok(await page.locator('.gh-scroll:visible').evaluate((el) => el.scrollWidth <= el.clientWidth))
      await press('Back to list')
      await press('All results')
      await button(/^Tracked.*1 changed/).waitFor()
      await page.setViewportSize({ width: 732, height: 700 })
      const changed = page.locator('.gh-by .gh-watched:visible')
      assert.ok(await changed.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      assert.deepEqual(calls, ['githubList', 'githubDetail', 'githubList', 'githubDetail'])
    },
  )
})
