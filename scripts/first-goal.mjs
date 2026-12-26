// The human trial defaults to a one-off pair. --rehearse drives all three
// scenarios with Playwright, including answers, without recording human data.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { Coordinator } from '../server/coordinator.mjs'
import { makeProject, Store } from '../server/store.mjs'
import { isolated } from '../test/helpers/codex-loopback.mjs'
import { activeMarker, providerGroup } from '../test/helpers/context-groups.mjs'
import { button } from '../test/helpers/loopback-host.mjs'
import { workspaceBundle } from '../test/helpers/workspace-bundle.mjs'
import { temporaryRepository } from '../test/temporary-repository.mjs'

const options = {
  pair: [
    'Have one agent do the work and a different agent independently review the result.',
    'Build and review',
    'Start pair',
  ],
  solo: ['Have a single agent do the work and send the result back for your review.', 'Codex', 'Start task'],
  lead: [
    'Ask the project lead for a proposed plan. No implementation should start yet.',
    'Lead plans',
    'Ask for plan',
  ],
}
const args = process.argv.slice(2)
const rehearsal = args.includes('--rehearse')
const mode = args.find((a) => a.startsWith('--mode='))?.slice(7)
if (args.length !== Number(rehearsal) + Number(!!mode) || (mode && !Object.hasOwn(options, mode))) {
  console.log('Usage: node scripts/first-goal.mjs [--mode=pair|solo|lead] [--rehearse]')
  process.exit(args[0] === '--help' ? 0 : 1)
}
const limit = rehearsal ? 15000 : 15 * 60000
const goal = 'Check the status of the 13 keyboard tests.'
const report = '11 of 13 keyboard tests passed.'
const reviewed = 'Two keyboard tests still need attention.'
const planned = 'Read the keyboard test results'
const header = `<!doctype html><title>Relay first goal</title><style>
body{max-width:38rem;margin:8vh auto;padding:0 1rem;color:#17243c;font:18px/1.55 system-ui}
li,label{margin:1rem 0} label{display:block} button,select{font:inherit;padding:.3rem}
button{background:#234ca3;color:white;padding:.5rem 1rem;border:0;border-radius:.4rem}</style>`

async function instructions(guide, result) {
  await guide.setContent(
    header +
      `<h1>Try a first assignment</h1>
    <p>This trial uses a disposable project and scripted local replies. Only timing, action counts and yes/no results are printed. No account or recording is needed. Close either tab to stop.</p>
    <ol><li>Enter this exact sample goal first<br><b>${goal}</b></li>
    <li>${options[result.scenario][0]} Use the controls beside the prompt. Leave optional fields empty.</li>
    <li>Find and open the pending decision. Leave it open without responding and return to this tab.</li></ol>
    <p>You have 15 minutes. Timing starts when you finish entering the goal.</p>
    <label><input id="first" type="checkbox"> This is my first time using Relay.</label>
    <button onclick="this.disabled=true;document.querySelector('#first').disabled=true">Start trial</button>`,
  )
  if (rehearsal) await button(guide, 'Start trial').click()
  await guide.locator('button:disabled').waitFor({ timeout: 0 })
  if (!rehearsal) result.firstUse = await guide.locator('#first').isChecked()
}

async function questions(guide, result) {
  await guide.setContent(
    header +
      `<h1>What happens next?</h1>
    <form onsubmit="event.preventDefault();this.hidden=true">
    <label>Who needs to act now?<br><select id="who" required>
    <option value="">Choose an answer</option><option>The agent who started</option>
    <option value="me">I do</option><option>Another agent</option>
    <option>No one</option><option>Unsure</option></select></label>
    <label>What is waiting for a decision?<br><select id="what" required>
    <option value="">Choose an answer</option><option value="solo">One agent’s result</option>
    <option value="lead">A proposed plan before work starts</option>
    <option value="pair">A result checked by a second agent</option><option>Unsure</option></select></label>
    <button>Finish trial</button></form>`,
  )
  if (rehearsal) {
    await guide.locator('#who').selectOption('me')
    await guide.locator('#what').selectOption(result.scenario)
    await button(guide, 'Finish trial').click()
  }
  await guide.locator('form').waitFor({ state: 'hidden', timeout: limit })
  result.identifiedNextActor = (await guide.locator('#who').inputValue()) === 'me'
  result.identifiedDecision = (await guide.locator('#what').inputValue()) === result.scenario
}

