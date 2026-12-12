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
async function fixture(t, browser, output, archived = false) {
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
    if (!['githubList', 'githubDetail', 'launchMission', 'reassign'].includes(action.type)) {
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
  return { tab, relay, p, actions, starts, rejected }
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
    const scope = reviewMissionSource(p, plan.source).scope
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
    const fresh = reviewMissionSource(p, plan.source).scope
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
