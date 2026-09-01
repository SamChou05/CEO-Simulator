import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { Coordinator } from '../server/coordinator.mjs'
import { githubAction } from '../server/github/index.mjs'
import { reviewMissionSource } from '../server/github/mission-source.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'

const repo = 'Orchard/Garden'
const pr = { repo, kind: 'pr', number: 42 }
const issue = { repo, kind: 'issue', number: 51 }
const remoteText = 'Untrusted discussion from the remote item'
const item = { state: 'OPEN', body: remoteText, updatedAt: '2026-11-01T10:00:00Z' }
const pullRequest = {
  ...item,
  number: pr.number,
  title: 'Restore picker focus',
  headRefName: 'focus',
  baseRefName: 'main',
}
const issueNode = { ...item, number: issue.number, title: 'Escape closes two dialogs' }
const url = 'https://github.com/Orchard/Garden/pull/42'
const step = { files: '', context: '', expected: '', review: false, deps: [], codeDeps: [] }
const template = {
  id: 'keyboard',
  name: 'Keyboard workflow',
  goal: 'Verify keyboard navigation',
  steps: [
    { ...step, id: 'setup', worker: 'ari', title: 'Build a fixture' },
    { ...step, id: 'check', worker: 'bea', title: 'Verify the shortcut', deps: ['setup'] },
  ],
}
const manual = { missionId: 'manual', goal: 'Independent draft', steps: [template.steps[0]] }

// The application, GitHub origin checks, task scheduler, SQLite store and
// launch guards are real. Only Git, gh, Codex and the HTTP transport are fake.
async function fixture(t, browser, output, archived = false, allowed = []) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const project = makeProject('Garden', '/fixture/garden', 'main')
  project.paused = true
  project.workers = ['Ari', 'Bea', 'Cam'].map((name, skin) => ({
    id: name.toLowerCase(),
    name,
    role: 'Developer',
    chat: [],
    skin,
    archived: archived && !skin,
  }))
  store.save(project)
  const starts = []
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  client.rpc = async (method, params) => {
    if (method === 'thread/name/set') return {}
    if (method !== 'turn/start') throw Error('Unexpected RPC ' + method)
    starts.push(params)
    return { turn: { id: id() } }
  }
  const relay = new Coordinator(store, client, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  relay.bind = async (_, w) => {
    w.codex = w.id
  }
  const [p] = relay.projects
  const repository = {
    nameWithOwner: repo,
    issue: issueNode,
    pullRequest,
    issues: { nodes: [issueNode] },
    pullRequests: { nodes: [pullRequest] },
  }
  for (const type of ['githubList', 'githubDetail']) {
    relay.readers.set(type, (project, action) =>
      githubAction(project, action, async (file, args) => {
        if (file === 'git')
          return { stdout: args.includes('rev-parse') ? p.cwd : 'git@github.com:' + repo + '.git' }
        return { stdout: JSON.stringify({ data: { repository } }) }
      }),
    )
  }

  const context = await browser.newContext({ offline: true, viewport: { width: 1366, height: 850 } })
  t.after(() => context.close())
  const errors = []
  const actions = []
  const rejected = []
  t.after(() => assert.deepEqual(errors, []))
  await context.route('**/*', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/')
      return route.fulfill({
        contentType: 'text/html',
        body:
          '<!doctype html><style>' +
          output('.css') +
          '</style><div id="root"></div><script src="/app.js"></script>',
      })
    if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: output('.js') })
    if (path === '/relay.svg') return route.fulfill({ status: 204 })
    if (path === '/api/state') return route.fulfill({ json: relay.snapshot() })
    const action = path === '/api/action' && request.postDataJSON()
    if (!['githubList', 'githubDetail', 'launchMission', 'reassign', ...allowed].includes(action.type)) {
      errors.push(action || path)
      return route.abort()
    }
    actions.push(action)
    try {
      return route.fulfill({ json: { result: await relay.action(action) } })
    } catch (error) {
      rejected.push(error.message)
      return route.fulfill({ status: 400, json: { error: error.message } })
    }
  })
  const manualKey = 'relay:missions:draft:' + p.id
  const templates = 'relay:missions:templates:' + p.id
  const key = (ref) =>
    'relay:missions:github:' + JSON.stringify([p.id, ref.repo.toLowerCase(), ref.kind, ref.number])
  await context.addInitScript(
    ({ templates, manualKey, template, manual }) => {
      if (!localStorage.getItem(templates)) {
        localStorage.setItem(templates, JSON.stringify([template]))
        localStorage.setItem(manualKey, JSON.stringify(manual))
      }
      window.EventSource = class {
        constructor() {
          window.publish = (snapshot) => this.onmessage({ data: JSON.stringify(snapshot) })
        }
        close() {}
      }
    },
    { templates, manualKey, template, manual },
  )

  async function tab() {
    const page = await context.newPage()
    page.setDefaultTimeout(5000)
    page.on('pageerror', (e) => errors.push(e.message))
    const publish = () => page.evaluate((snapshot) => window.publish(snapshot), relay.snapshot())
    await page.goto('https://relay.invalid/')
    await page.waitForFunction(() => !!window.publish)
    await publish()
    await page.locator('header h1').waitFor()
    const modal = page.getByRole('dialog')
    const button = (name) => modal.getByRole('button', { name, exact: true })
    const click = (name) => button(name).click()
    const launch = button('Launch mission')
    const stored = (storageKey) => page.evaluate((k) => JSON.parse(localStorage.getItem(k)), storageKey)
    const draft = (ref) => stored(ref ? key(ref) : manualKey)
    const quick = async (name) => {
      await page.keyboard.press('ControlOrMeta+k')
      await page.getByRole('combobox', { name: 'Search workspace' }).fill(name)
      await page.getByRole('option', { name: new RegExp(name) }).click()
    }
    const plan = async (node) => {
      await modal.getByText(node.title, { exact: true }).click()
      await modal.getByText(remoteText, { exact: true }).waitFor()
      await click('Plan mission')
    }
    const prepare = async (stage) => {
      await modal.getByLabel('Workflow template', { exact: true }).selectOption(template.id)
      const choices = modal.getByRole('radio')
      assert.equal(await choices.count(), 2)
      assert.ok(await button('Prepare draft').isDisabled())
      await choices.nth(2 - stage).check()
      await choices.nth(stage - 1).check()
      assert.equal(await modal.getByRole('radio', { checked: true }).count(), 1)
      await click('Prepare draft')
      await launch.waitFor()
    }
    return { page, modal, button, click, launch, draft, quick, plan, prepare, publish }
  }
  return { tab, relay, p, actions, starts, rejected, repository }
}