function respond(scenario, body, n) {
  const { input } = body
  delete body.input
  const active = activeMarker(input)
  if (scenario === 'lead') {
    assert.ok(n === 1 && active.mode === 'plan' && active.lead && !active.delegate)
    return JSON.stringify({
      goal,
      specialist: null,
      steps: [
        {
          id: 'read',
          worker: active.worker,
          title: planned,
          expected: 'Identify outstanding cases.',
          context: '',
          files: '',
          deps: [],
          codeDeps: [],
          review: true,
        },
      ],
    })
  }
  if (scenario === 'solo') {
    assert.equal(n, 1)
    return report
  }
  if (n === 1) {
    assert.equal(active.step, 'build')
    return report
  }
  assert.ok(n === 2 && active.step === 'review')
  const user = input.filter((x) => x.role === 'user').flatMap((x) => x.content.map((c) => c.text))
  const reports = JSON.parse(providerGroup(user, 'relayResults', active.groups.relayResults))
  assert.deepEqual(
    reports.map((r) => r.text),
    [report],
  )
  return reviewed
}

// Count activations rather than raw DOM clicks. Labels also fire a synthetic
// input click, and a keyboard shortcut submits without a submit event.
function instrument() {
  const stats = (window.launch = { actions: 0, afterTyping: 0 })
  function action() {
    stats.actions++
    if (stats.lastInput !== undefined) stats.afterTyping++
  }
  function submit() {
    action()
    window.submission = { ...stats, end: performance.now() }
  }
  document.addEventListener(
    'input',
    (e) => {
      if (e.target.matches('select[aria-label="Assignment mode"]')) action()
      if (e.target.matches('textarea[aria-label="First assignment"]')) {
        stats.lastInput = performance.now()
        stats.afterTyping = 0
      }
    },
    true,
  )
  document.addEventListener(
    'click',
    (e) => {
      if (e.target.closest('button[type=button],input[type=radio],input[type=checkbox]')) action()
    },
    true,
  )
  document.addEventListener(
    'submit',
    (e) => {
      if (e.target.matches('.first-assignment')) submit()
    },
    true,
  )
  document.addEventListener(
    'keydown',
    (e) => {
      if (
        e.target.closest('.first-assignment textarea') &&
        e.key === 'Enter' &&
        (e.ctrlKey || e.metaKey) &&
        !e.repeat &&
        !e.isComposing
      )
        submit()
    },
    true,
  )
  window.EventSource = class {
    set onmessage(fn) {
      let updated = false
      window.publish = (s) => {
        updated = true
        fn({ data: JSON.stringify(s) })
      }
      fetch('/api/state')
        .then((r) => r.json())
        .then((s) => {
          if (!updated) window.publish(s)
        })
    }
    close() {}
  }
}