test('GitHub workflows use the verified item, a single stage and the reviewed scope', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for GitHub workflow tests')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
    entryPoints: ['src/main.tsx'],
    loader: { '.woff2': 'empty' },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  const github = 'GitHub issues and pull requests'

  await t.test('Back preserves independent drafts and the URL reaches only the chosen stage', async (t) => {
    const { tab, relay, p, actions, starts, rejected } = await fixture(t, browser, output, true)
    const a = await tab()
    await a.quick(github)
    await a.plan(pullRequest)
    await a.prepare(2)
    assert.ok(await a.launch.isDisabled())
    await a.modal.locator('[name=worker]').selectOption('cam')
    const first = await a.draft(pr)
    const source = { github: pr, stepId: first.steps[1].id }
    assert.notEqual(source.stepId, template.steps[1].id)
    assert.deepEqual(first.source, source)
    assert.equal(first.steps[0].worker, 'cam')
    assert.ok(await a.launch.isEnabled())
    await a.click('Back')
    await a.click('Back to list')
    await a.plan(issueNode)
    await a.prepare(1)
    const second = await a.draft(issue)
    assert.notEqual(second.missionId, first.missionId)
    assert.deepEqual(second.source, { github: issue, stepId: second.steps[0].id })
    assert.deepEqual(await a.draft(pr), first)
    assert.deepEqual(await a.draft(), manual)
    assert.equal(p.tasks.length, 0)
    await a.click('Back')
    await a.click('Back to list')
    await a.plan(pullRequest)
    await a.click('Resume draft')
    const sourcePanel = a.modal.getByRole('region', { name: 'GitHub source' })
    assert.equal(await sourcePanel.getByRole('link').getAttribute('href'), url)
    assert.equal(await sourcePanel.getByRole('combobox').inputValue(), source.stepId)
    const scope = reviewMissionSource(p, source).scope
    await a.click('Launch mission')
    await a.button('Open GitHub item').waitFor()
    await a.modal.getByText(repo + ' · PR #42', { exact: true }).waitFor()
    await a.modal.getByText('Reference for stage 2', { exact: true }).waitFor()
    assert.equal(p.missions.length, 1)
    assert.equal(p.missions[0].id, first.missionId)
    assert.deepEqual(p.missions[0].source, source)
    assert.equal(await a.draft(pr), null)
    assert.deepEqual(await a.draft(issue), second)
    assert.deepEqual(await a.draft(), manual)
    assert.deepEqual(rejected, [])
    const launches = actions.filter((a) => a.type === 'launchMission')
    assert.equal(launches.length, 1)
    assert.equal(launches[0].expectedGitHub, scope)
    assert.equal(p.tasks.length, 2)
    const [setup, check] = p.tasks
    assert.equal(setup.github, null)
    assert.equal(setup.evidence, undefined)
    assert.equal(check.step, source.stepId)
    assert.deepEqual(check.deps, [setup.id])
    assert.deepEqual(check.github, pr)
    assert.deepEqual(check.evidence, { kind: 'github', text: url, edited: false })
    assert.ok(!JSON.stringify([first, second, launches, p.tasks]).includes(remoteText))
    await a.click('Open GitHub item')
    await a.button('Back to mission').waitFor()
    assert.equal(await a.modal.getByRole('link', { name: 'Open on GitHub' }).getAttribute('href'), url)
    assert.deepEqual(
      actions.filter((a) => a.type === 'githubDetail').map((a) => a.number),
      [42, 51, 42, 42],
    )

    // Exercise actual context construction after the manual launch.
    assert.equal(starts.length, 0)
    p.paused = false
    relay.pump(p)
    await flush()
    assert.equal(starts[0].threadId, 'cam')
    const owner = p.workers.find((w) => w.id === setup.worker)
    await relay.finish(p, owner, { id: owner.run.turn, status: 'completed' })
    await flush()
    assert.equal(starts.length, 2)
    assert.equal(starts[1].threadId, 'bea')
    const { additionalContext } = starts[1]
    const evidence = groupText(additionalContext, 'relayEvidence')
    assert.deepEqual(JSON.parse(evidence), [{ id: 'E1', ...check.evidence }])
    const other = Object.fromEntries(
      Object.entries(additionalContext).filter(([key]) => !key.startsWith('relayEvidence')),
    )
    assert.ok(!JSON.stringify([starts[0], other, starts[1].input]).includes(url))
    assert.ok(!JSON.stringify(starts).includes(remoteText))
  })

  await t.test('removing the receiving stage on a phone requires a new choice before launch', async (t) => {
    const { tab, p, actions } = await fixture(t, browser, output)
    const a = await tab()
    await a.page.setViewportSize({ width: 390, height: 844 })
    await a.quick(github)
    await a.plan(issueNode)
    await a.prepare(1)
    const original = await a.draft(issue)
    await a.click('Remove stage')
    await a.click('Confirm removal')
    const receiver = a.modal.getByRole('combobox', { name: 'Receiving stage' })
    assert.equal(await receiver.inputValue(), '')
    assert.ok(await a.launch.isDisabled())
    await receiver.selectOption(original.steps[1].id)
    assert.ok(await a.launch.isEnabled())
    const repaired = await a.draft(issue)
    assert.deepEqual(repaired.source, { github: issue, stepId: original.steps[1].id })
    await a.click('Back')
    await a.click('Plan mission')
    await a.click('Discard draft')
    assert.deepEqual(await a.draft(issue), repaired)
    await a.click('Confirm discard')
    await a.modal.getByLabel('Workflow template', { exact: true }).waitFor()
    assert.equal(await a.draft(issue), null)
    assert.deepEqual(await a.draft(), manual)
    assert.equal(p.tasks.length, 0)
    assert.deepEqual(
      actions.map((a) => a.type),
      ['githubList', 'githubDetail'],
    )
  })

  async function submit(tab, type) {
    const [response] = await Promise.all([
      tab.page.waitForResponse(
        (r) => r.url().endsWith('/api/action') && r.request().postDataJSON().type === type,
      ),
      type === 'task' ? tab.click('Assign task') : tab.launch.click(),
    ])
    return response
  }

  await t.test(
    'a stale PR task cannot duplicate a mission after its linked first stage finishes',
    async (t) => {
      const { tab, relay, p } = await fixture(t, browser, output, false, ['task'])
      const a = await tab()
      const b = await tab()
      await a.quick(github)
      await a.modal.getByText(pullRequest.title, { exact: true }).click()
      await a.click('Draft task')
      const goal = a.modal.locator('[name=title]')
      await goal.fill(template.steps[1].title)
      await a.modal.getByLabel('Assign to').selectOption('bea')

      await b.quick(github)
      await b.plan(pullRequest)
      await b.prepare(1)
      await b.launch.click()
      await b.button('Open GitHub item').waitFor()
      p.paused = false
      relay.pump(p)
      await flush()
      const ari = p.workers.find((worker) => worker.id === 'ari')
      p.paused = true
      await relay.finish(p, ari, { id: ari.run.turn, status: 'completed' })
      await flush()
      const pending = () =>
        p.tasks.filter((task) => task.worker === 'bea' && task.title === template.steps[1].title)
      assert.equal(pending().length, 1)
      assert.equal(pending()[0].status, 'queued')
      const work = reviewMissionSource(relay.snapshot().projects[0], p.missions[0].source)
      assert.equal(work.unfinished.length, 0)
      assert.equal(work.activeMissions[0].unfinished, 1)

      // Tab A missed both snapshots. The list of directly linked unfinished tasks is empty again.
      const response = await submit(a, 'task')
      assert.equal(pending().length, 1, 'The active PR mission already has this assignment queued')
      assert.equal(response.ok(), false)
      // The dismissal button can overlap the footer during the retry.
      await a.page
        .locator('.toast')
        .filter({ hasText: /Linked GitHub tasks changed/ })
        .click()
      assert.ok(await a.button('Assign task').isEnabled())
      await a.publish()
      await a.page.getByRole('button', { name: 'Assign task', exact: true, disabled: true }).waitFor()
      assert.equal(await goal.inputValue(), template.steps[1].title)
      const workList = a.modal.getByRole('list', { name: 'Linked GitHub work' })
      await workList.getByText(template.steps[1].title, { exact: true }).waitFor()
      await a.click('Confirm separate task')
      await a.button('Confirm separate task').waitFor({ state: 'hidden' })
      await a.page.getByRole('button', { name: 'Assign task', exact: true, disabled: false }).waitFor()
      assert.ok((await submit(a, 'task')).ok())
      assert.equal(pending().length, 2)
    },
  )

  await t.test('a tracked PR accounts for the later stages of each repeated workflow', async (t) => {
    const { tab, p, relay, repository, actions, starts } = await fixture(t, browser, output)
    const oid = 'e'.repeat(40)
    repository.pullRequest = {
      ...pullRequest,
      headRefOid: oid,
      commits: { nodes: [{ commit: { oid, statusCheckRollup: { state: 'FAILURE' } } }] },
    }
    async function complete(worker) {
      const agent = p.workers.find((w) => w.id === worker)
      await relay.finish(p, agent, { id: agent.run.turn, status: 'completed' })
      await flush()
    }
    // Two real launches from the same saved template. Both source stages
    // finish, but the second verification stage still has work in flight.
    for (let i = 0; i < 2; i++) {
      p.paused = true
      const author = await tab()
      await author.quick(github)
      await author.plan(pullRequest)
      await author.prepare(1)
      await author.launch.click()
      await author.button('Open GitHub item').waitFor()
      p.paused = false
      relay.pump(p)
      await flush()
      await complete('ari')
      if (!i) await complete('bea')
      await author.page.close()
    }
    assert.equal(p.missions.length, 2)
    const [newer, older] = p.missions
    assert.deepEqual(
      p.tasks.filter((task) => task.github).map((task) => task.status),
      ['completed', 'completed'],
    )
    const viewer = await tab()
    await viewer.quick(github)
    await viewer.modal.getByText(pullRequest.title, { exact: true }).click()
    await viewer.click('Track locally')
    const mark = viewer.button('Mark reviewed')
    await mark.waitFor()
    assert.ok(await mark.isEnabled())
    const before = await viewer.modal.innerText()
    const count = actions.length
    await viewer.click('Draft task')
    const pending = viewer.modal.getByRole('list', { name: 'Linked GitHub work' })
    assert.match(await pending.innerText(), /Run 2 · Verify keyboard navigation/)
    assert.match(await pending.innerText(), /Verify the shortcut/)
    await viewer.click('Back')
    await mark.waitFor()
    await complete('bea')
    await viewer.publish()
    const stale = viewer.modal.getByRole('status').filter({ hasText: /linked mission stage completed/i })
    await stale.waitFor()
    assert.match(await stale.innerText(), /Run 2 · Verify keyboard navigation/)
    assert.ok(await mark.isDisabled(), 'The read predates completion of the second run’s verification')
    assert.equal(actions.length, count)
    assert.match(before, /Run 2 · Verify keyboard navigation/)
    assert.match(before, /1 unfinished/)
    await viewer.click('Refresh checks')
    await viewer.button('Stop tracking').waitFor()
    assert.ok(await mark.isEnabled())
    const runs = viewer.modal.getByRole('region', { name: 'Related missions' })
    const tasks = viewer.modal.getByRole('region', { name: 'Related tasks' })
    assert.equal(await runs.getByRole('button').count(), 2)
    assert.equal(await tasks.getByRole('button').count(), 2)
    assert.doesNotMatch(await tasks.innerText(), /Verify the shortcut/)
    assert.doesNotMatch(await runs.innerText(), /unfinished/)
    assert.equal(actions.length, count + 1)
    assert.equal(actions.at(-1).type, 'githubDetail')
    await viewer.page.setViewportSize({ width: 390, height: 844 })
    for (const [i, run] of [older, newer].entries()) {
      const name = new RegExp('Run ' + (i + 1) + ' · Verify keyboard navigation')
      assert.equal(await tasks.getByRole('button', { name }).count(), 1)
      assert.ok(await runs.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      await runs.getByRole('button', { name }).press('Enter')
      const selected = viewer.modal.getByRole('combobox', { name: 'Mission', exact: true })
      assert.equal(await selected.inputValue(), run.id)
      await viewer.page.keyboard.press('Escape')
      await mark.waitFor()
    }
    assert.equal(actions.length, count + 1)
    assert.equal(starts.length, 4)
  })

  await t.test('same-name checks swapping failures require a fresh review before dispatch', async (t) => {
    const { tab, p, relay, repository, actions, starts } = await fixture(t, browser, output, false, ['task'])
    const oid = 'f'.repeat(40)
    function checks(failing) {
      const nodes = ['CR_test_alpha', 'CR_test_beta'].map((id) => ({
        __typename: 'CheckRun',
        id,
        name: 'test',
        status: 'COMPLETED',
        conclusion: id === failing ? 'FAILURE' : 'SUCCESS',
        detailsUrl: 'https://ci.invalid/' + id,
      }))
      const statusCheckRollup = { state: failing ? 'FAILURE' : 'SUCCESS', contexts: { nodes } }
      repository.pullRequest = {
        ...pullRequest,
        headRefOid: oid,
        commits: { nodes: [{ commit: { oid, statusCheckRollup } }] },
      }
    }
    checks()
    const a = await tab()
    await a.quick(github)
    await a.modal.getByText(pullRequest.title, { exact: true }).click()
    await a.modal.getByLabel('Tracking owner').selectOption('bea')
    await a.click('Track locally')
    await a.button('Stop tracking').waitFor()
    checks('CR_test_alpha')
    await a.click('Refresh from GitHub')
    await a.click('Review follow-up')
    assert.match(await a.modal.locator('pre').innerText(), /CR_test_alpha/)

    // The head, rollup and even the sorted pairs of names and results are unchanged.
    checks('CR_test_beta')
    await a.click('Refresh & draft')
    await a.button('Review follow-up').or(a.button('Assign task')).waitFor()
    assert.equal(await a.button('Assign task').count(), 0)
    await a.click('Review follow-up')
    const text = await a.modal.locator('pre').innerText()
    assert.ok(text.includes(url) && text.includes(oid))
    assert.match(text, /CR_test_beta/)
    assert.doesNotMatch(text, /CR_test_alpha|ci\.invalid/)
    assert.ok(!text.includes(remoteText))
    await a.click('Refresh & draft')
    await a.modal.locator('[name=title]').fill('Investigate the failing job')
    assert.equal(p.tasks.length, 0)
    const reads = ['githubList', ...Array(4).fill('githubDetail')]
    const types = () => actions.map((a) => a.type)
    assert.deepEqual(types(), reads)
    // Another tab spots another swap while the editable reference is open.
    const b = await tab()
    checks('CR_test_alpha')
    repository.pullRequests.nodes = []
    await b.quick(github)
    await b.modal.getByRole('button', { name: /^Tracked/ }).click()
    await b.click('Refresh tracked')
    const warning = a.modal.getByRole('alert').filter({ hasText: /Tracking changed/ })
    await warning.getByText(/Checks · Runs changed/).waitFor()
    assert.ok(await a.button('Assign task').isDisabled())
    assert.equal(await a.modal.locator('[name=evidence]').inputValue(), text)
    checks('CR_test_beta')
    await b.click('Refresh tracked')
    await a.page.getByRole('button', { name: 'Assign task', exact: true, disabled: false }).waitFor()
    reads.push('githubList', 'githubDetail', 'githubDetail')
    assert.deepEqual(types(), reads)
    assert.ok((await submit(a, 'task')).ok())
    assert.deepEqual(types(), [...reads, 'task'])
    assert.equal(p.tasks.length, 1)
    const [task] = p.tasks
    assert.equal(task.worker, 'bea')
    assert.deepEqual(task.github, pr)
    assert.deepEqual(task.evidence, { kind: 'github', text, edited: false })
    assert.equal(starts.length, 0)
    p.paused = false
    relay.pump(p)
    await flush()
    assert.equal(starts.length, 1)
    assert.equal(starts[0].threadId, 'bea')
    const sent = groupText(starts[0].additionalContext, 'relayEvidence')
    assert.deepEqual(JSON.parse(sent), [{ id: 'E1', ...task.evidence }])
    assert.ok(!JSON.stringify(starts[0].input).includes('CR_test_beta'))
  })

  await t.test('an open follow-up retains its reference but flags a newer tracked PR head', async (t) => {
    const { tab, p, repository, actions } = await fixture(t, browser, output, false, ['task'])
    const head = (letter, state) => {
      const oid = letter.repeat(40)
      const statusCheckRollup = { state, contexts: { nodes: [{ name: 'Smoke', conclusion: state }] } }
      repository.pullRequest = {
        ...pullRequest,
        headRefOid: oid,
        commits: { nodes: [{ commit: { oid, statusCheckRollup } }] },
      }
      return oid
    }
    head('a', 'SUCCESS')
    const a = await tab()
    const b = await tab()
    await a.quick(github)
    await a.modal.getByText(pullRequest.title, { exact: true }).click()
    await a.click('Track locally')
    await a.button('Stop tracking').waitFor()
    const prior = head('b', 'FAILURE')
    await a.click('Refresh from GitHub')
    await a.click('Review follow-up')
    await a.click('Refresh & draft')
    const goal = a.modal.locator('[name=title]')
    await goal.fill('Repair failing smoke test')
    const evidence = a.modal.locator('[name=evidence]')
    const reference = (await evidence.inputValue()) + '\nReproduce on mobile'
    await evidence.fill(reference)
    const context = a.modal.locator('[name=context]')
    await context.fill('Keep the developer notes')
    await a.page.setViewportSize({ width: 390, height: 844 })
    assert.ok(reference.includes('Head commit ' + prior))

    // The PR drops off the results page. The second tab explicitly checks the saved watch.
    repository.pullRequests.nodes = []
    const latest = head('c', 'SUCCESS')
    const key = 'relay:github-watch:v1:' + p.id + ':' + repo.toLowerCase()
    await a.page.evaluate((key) => {
      window.addEventListener('storage', (event) => {
        if (event.key === key) window.readWatch = JSON.parse(event.newValue)
      })
    }, key)
    await b.quick(github)
    await b.modal.getByRole('button', { name: /^Tracked/ }).click()
    await b.click('Refresh tracked')
    await b.modal.getByText(/1 checked/).waitFor()
    await a.page.waitForFunction(() => !!window.readWatch)
    const [watch] = await a.page.evaluate(() => window.readWatch)
    assert.equal(watch.current.oid, latest)
    assert.equal(watch.current.checksState, 'SUCCESS')
    const keep = a.button('Keep my draft')
    await keep.waitFor()
    const warning = a.modal.getByRole('alert').filter({ hasText: /Tracking changed/ })
    assert.match(await warning.innerText(), /Head · bbbbbbbb → cccccccc/)
    assert.match(await warning.innerText(), /Checks · Failed → Passed/)
    assert.ok(await a.modal.evaluate((el) => el.scrollWidth <= el.clientWidth))
    assert.equal(await goal.inputValue(), 'Repair failing smoke test')
    assert.equal(await evidence.inputValue(), reference)
    assert.ok(
      await a.button('Assign task').isDisabled(),
      'Review the known change before assigning from the earlier failure',
    )

    // Detaching the link alone retains the old evidence and its warning.
    const link = a.modal.getByRole('checkbox', { name: /Link to/ })
    await link.uncheck()
    assert.ok(await a.button('Assign task').isDisabled())
    await link.check()
    const reads = () => actions.filter((a) => a.type.startsWith('github')).length
    const count = reads()
    assert.doesNotMatch(JSON.stringify(watch), /Reproduce|Smoke|developer notes/)
    await keep.press('Enter')
    await a.page.getByRole('button', { name: 'Assign task', exact: true, disabled: false }).waitFor()
    assert.equal(reads(), count)
    assert.equal(p.tasks.length, 0)

    // A new check result can invalidate the choice without changing the SHA.
    head('c', 'PENDING')
    await b.click('Refresh tracked')
    await keep.waitFor()
    assert.match(await warning.innerText(), /Checks · Failed → Pending/)
    await a.click('Refresh PR')
    await a.button('Back to task').waitFor()
    await a.button('Stop tracking').waitFor()
    await a.click('Back to task')
    assert.equal(reads(), count + 2)
    assert.equal(await goal.inputValue(), 'Repair failing smoke test')
    assert.equal(await context.inputValue(), 'Keep the developer notes')
    assert.equal(await evidence.inputValue(), reference)
    assert.ok(await a.button('Assign task').isDisabled())
    await keep.click()
    // A submit can beat a delayed storage event. The synchronous check must
    // catch a removal before any task reaches the Coordinator.
    await a.page.evaluate((key) => {
      window.addEventListener(
        'storage',
        (event) => {
          if (event.key === key) event.stopImmediatePropagation()
        },
        true,
      )
    }, key)
    await b.click('Stop tracking #42')
    await b.modal.getByText('No tracked items').waitFor()
    await a.modal.locator('form.rd-form').evaluate((form) => form.requestSubmit())
    await warning.getByText(/no longer tracked/).waitFor()
    assert.equal(p.tasks.length, 0)
    await keep.click()
    assert.ok((await submit(a, 'task')).ok())
    assert.equal(p.tasks.length, 1)
    assert.deepEqual(p.tasks[0].github, pr)
    assert.deepEqual(p.tasks[0].evidence, { kind: 'github', text: reference, edited: true })
    assert.equal(p.tasks[0].context, 'Keep the developer notes')
    assert.equal(reads(), count + 2)
    assert.equal('watchSignals' in actions.at(-1), false)
    assert.equal(await a.page.evaluate((key) => localStorage.getItem(key), key), null)
  })

  await t.test('an edited linked assignment invalidates a separate mission approval', async (t) => {
    const { tab, relay, p, rejected } = await fixture(t, browser, output, false, ['editTask'])
    const title = 'Investigate keyboard focus'
    await relay.action({
      type: 'task',
      key: id(),
      project: p.id,
      title,
      worker: 'ari',
      github: pr,
    })
    const a = await tab()
    const b = await tab()
    await a.quick(github)
    await a.plan(pullRequest)
    await a.prepare(1)
    const review = a.modal.getByRole('checkbox', { name: /reviewed this work/ })
    await review.check()
    assert.ok(await a.launch.isEnabled())
    const draft = await a.draft(pr)
    assert.equal(draft.steps[0].worker, 'ari')

    // The existing task now covers the exact same work for the same agent.
    await b.quick(title)
    await b.click('Edit')
    await b.modal.locator('[name=title]').fill(draft.steps[0].title)
    await b.click('Save changes')
    await b.button('Save changes').waitFor({ state: 'hidden' })

    assert.equal(p.tasks[0].title, draft.steps[0].title)

    // Tab A has not received the new snapshot. The host must reject before staging.
    const response = await submit(a, 'launchMission')
    assert.equal(p.missions?.length ?? 0, 0, 'Reviewed scope changed before launch')
    assert.equal(response.ok(), false)
    assert.equal(p.tasks.length, 1)
    assert.equal(rejected.length, 1)
    await a.page
      .locator('.toast')
      .filter({ hasText: /Linked work changed/ })
      .click()
    assert.deepEqual(await a.draft(pr), draft)
    await a.publish()
    await a.modal.getByRole('list', { name: 'Linked work' }).getByText(draft.steps[0].title).waitFor()
    await a.modal.getByRole('checkbox', { name: /reviewed this work/, checked: false }).waitFor()
    assert.ok(await a.launch.isDisabled())
    await review.check()
    assert.ok((await submit(a, 'launchMission')).ok())
    assert.equal(p.missions.length, 1)
  })

  await t.test('a second tab changing linked ownership invalidates a reviewed mission launch', async (t) => {
    const { tab, relay, p, actions, rejected } = await fixture(t, browser, output)
    const existing = 'Investigate picker'
    await relay.action({
      type: 'task',
      key: id(),
      project: p.id,
      title: existing,
      worker: 'ari',
      github: issue,
    })
    const a = await tab()
    const b = await tab()
    await a.quick(github)
    await a.plan(issueNode)
    await a.prepare(1)
    const review = a.modal.getByRole('checkbox', { name: /reviewed this work/ })
    const linked = a.modal.getByRole('list', { name: 'Linked work' })
    assert.match(await linked.innerText(), /Ari/)
    assert.ok(await a.launch.isDisabled())
    await review.check()
    const plan = await a.draft(issue)
    const scope = reviewMissionSource(relay.snapshot().projects[0], plan.source).scope
    await b.quick(existing)
    await b.click('Reassign')
    await b.modal.getByLabel(/^Reassign to/).selectOption('cam')
    await b.click('Reassign task')
    await b.modal.waitFor({ state: 'detached' })

    // Tab A has not seen the ownership change yet. Server validation must
    // reject the stale scope before the first stage can enter the queue.
    await a.launch.click()
    await a.modal.getByText(/Linked work changed/).waitFor()
    assert.equal(rejected.length, 1)
    assert.equal(p.missions?.length ?? 0, 0)
    assert.equal(p.tasks.length, 1)
    await a.publish()
    await linked.getByText(/Cam/).waitFor()
    assert.equal(await review.isChecked(), false)
    assert.ok(await a.launch.isDisabled())
    await review.check()
    const fresh = reviewMissionSource(relay.snapshot().projects[0], plan.source).scope
    assert.notEqual(scope, fresh)
    await a.launch.click()
    await a.button('Open GitHub item').waitFor()
    const launches = actions.filter((a) => a.type === 'launchMission')
    assert.deepEqual(
      launches.map((a) => a.expectedGitHub),
      [scope, fresh],
    )
    assert.ok(launches.every((a) => a.missionId === plan.missionId))
    assert.equal(p.missions.length, 1)
    assert.equal(p.tasks.length, 3)
    assert.equal(
      p.tasks.find((task) => task.step === plan.source.stepId).evidence.text,
      'https://github.com/Orchard/Garden/issues/51',
    )
    assert.deepEqual(await a.draft(), manual)
  })
})