async function trial(scenario, result, t) {
  result.stage = 'Chromium'
  const browser = await chromium.launch({ headless: rehearsal, handleSIGINT: false, handleSIGTERM: false })
  const stop = () => browser.close().catch(() => {})
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  t.after(async () => {
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
    await browser.close()
  })
  const context = await browser.newContext({
    offline: true,
    viewport: rehearsal ? { width: 1440, height: 900 } : null,
  })
  const guide = await context.newPage()
  guide.once('close', stop)
  result.stage = 'instructions'
  await instructions(guide, result)
  result.stage = 'production UI'
  const bundle = await workspaceBundle({ production: true, fonts: true })
  result.stage = 'isolated Codex CLI'
  const { c, requests } = await isolated(t, (body, n) => respond(scenario, body, n))
  const db = new Store(':memory:')
  t.after(() => db.close())
  db.save(makeProject('Scripted first goal', temporaryRepository(t), 'main'))
  const page = await context.newPage()
  page.once('close', stop)
  page.setDefaultTimeout(10000)
  let launched, ready
  const relay = new Coordinator(db, c, () => {
    const pending = relay.projects[0].issues.find((i) => i.kind === 'review' && !i.closed)
    if (pending && !ready) {
      ready = performance.now()
      result.scriptedLaunchToReviewMs = Math.round(ready - launched)
      result.stage = 'find review'
    }
    page.evaluate((s) => window.publish?.(s), relay.snapshot()).catch(() => {})
  })
  const [p] = relay.projects
  await page.addInitScript(instrument)
  await page.route('**/*', async (route) => {
    const request = route.request()
    const { origin, pathname } = new URL(request.url())
    if (origin !== 'https://relay.invalid') return route.abort()
    if (pathname === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><link rel="stylesheet" href="/app.css"><body style="margin:0"><div id="root"></div><script src="/app.js"></script>',
      })
    if (pathname === '/app.css') return route.fulfill({ contentType: 'text/css', body: bundle('.css') })
    if (pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: bundle('.js') })
    if (pathname === '/relay.svg')
      return route.fulfill({ path: 'public/relay.svg', contentType: 'image/svg+xml' })
    if (pathname === '/api/state') return route.fulfill({ json: relay.snapshot() })
    if (pathname !== '/api/action') return route.abort()
    const a = request.postDataJSON()
    const first = a.type === 'startFirstTask' && a.project === p.id && !launched
    const rightMode = (a.mode ?? 'solo') === scenario && (scenario !== 'solo' || a.review === true)
    if (first) result.firstChoiceCorrect ??= rightMode
    if (!first || !rightMode || a.text.trim() !== goal || a.expected !== undefined)
      return route.fulfill({
        status: 400,
        json: { error: 'Check the sample goal and scenario in the first tab. Stop at the pending decision.' },
      })
    launched = performance.now()
    result.stage = 'scripted reply'
    try {
      const value = await relay.action(a)
      return route.fulfill({ json: { result: value } })
    } catch (error) {
      launched = undefined
      return route.fulfill({ status: 400, json: { error: error.message } })
    }
  })
  result.stage = 'first assignment'
  await page.goto('https://relay.invalid/')
  const goalField = page.getByRole('textbox', { name: 'First assignment' })
  await goalField.waitFor()
  if (rehearsal) {
    await goalField.fill(goal)
    if (scenario === 'solo') await page.getByRole('checkbox', { name: 'Review result' }).check()
    else await page.getByRole('combobox', { name: 'Assignment mode' }).selectOption(scenario)
    await button(page, options[scenario][2]).click()
    await button(page.getByRole('dialog'), 'Close').click()
    await page
      .locator('nav')
      .getByRole('button', { name: /^(Repository inbox|Inbox)/ })
      .click()
    await page.locator('.decision-row').click()
  }
  const dialog = page.getByRole('dialog')
  const decision = scenario === 'lead' ? 'Decline proposal' : 'Accept result'
  await button(dialog, decision).waitFor({ timeout: limit })
  const opened = performance.now()
  const [saved] = db.load()
  const [issue] = saved.issues
  const final = saved.tasks.at(-1)
  assert.ok(ready && launched && saved.issues.length === 1 && !issue.closed && issue.kind === 'review')
  assert.ok(final.status === 'blocked' && issue.task === final.id && issue.worker === final.worker)
  assert.equal(saved.tasks.length, scenario === 'pair' ? 2 : 1)
  assert.equal(saved.workers.length, saved.tasks.length)
  assert.equal(requests.length, saved.tasks.length)
  assert.ok(!saved.completionRules?.length && !saved.messages.length)
  if (scenario === 'lead') {
    assert.ok(issue.proposalId && issue.proposalId === final.proposal.id && !saved.missions?.length)
    assert.equal(final.proposal.steps[0].title, planned)
  } else assert.equal(final.result, scenario === 'pair' ? reviewed : report)
  const timing = await page.evaluate(() => window.submission)
  assert.ok(timing.end >= timing.lastInput)
  result.actionsToLaunch = timing.actions
  result.actionsAfterTyping = timing.afterTyping
  result.typingToLaunchMs = Math.round(timing.end - timing.lastInput)
  result.reviewReadyToOpenMs = Math.round(opened - ready)
  result.requests = requests.length
  result.foundPendingDecision = true
  result.stage = 'questions'
  await questions(guide, result)
  if (rehearsal) {
    assert.equal(result.actionsAfterTyping, 2)
    assert.ok(result.firstChoiceCorrect && result.identifiedNextActor && result.identifiedDecision)
  }
  result.stage = 'finished'
}

for (const scenario of mode ? [mode] : rehearsal ? Object.keys(options) : ['pair']) {
  const result = {
    mode: rehearsal ? 'automated rehearsal' : 'human',
    scenario,
    inference: 'scripted loopback',
  }
  const cleanup = []
  try {
    await trial(scenario, result, { after: (fn) => cleanup.push(fn) })
  } catch (error) {
    process.exitCode = 1
    if (rehearsal) console.error(error)
    else console.error('Trial stopped during ' + result.stage + '.')
  } finally {
    for (const dispose of cleanup) {
      try {
        await dispose()
      } catch {
        process.exitCode = 1
        result.cleanupFailed = true
      }
    }
    console.log(JSON.stringify(result))
  }
  if (process.exitCode) break
}
